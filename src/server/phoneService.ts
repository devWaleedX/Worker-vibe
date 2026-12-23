/**
 * Provider-isolated SMS delivery service.
 *
 * Current provider: TextBee REST API via native `fetch()`.
 * No third-party SDK is required. The API key is loaded strictly from the
 * server-side environment variable (`TEXTBEE_API_KEY`). Uses the default
 * registered TextBee device (deviceId is not required).
 */

import { normalizePhoneToE164 } from '../shared/phone.ts';

export type SmsDeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export type SmsProvider = 'textbee';

export type SmsErrorCode =
  | 'INVALID_INPUT'
  | 'MISSING_API_KEY'
  | 'INVALID_API_KEY'
  | 'PROVIDER_HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'MALFORMED_RESPONSE';

/**
 * Caller-supplied SMS message payload.
 * The provider API key and default device routing are managed server-side only.
 */
export interface SmsMessageInput {
  to: string;
  body: string;
  statusCallback?: string;
}

export interface NormalizedSmsMessage {
  to: string;
  body: string;
  statusCallback?: string;
}

export interface SmsSendSuccess {
  ok: true;
  deliveryStatus: Extract<SmsDeliveryStatus, 'SENT'>;
  provider: SmsProvider;
  messageId: string;
}

export interface SmsSendFailure {
  ok: false;
  deliveryStatus: Extract<SmsDeliveryStatus, 'FAILED'>;
  provider: SmsProvider;
  errorCode: SmsErrorCode;
  error: string;
  providerErrorCode?: number;
  statusCode?: number;
  retryable: boolean;
}

export type SmsSendResult = SmsSendSuccess | SmsSendFailure;

export interface SmsProviderAdapter {
  readonly name: SmsProvider;
  send(message: NormalizedSmsMessage): Promise<SmsSendResult>;
}

export interface SmsServiceOptions {
  /** Overrides `process.env` (intended for isolated tests). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Overrides native `fetch` (intended for isolated tests). */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds. Defaults to 10,000 ms. */
  timeoutMs?: number;
}

const TEXTBEE_SEND_SMS_URL = 'https://api.textbee.dev/api/v1/gateway/send-sms';
const API_KEY_HEADER_PATTERN = /x-api-key\s*[:=]\s*[^\s,;]+/gi;
const AUTH_HEADER_PATTERN = /\b(Basic|Bearer)\s+[A-Za-z0-9._+/=-]+/gi;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_SMS_BODY_LENGTH = 1600;
const MAX_ERROR_LENGTH = 300;
const CRLF_PATTERN = /[\r\n]/;

interface TextBeeConfig {
  apiKey: string;
}

function sanitizeErrorText(raw: string, secretsToRedact: string[] = []): string {
  let sanitized = raw;
  for (const secret of secretsToRedact) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      sanitized = sanitized.split(trimmed).join('[REDACTED]');
    }
  }
  sanitized = sanitized
    .replace(API_KEY_HEADER_PATTERN, 'x-api-key: [REDACTED]')
    .replace(AUTH_HEADER_PATTERN, '$1 [REDACTED]')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitized) {
    return 'Unknown SMS delivery error.';
  }
  return sanitized.length > MAX_ERROR_LENGTH
    ? `${sanitized.slice(0, MAX_ERROR_LENGTH - 3)}...`
    : sanitized;
}

function failResult(
  provider: SmsProvider,
  errorCode: SmsErrorCode,
  error: string,
  retryable: boolean,
  extra?: { statusCode?: number; providerErrorCode?: number; secretsToRedact?: string[] }
): SmsSendFailure {
  const result: SmsSendFailure = {
    ok: false,
    deliveryStatus: 'FAILED',
    provider,
    errorCode,
    error: sanitizeErrorText(error, extra?.secretsToRedact ?? []),
    retryable
  };
  if (extra?.statusCode !== undefined) {
    result.statusCode = extra.statusCode;
  }
  if (extra?.providerErrorCode !== undefined) {
    result.providerErrorCode = extra.providerErrorCode;
  }
  return result;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(value, 60_000);
  }
  return DEFAULT_TIMEOUT_MS;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String(err.name) : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

