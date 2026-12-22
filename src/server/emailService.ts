/**
 * Provider-isolated transactional email service.
 *
 * Current provider: Resend REST API via native `fetch()`.
 * No third-party SDK or additional npm dependency is required.
 *
 * Integration point with `email_verifications` (Phase 2, Step 3):
 * - Existing schema constraint: `delivery_status IN ('PENDING', 'SENT', 'FAILED')`.
 * - Step 3 should insert the verification row with `delivery_status = 'PENDING'`
 *   (storing only the hashed token), invoke `sendVerificationEmail()` outside the
 *   database transaction, and persist `result.deliveryStatus` (`'SENT'` or
 *   `'FAILED'`) plus `result.error` (when failed) into `last_error`.
 * - Never log or persist raw verification tokens, API keys, authorization headers,
 *   or complete sensitive email bodies.
 */

export type EmailDeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export type EmailProvider = 'resend';

export type EmailErrorCode =
  | 'INVALID_INPUT'
  | 'MISSING_API_KEY'
  | 'MISSING_FROM_EMAIL'
  | 'INVALID_FROM_EMAIL'
  | 'INVALID_APP_URL'
  | 'PROVIDER_HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'MALFORMED_RESPONSE';

export interface EmailTag {
  name: string;
  value: string;
}

/**
 * Caller-supplied message payload.
 * Intentionally omits `from` so user-controlled sender addresses cannot be injected;
 * the sender is always loaded from server-side `RESEND_FROM_EMAIL`.
 */
export interface EmailMessageInput {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  tags?: EmailTag[];
  idempotencyKey?: string;
}

export interface NormalizedEmailMessage {
  to: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  tags?: EmailTag[];
  idempotencyKey?: string;
}

export interface EmailSendSuccess {
  ok: true;
  deliveryStatus: Extract<EmailDeliveryStatus, 'SENT'>;
  provider: EmailProvider;
  messageId: string;
}

export interface EmailSendFailure {
  ok: false;
  deliveryStatus: Extract<EmailDeliveryStatus, 'FAILED'>;
  provider: EmailProvider;
  errorCode: EmailErrorCode;
  error: string;
  statusCode?: number;
  retryable: boolean;
}

export type EmailSendResult = EmailSendSuccess | EmailSendFailure;

export interface EmailProviderAdapter {
  readonly name: EmailProvider;
  send(message: NormalizedEmailMessage): Promise<EmailSendResult>;
}

export interface EmailServiceOptions {
  /** Overrides `process.env` (intended for isolated tests). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Overrides native `fetch` (intended for isolated tests). */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds. Defaults to 10,000 ms. */
  timeoutMs?: number;
}

export interface VerificationEmailInput {
  to: string;
  token: string;
  recipientName?: string;
  expiresInMinutes?: number;
  idempotencyKey?: string;
}

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

const RESEND_EMAILS_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 300;
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT_LENGTH = 200;
const MAX_HTML_LENGTH = 200_000;
const MAX_TEXT_LENGTH = 100_000;
const MAX_TAGS = 10;

const EMAIL_ADDRESS_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;
const DISPLAY_FROM_PATTERN = /^[^<>]+<\s*([^<>]+)\s*>$/;
const CRLF_PATTERN = /[\r\n]/;
const RESEND_TAG_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const RESEND_KEY_PATTERN = /\bre_[A-Za-z0-9_-]{8,}\b/g;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[^\s"']+/gi;

function isValidEmailAddress(value: string): boolean {
  if (!value || value.length > 254 || CRLF_PATTERN.test(value)) {
    return false;
  }
  return EMAIL_ADDRESS_PATTERN.test(value);
}

function isValidSenderAddress(value: string): boolean {
  if (!value || value.length > 320 || CRLF_PATTERN.test(value)) {
    return false;
  }
  if (isValidEmailAddress(value)) {
    return true;
  }
  const match = value.match(DISPLAY_FROM_PATTERN);
  if (!match) {
    return false;
  }
  const displayName = value.slice(0, value.indexOf('<')).trim();
  const address = match[1].trim();
  return displayName.length > 0 && isValidEmailAddress(address);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeMessageText(raw: string, secretsToRedact: string[] = []): string {
  let sanitized = raw;
  for (const secret of secretsToRedact) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4) {
      sanitized = sanitized.split(trimmed).join('[REDACTED]');
    }
  }
  sanitized = sanitized
    .replace(BEARER_TOKEN_PATTERN, 'Bearer [REDACTED]')
    .replace(RESEND_KEY_PATTERN, '[REDACTED]')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!sanitized) {
    return 'Unknown email delivery error.';
  }
  return sanitized.length > MAX_ERROR_LENGTH
    ? `${sanitized.slice(0, MAX_ERROR_LENGTH - 3)}...`
    : sanitized;
}

function failResult(
  provider: EmailProvider,
  errorCode: EmailErrorCode,
  error: string,
  retryable: boolean,
  statusCode?: number,
  secretsToRedact: string[] = []
): EmailSendFailure {
  const result: EmailSendFailure = {
    ok: false,
    deliveryStatus: 'FAILED',
    provider,
    errorCode,
    error: sanitizeMessageText(error, secretsToRedact),
    retryable
  };
  if (statusCode !== undefined) {
    result.statusCode = statusCode;
  }
  return result;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String(err.name) : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

function validateAndNormalizeMessage(
  input: EmailMessageInput
): { ok: true; value: NormalizedEmailMessage } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Email message payload must be an object.' };
  }

  const rawRecipients = Array.isArray(input.to) ? input.to : [input.to];
  if (rawRecipients.length === 0 || rawRecipients.length > MAX_RECIPIENTS) {
    return { ok: false, error: `Provide between 1 and ${MAX_RECIPIENTS} recipient email addresses.` };
  }

  const normalizedRecipients: string[] = [];
  const seen = new Set<string>();
  for (const recipient of rawRecipients) {
    if (typeof recipient !== 'string') {
      return { ok: false, error: 'Each recipient email address must be a string.' };
    }
    const trimmed = recipient.trim().toLowerCase();
    if (!isValidEmailAddress(trimmed)) {
      return { ok: false, error: 'Invalid recipient email address.' };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalizedRecipients.push(trimmed);
    }
  }

  if (typeof input.subject !== 'string') {
    return { ok: false, error: 'Email subject must be a string.' };
  }
  const subject = input.subject.trim();
  if (!subject || subject.length > MAX_SUBJECT_LENGTH || CRLF_PATTERN.test(subject)) {
    return { ok: false, error: 'Email subject is required, single-line, and at most 200 characters.' };
  }

  if (typeof input.html !== 'string' || !input.html.trim()) {
    return { ok: false, error: 'HTML email content is required.' };
  }
  if (input.html.length > MAX_HTML_LENGTH) {
    return { ok: false, error: 'HTML email content exceeds maximum allowed size.' };
  }

  if (typeof input.text !== 'string' || !input.text.trim()) {
    return { ok: false, error: 'Plain-text email content is required.' };
  }
  if (input.text.length > MAX_TEXT_LENGTH) {
    return { ok: false, error: 'Plain-text email content exceeds maximum allowed size.' };
  }

  let replyTo: string | undefined;
  if (input.replyTo !== undefined) {
    if (typeof input.replyTo !== 'string') {
      return { ok: false, error: 'replyTo must be a string.' };
    }
    const trimmedReply = input.replyTo.trim().toLowerCase();
    if (!isValidEmailAddress(trimmedReply)) {
      return { ok: false, error: 'Invalid replyTo email address.' };
    }
    replyTo = trimmedReply;
  }

  let tags: EmailTag[] | undefined;
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > MAX_TAGS) {
      return { ok: false, error: `tags must be an array of at most ${MAX_TAGS} items.` };
    }
    tags = [];
    for (const tag of input.tags) {
      if (
        !tag ||
        typeof tag.name !== 'string' ||
        typeof tag.value !== 'string' ||
        !RESEND_TAG_PATTERN.test(tag.name) ||
        !RESEND_TAG_PATTERN.test(tag.value)
      ) {
        return {
          ok: false,
          error: 'Each email tag must use only ASCII letters, numbers, underscores, or hyphens.'
        };
      }
      tags.push({ name: tag.name, value: tag.value });
    }
  }

  let idempotencyKey: string | undefined;
  if (input.idempotencyKey !== undefined) {
    if (typeof input.idempotencyKey !== 'string') {
      return { ok: false, error: 'idempotencyKey must be a string.' };
    }
    const trimmedKey = input.idempotencyKey.trim();
    if (!trimmedKey || trimmedKey.length > 256 || CRLF_PATTERN.test(trimmedKey)) {
      return { ok: false, error: 'Invalid idempotencyKey.' };
    }
    idempotencyKey = trimmedKey;
  }

  return {
    ok: true,
    value: {
      to: normalizedRecipients,
      subject,
      html: input.html,
      text: input.text,
      replyTo,
      tags,
      idempotencyKey
    }
  };
}