function readTextBeeConfig(
  env: Readonly<Record<string, string | undefined>>
):
  | { ok: true; config: TextBeeConfig }
  | {
      ok: false;
      errorCode: Extract<SmsErrorCode, 'MISSING_API_KEY' | 'INVALID_API_KEY'>;
      error: string;
    } {
  const apiKey = (env.TEXTBEE_API_KEY ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      errorCode: 'MISSING_API_KEY',
      error: 'TextBee API key (TEXTBEE_API_KEY) is not configured.'
    };
  }
  if (/\s/.test(apiKey)) {
    return {
      ok: false,
      errorCode: 'INVALID_API_KEY',
      error: 'TextBee API key (TEXTBEE_API_KEY) format is invalid.'
    };
  }

  return {
    ok: true,
    config: {
      apiKey
    }
  };
}

/**
 * Returns true when the required TextBee API key environment variable is present
 * and structurally valid. Does not perform any network calls or expose secrets.
 */
export function isTextBeeSmsConfigured(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return readTextBeeConfig(env).ok;
}

function validateAndNormalizeSmsInput(
  input: SmsMessageInput
): { ok: true; value: NormalizedSmsMessage } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'SMS message payload must be an object.' };
  }

  if (typeof input.to !== 'string' || !input.to.trim().startsWith('+')) {
    return { ok: false, error: 'Recipient phone number must be provided in E.164 format.' };
  }

  const phoneResult = normalizePhoneToE164(input.to);
  if (!phoneResult.ok) {
    return { ok: false, error: phoneResult.error };
  }

  if (typeof input.body !== 'string' || !input.body.trim()) {
    return { ok: false, error: 'SMS message body is required.' };
  }

  const body = input.body.trim();
  if (body.length > MAX_SMS_BODY_LENGTH) {
    return {
      ok: false,
      error: `SMS message body must be at most ${MAX_SMS_BODY_LENGTH} characters.`
    };
  }

  let statusCallback: string | undefined;
  if (input.statusCallback !== undefined) {
    if (typeof input.statusCallback !== 'string' || CRLF_PATTERN.test(input.statusCallback)) {
      return { ok: false, error: 'Invalid statusCallback URL.' };
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.statusCallback.trim());
    } catch {
      return { ok: false, error: 'statusCallback must be a valid URL.' };
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return { ok: false, error: 'statusCallback must use http or https.' };
    }
    statusCallback = parsedUrl.toString();
  }

  return {
    ok: true,
    value: {
      to: phoneResult.e164,
      body,
      statusCallback
    }
  };
}

function readStringField(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

function extractTextBeeMessageId(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '';
  }
  const root = parsed as Record<string, unknown>;
  const idKeys = ['smsBatchId', 'messageId', 'id', '_id'];

  const data = root.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const nestedId = readStringField(data as Record<string, unknown>, idKeys);
    if (nestedId) {
      return nestedId;
    }
  }

  return readStringField(root, idKeys);
}

function extractTextBeeErrorDetail(
  status: number,
  rawBody: string,
  secretsToRedact: string[]
): { message: string; providerErrorCode?: number } {
  const trimmed = rawBody.trim();
  if (trimmed) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const message =
          typeof record.message === 'string' && record.message.trim()
            ? record.message.trim()
            : typeof record.error === 'string' && record.error.trim()
              ? record.error.trim()
              : '';
        const providerErrorCode =
          typeof record.code === 'number' && Number.isInteger(record.code)
            ? record.code
            : typeof record.statusCode === 'number' && Number.isInteger(record.statusCode)
              ? record.statusCode
              : undefined;
        if (message && providerErrorCode !== undefined) {
          return {
            message: sanitizeErrorText(
              `TextBee HTTP ${status} (code ${providerErrorCode}): ${message}`,
              secretsToRedact
            ),
            providerErrorCode
          };
        }
        if (message) {
          return {
            message: sanitizeErrorText(`TextBee HTTP ${status}: ${message}`, secretsToRedact),
            providerErrorCode
          };
        }
      }
    } catch {
      // Non-JSON error body; fall through without dumping raw response body.
    }
  }
  return { message: `TextBee API request failed with HTTP ${status}.` };
}