function readResendConfig(
  env: Readonly<Record<string, string | undefined>>
):
  | { ok: true; apiKey: string; fromEmail: string }
  | { ok: false; errorCode: Extract<EmailErrorCode, 'MISSING_API_KEY' | 'MISSING_FROM_EMAIL' | 'INVALID_FROM_EMAIL'>; error: string } {
  const apiKey = (env.RESEND_API_KEY ?? '').trim();
  if (!apiKey || /\s/.test(apiKey)) {
    return {
      ok: false,
      errorCode: 'MISSING_API_KEY',
      error: 'Resend API key is not configured.'
    };
  }

  const fromEmail = (env.RESEND_FROM_EMAIL ?? '').trim();
  if (!fromEmail) {
    return {
      ok: false,
      errorCode: 'MISSING_FROM_EMAIL',
      error: 'Sender email address (RESEND_FROM_EMAIL) is not configured.'
    };
  }

  if (!isValidSenderAddress(fromEmail)) {
    return {
      ok: false,
      errorCode: 'INVALID_FROM_EMAIL',
      error: 'Sender email address (RESEND_FROM_EMAIL) is not a valid email address.'
    };
  }

  return { ok: true, apiKey, fromEmail };
}

function extractProviderErrorDetail(
  status: number,
  rawBody: string,
  apiKey: string
): string {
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
        const name =
          typeof record.name === 'string' && record.name.trim()
            ? record.name.trim()
            : '';
        if (message && name) {
          return sanitizeMessageText(`Resend HTTP ${status} (${name}): ${message}`, [apiKey]);
        }
        if (message) {
          return sanitizeMessageText(`Resend HTTP ${status}: ${message}`, [apiKey]);
        }
      }
    } catch {
      // Non-JSON error body; fall through to generic status message without dumping raw body.
    }
  }
  return `Resend API request failed with HTTP ${status}.`;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(value, 60_000);
  }
  return DEFAULT_TIMEOUT_MS;
}

/**
 * Resolves and validates `APP_URL` for constructing outbound application links.
 */
export function resolveAppBaseUrl(
  env: Readonly<Record<string, string | undefined>> = process.env
): { ok: true; baseUrl: string } | { ok: false; errorCode: 'INVALID_APP_URL'; error: string } {
  const raw = (env.APP_URL ?? '').trim();
  if (!raw || CRLF_PATTERN.test(raw)) {
    return {
      ok: false,
      errorCode: 'INVALID_APP_URL',
      error: 'Application base URL (APP_URL) is not configured.'
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      errorCode: 'INVALID_APP_URL',
      error: 'Application base URL (APP_URL) is not a valid URL.'
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'INVALID_APP_URL',
      error: 'Application base URL (APP_URL) must use http or https.'
    };
  }

  const normalized = parsed.toString().replace(/\/+$/, '');
  return { ok: true, baseUrl: normalized };
}

/**
 * Builds an email verification URL rooted at `APP_URL`.
 * Does not persist, log, or transmit the token.
 */