/**
 * Creates a TextBee REST API SMS provider adapter backed by native `fetch()`.
 * Uses the default registered TextBee device (deviceId is omitted).
 */
export function createTextBeeSmsProvider(options: SmsServiceOptions = {}): SmsProviderAdapter {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);

  return {
    name: 'textbee',
    async send(message: NormalizedSmsMessage): Promise<SmsSendResult> {
      const configResult = readTextBeeConfig(env);
      if (!configResult.ok) {
        return failResult('textbee', configResult.errorCode, configResult.error, false);
      }

      const { apiKey } = configResult.config;
      const secretsToRedact = [apiKey];

      if (typeof fetchFn !== 'function') {
        return failResult(
          'textbee',
          'NETWORK_ERROR',
          'Native fetch is not available in this runtime.',
          false,
          { secretsToRedact }
        );
      }

      const payload = JSON.stringify({
        recipients: [message.to],
        message: message.body
      });

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      let response: Response;
      try {
        response = await fetchFn(TEXTBEE_SEND_SMS_URL, {
          method: 'POST',
          headers: {
            'x-api-key': apiKey,
            'Content-Type': 'application/json'
          },
          body: payload,
          signal: controller.signal
        });
      } catch (err) {
        if (isAbortOrTimeoutError(err)) {
          return failResult(
            'textbee',
            'TIMEOUT',
            `TextBee API request timed out after ${timeoutMs}ms.`,
            true,
            { secretsToRedact }
          );
        }
        const detail = err instanceof Error ? err.message : 'Network request failed.';
        return failResult('textbee', 'NETWORK_ERROR', `TextBee network error: ${detail}`, true, {
          secretsToRedact
        });
      } finally {
        clearTimeout(timeoutHandle);
      }

      let rawBody: string;
      try {
        rawBody = await response.text();
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Failed to read response body.';
        return failResult(
          'textbee',
          'MALFORMED_RESPONSE',
          `Failed to read TextBee response: ${detail}`,
          response.status >= 500,
          { statusCode: response.status, secretsToRedact }
        );
      }

      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        const parsedError = extractTextBeeErrorDetail(response.status, rawBody, secretsToRedact);
        return failResult('textbee', 'PROVIDER_HTTP_ERROR', parsedError.message, retryable, {
          statusCode: response.status,
          providerErrorCode: parsedError.providerErrorCode,
          secretsToRedact
        });
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return failResult(
          'textbee',
          'MALFORMED_RESPONSE',
          'TextBee API returned a non-JSON success response.',
          false,
          { statusCode: response.status, secretsToRedact }
        );
      }

      const messageId = extractTextBeeMessageId(parsed);
      if (!messageId) {
        return failResult(
          'textbee',
          'MALFORMED_RESPONSE',
          'TextBee API response is missing a valid message ID.',
          false,
          { statusCode: response.status, secretsToRedact }
        );
      }

      return {
        ok: true,
        deliveryStatus: 'SENT',
        provider: 'textbee',
        messageId
      };
    }
  };
}

/**
 * Validates input and sends an SMS via the configured provider adapter.
 * Defaults to TextBee REST API using server-side `TEXTBEE_API_KEY`.
 */
export async function sendSms(
  input: SmsMessageInput,
  options: SmsServiceOptions = {},
  provider?: SmsProviderAdapter
): Promise<SmsSendResult> {
  const activeProvider = provider ?? createTextBeeSmsProvider(options);
  const validation = validateAndNormalizeSmsInput(input);
  if (!validation.ok) {
    return failResult(activeProvider.name, 'INVALID_INPUT', validation.error, false);
  }
  return activeProvider.send(validation.value);
}