export function buildVerificationLink(
  token: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): { ok: true; url: string } | { ok: false; errorCode: 'INVALID_INPUT' | 'INVALID_APP_URL'; error: string } {
  if (typeof token !== 'string' || !token.trim() || /\s/.test(token.trim())) {
    return {
      ok: false,
      errorCode: 'INVALID_INPUT',
      error: 'Verification token is required.'
    };
  }

  const baseResult = resolveAppBaseUrl(env);
  if (!baseResult.ok) {
    return baseResult;
  }

  const url = new URL('/verify-email', `${baseResult.baseUrl}/`);
  url.searchParams.set('token', token.trim());
  return { ok: true, url: url.toString() };
}

/**
 * Builds accessible HTML and plain-text email verification content.
 * Validates the verification URL scheme and HTML-escapes all dynamic values.
 */
export function buildVerificationEmailContent(params: {
  verificationUrl: string;
  recipientName?: string;
  expiresInMinutes?: number;
}): { ok: true; content: EmailContent } | { ok: false; error: string } {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(params.verificationUrl);
  } catch {
    return { ok: false, error: 'Verification URL is invalid.' };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, error: 'Verification URL must use http or https.' };
  }

  const expiresInMinutes =
    typeof params.expiresInMinutes === 'number' &&
    Number.isInteger(params.expiresInMinutes) &&
    params.expiresInMinutes > 0
      ? params.expiresInMinutes
      : 30;

  const safeHref = escapeHtml(parsedUrl.toString());
  const rawName = (params.recipientName ?? '').replace(/[\r\n]+/g, ' ').trim();
  const greetingText = rawName ? `Hi ${rawName},` : 'Hi there,';
  const greetingHtml = escapeHtml(greetingText);

  const subject = 'Verify your WorkerVibes email address';

  const text = [
    greetingText,
    '',
    'Please verify your email address to continue setting up your WorkerVibes account.',
    '',
    `Verify email: ${parsedUrl.toString()}`,
    '',
    `This link expires in ${expiresInMinutes} minutes. If you did not create a WorkerVibes account, you can safely ignore this email.`
  ].join('\n');

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<body style="margin:0;padding:24px;background-color:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">',
    '  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;">',
    '    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#0f172a;">Verify your email address</h1>',
    `    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${greetingHtml}</p>`,
    '    <p style="margin:0 0 24px;font-size:15px;line-height:1.6;">Confirm your email address to continue setting up your WorkerVibes account.</p>',
    `    <p style="margin:0 0 24px;"><a href="${safeHref}" style="display:inline-block;padding:12px 24px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-size:15px;font-weight:600;">Verify Email Address</a></p>`,
    '    <p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:#475569;">If the button does not work, copy and paste this link into your browser:</p>',
    `    <p style="margin:0 0 24px;font-size:13px;line-height:1.5;word-break:break-all;color:#1e40af;">${safeHref}</p>`,
    `    <p style="margin:0;font-size:13px;line-height:1.5;color:#64748b;">This link expires in ${expiresInMinutes} minutes. If you did not request this email, you can safely ignore it.</p>`,
    '  </div>',
    '</body>',
    '</html>'
  ].join('\n');

  return { ok: true, content: { subject, html, text } };
}

/**
 * Creates a Resend REST API email provider adapter backed by native `fetch()`.
 */
export function createResendProvider(options: EmailServiceOptions = {}): EmailProviderAdapter {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);

  return {
    name: 'resend',
    async send(message: NormalizedEmailMessage): Promise<EmailSendResult> {
      const config = readResendConfig(env);
      if (!config.ok) {
        return failResult('resend', config.errorCode, config.error, false);
      }

      if (typeof fetchFn !== 'function') {
        return failResult(
          'resend',
          'NETWORK_ERROR',
          'Native fetch is not available in this runtime.',
          false
        );
      }

      const headers: Record<string, string> = {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json'
      };
      if (message.idempotencyKey) {
        headers['Idempotency-Key'] = message.idempotencyKey;
      }

      const body: Record<string, unknown> = {
        from: config.fromEmail,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text
      };
      if (message.replyTo) {
        body.reply_to = message.replyTo;
      }
      if (message.tags && message.tags.length > 0) {
        body.tags = message.tags;
      }

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, timeoutMs);

      let response: Response;
      try {
        response = await fetchFn(RESEND_EMAILS_ENDPOINT, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (err) {
        if (isAbortOrTimeoutError(err)) {
          return failResult(
            'resend',
            'TIMEOUT',
            `Resend API request timed out after ${timeoutMs}ms.`,
            true,
            undefined,
            [config.apiKey]
          );
        }
        const detail = err instanceof Error ? err.message : 'Network request failed.';
        return failResult(
          'resend',
          'NETWORK_ERROR',
          `Resend network error: ${detail}`,
          true,
          undefined,
          [config.apiKey]
        );
      } finally {
        clearTimeout(timeoutHandle);
      }

      let rawBody: string;
      try {
        rawBody = await response.text();
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Failed to read response body.';
        return failResult(
          'resend',
          'MALFORMED_RESPONSE',
          `Failed to read Resend response: ${detail}`,
          response.status >= 500,
          response.status,
          [config.apiKey]
        );
      }

      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        return failResult(
          'resend',
          'PROVIDER_HTTP_ERROR',
          extractProviderErrorDetail(response.status, rawBody, config.apiKey),
          retryable,
          response.status,
          [config.apiKey]
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return failResult(
          'resend',
          'MALFORMED_RESPONSE',
          'Resend API returned a non-JSON success response.',
          false,
          response.status,
          [config.apiKey]
        );
      }

      const messageId =
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).id === 'string'
          ? String((parsed as Record<string, unknown>).id).trim()
          : '';

      if (!messageId) {
        return failResult(
          'resend',
          'MALFORMED_RESPONSE',
          'Resend API response is missing a valid message id.',
          false,
          response.status,
          [config.apiKey]
        );
      }

      return {
        ok: true,
        deliveryStatus: 'SENT',
        provider: 'resend',
        messageId
      };
    }
  };
}

/**
 * Validates input and sends a transactional email via the configured provider.
 * Defaults to Resend using `RESEND_API_KEY` and `RESEND_FROM_EMAIL`.
 */
export async function sendEmail(
  input: EmailMessageInput,
  options: EmailServiceOptions = {},
  provider?: EmailProviderAdapter
): Promise<EmailSendResult> {
  const activeProvider = provider ?? createResendProvider(options);
  const validation = validateAndNormalizeMessage(input);
  if (!validation.ok) {
    return failResult(activeProvider.name, 'INVALID_INPUT', validation.error, false);
  }
  return activeProvider.send(validation.value);
}

/**
 * Convenience helper for verification emails using `APP_URL`.
 * Not wired into registration or verification endpoints yet (Phase 2, Step 3).
 */
export async function sendVerificationEmail(
  input: VerificationEmailInput,
  options: EmailServiceOptions = {},
  provider?: EmailProviderAdapter
): Promise<EmailSendResult> {
  const env = options.env ?? process.env;
  const activeProvider = provider ?? createResendProvider(options);

  const linkResult = buildVerificationLink(input.token, env);
  if (!linkResult.ok) {
    return failResult(activeProvider.name, linkResult.errorCode, linkResult.error, false);
  }

  const contentResult = buildVerificationEmailContent({
    verificationUrl: linkResult.url,
    recipientName: input.recipientName,
    expiresInMinutes: input.expiresInMinutes
  });
  if (!contentResult.ok) {
    return failResult(activeProvider.name, 'INVALID_INPUT', contentResult.error, false);
  }

  return sendEmail(
    {
      to: input.to,
      subject: contentResult.content.subject,
      html: contentResult.content.html,
      text: contentResult.content.text,
      tags: [{ name: 'category', value: 'email_verification' }],
      idempotencyKey: input.idempotencyKey
    },
    options,
    activeProvider
  );
}
