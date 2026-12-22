import assert from 'node:assert/strict';
import {
  buildVerificationEmailContent,
  buildVerificationLink,
  sendEmail,
  sendVerificationEmail,
  type EmailDeliveryStatus,
  type EmailProviderAdapter
} from '../src/server/emailService.ts';

const TEST_API_KEY = 're_test_fake_secret_value_987654321';
const TEST_FROM = 'WorkerVibes <no-reply@example.test>';
const TEST_APP_URL = 'https://app.example.test';

const validEnv: Record<string, string> = {
  RESEND_API_KEY: TEST_API_KEY,
  RESEND_FROM_EMAIL: TEST_FROM,
  APP_URL: TEST_APP_URL
};

const baseMessage = {
  to: ' Worker@Example.Test ',
  subject: 'Welcome to WorkerVibes',
  html: '<p>Hello worker</p>',
  text: 'Hello worker'
};

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function runEmailServiceTests() {
  // Capture console output to verify secrets are never logged.
  const loggedLines: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...args: unknown[]) => {
    loggedLines.push(args.map(String).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    loggedLines.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    loggedLines.push(args.map(String).join(' '));
  };

  const allowedStatuses: EmailDeliveryStatus[] = ['PENDING', 'SENT', 'FAILED'];
  assert.deepEqual(allowedStatuses, ['PENDING', 'SENT', 'FAILED']);

  try {
    // 1. Successful Resend API response
    {
      let capturedUrl = '';
      let capturedInit: RequestInit | undefined;
      const mockFetch: typeof fetch = async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return createJsonResponse({ id: 'msg_12345' }, 200);
      };

      const result = await sendEmail(
        {
          ...baseMessage,
          replyTo: 'Support@Example.Test',
          tags: [{ name: 'category', value: 'test_email' }],
          idempotencyKey: 'idem-key-1'
        },
        { env: validEnv, fetchImpl: mockFetch }
      );

      assert.equal(result.ok, true);
      assert.equal(result.deliveryStatus, 'SENT');
      assert.equal(result.provider, 'resend');
      assert.equal(result.messageId, 'msg_12345');

      assert.equal(capturedUrl, 'https://api.resend.com/emails');
      assert.equal(capturedInit?.method, 'POST');
      const headers = capturedInit?.headers as Record<string, string>;
      assert.equal(headers.Authorization, `Bearer ${TEST_API_KEY}`);
      assert.equal(headers['Content-Type'], 'application/json');
      assert.equal(headers['Idempotency-Key'], 'idem-key-1');

      const sentBody = JSON.parse(String(capturedInit?.body));
      assert.equal(sentBody.from, TEST_FROM);
      assert.deepEqual(sentBody.to, ['worker@example.test']);
      assert.equal(sentBody.subject, baseMessage.subject);
      assert.equal(sentBody.html, baseMessage.html);
      assert.equal(sentBody.text, baseMessage.text);
      assert.equal(sentBody.reply_to, 'support@example.test');
      assert.deepEqual(sentBody.tags, [{ name: 'category', value: 'test_email' }]);
    }

    // 2. Missing API key
    {
      let called = false;
      const mockFetch: typeof fetch = async () => {
        called = true;
        return createJsonResponse({ id: 'should_not_run' }, 200);
      };

      const result = await sendEmail(baseMessage, {
        env: { RESEND_FROM_EMAIL: TEST_FROM, APP_URL: TEST_APP_URL },
        fetchImpl: mockFetch
      });

      assert.equal(called, false);
      assert.equal(result.ok, false);
      assert.equal(result.deliveryStatus, 'FAILED');
      assert.equal(result.errorCode, 'MISSING_API_KEY');
      assert.equal(result.retryable, false);
    }

    // 3. Missing sender configuration (and invalid sender format)
    {
      let called = false;
      const mockFetch: typeof fetch = async () => {
        called = true;
        return createJsonResponse({ id: 'should_not_run' }, 200);
      };

      const missingFrom = await sendEmail(baseMessage, {
        env: { RESEND_API_KEY: TEST_API_KEY, APP_URL: TEST_APP_URL },
        fetchImpl: mockFetch
      });
      assert.equal(called, false);
      assert.equal(missingFrom.ok, false);
      assert.equal(missingFrom.deliveryStatus, 'FAILED');
      assert.equal(missingFrom.errorCode, 'MISSING_FROM_EMAIL');

      const invalidFrom = await sendEmail(baseMessage, {
        env: { RESEND_API_KEY: TEST_API_KEY, RESEND_FROM_EMAIL: 'not-an-email' },
        fetchImpl: mockFetch
      });
      assert.equal(called, false);
      assert.equal(invalidFrom.ok, false);
      assert.equal(invalidFrom.errorCode, 'INVALID_FROM_EMAIL');
    }

    // 4. Resend HTTP errors (422 non-retryable, 429 & 500 retryable)
    {
      const mock422: typeof fetch = async () =>
        createJsonResponse(
          { name: 'validation_error', message: 'Domain is not verified' },
          422
        );
      const res422 = await sendEmail(baseMessage, { env: validEnv, fetchImpl: mock422 });
      assert.equal(res422.ok, false);
      assert.equal(res422.deliveryStatus, 'FAILED');
      assert.equal(res422.errorCode, 'PROVIDER_HTTP_ERROR');
      assert.equal(res422.statusCode, 422);
      assert.equal(res422.retryable, false);
      assert.ok(res422.error.includes('validation_error'));
      assert.ok(res422.error.includes('Domain is not verified'));

      const mock429: typeof fetch = async () =>
        createJsonResponse({ name: 'rate_limit_exceeded', message: 'Too many requests' }, 429);
      const res429 = await sendEmail(baseMessage, { env: validEnv, fetchImpl: mock429 });
      assert.equal(res429.ok, false);
      assert.equal(res429.statusCode, 429);
      assert.equal(res429.retryable, true);

      const mock503: typeof fetch = async () => new Response('Internal failure', { status: 503 });
      const res503 = await sendEmail(baseMessage, { env: validEnv, fetchImpl: mock503 });
      assert.equal(res503.ok, false);
      assert.equal(res503.statusCode, 503);
      assert.equal(res503.retryable, true);
      assert.ok(!res503.error.includes('Internal failure'));
    }

    // 5. Network failure and timeout
    {
      const mockNetworkFail: typeof fetch = async () => {
        throw new TypeError('fetch failed: connection reset');
      };
      const netResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockNetworkFail
      });
      assert.equal(netResult.ok, false);
      assert.equal(netResult.deliveryStatus, 'FAILED');
      assert.equal(netResult.errorCode, 'NETWORK_ERROR');
      assert.equal(netResult.retryable, true);

      const mockTimeout: typeof fetch = async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      const timeoutResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockTimeout,
        timeoutMs: 15
      });
      assert.equal(timeoutResult.ok, false);
      assert.equal(timeoutResult.deliveryStatus, 'FAILED');
      assert.equal(timeoutResult.errorCode, 'TIMEOUT');
      assert.equal(timeoutResult.retryable, true);
    }

    // 6. Malformed provider responses
    {
      const mockNonJson: typeof fetch = async () =>
        new Response('<html>ok</html>', { status: 200 });
      const nonJsonResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockNonJson
      });
      assert.equal(nonJsonResult.ok, false);
      assert.equal(nonJsonResult.deliveryStatus, 'FAILED');
      assert.equal(nonJsonResult.errorCode, 'MALFORMED_RESPONSE');

      const mockMissingId: typeof fetch = async () => createJsonResponse({ status: 'ok' }, 200);
      const missingIdResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockMissingId
      });
      assert.equal(missingIdResult.ok, false);
      assert.equal(missingIdResult.errorCode, 'MALFORMED_RESPONSE');

      const mockBlankId: typeof fetch = async () => createJsonResponse({ id: '   ' }, 200);
      const blankIdResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockBlankId
      });
      assert.equal(blankIdResult.ok, false);
      assert.equal(blankIdResult.errorCode, 'MALFORMED_RESPONSE');
    }

    // 7. Secrets are never exposed in returned errors or logs
    {
      const otherKeyPattern = 're_another_secret_token_123456';
      const mockLeakyHttp: typeof fetch = async () =>
        createJsonResponse(
          {
            name: 'invalid_api_key',
            message: `Invalid key ${TEST_API_KEY} with header Bearer ${otherKeyPattern}`
          },
          401
        );

      const leakyHttpResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockLeakyHttp
      });
      assert.equal(leakyHttpResult.ok, false);
      assert.ok(!leakyHttpResult.error.includes(TEST_API_KEY));
      assert.ok(!leakyHttpResult.error.includes(otherKeyPattern));
      assert.ok(leakyHttpResult.error.includes('[REDACTED]'));

      const mockLeakyNetwork: typeof fetch = async () => {
        throw new Error(`Proxy rejected Authorization: Bearer ${TEST_API_KEY}`);
      };
      const leakyNetResult = await sendEmail(baseMessage, {
        env: validEnv,
        fetchImpl: mockLeakyNetwork
      });
      assert.equal(leakyNetResult.ok, false);
      assert.ok(!leakyNetResult.error.includes(TEST_API_KEY));
      assert.ok(leakyNetResult.error.includes('[REDACTED]'));
    }

    // 8. Input validation & verification email builder + APP_URL handling
    {
      const invalidRecipient = await sendEmail(
        { ...baseMessage, to: 'bad-address' },
        { env: validEnv, fetchImpl: async () => createJsonResponse({ id: 'x' }, 200) }
      );
      assert.equal(invalidRecipient.ok, false);
      assert.equal(invalidRecipient.errorCode, 'INVALID_INPUT');

      const crlfSubject = await sendEmail(
        { ...baseMessage, subject: 'Hello\r\nBcc: evil@example.test' },
        { env: validEnv, fetchImpl: async () => createJsonResponse({ id: 'x' }, 200) }
      );
      assert.equal(crlfSubject.ok, false);
      assert.equal(crlfSubject.errorCode, 'INVALID_INPUT');

      // Sender spoofing via extra property is ignored; RESEND_FROM_EMAIL is always used.
      let capturedFrom = '';
      const spoofAttempt = await sendEmail(
        {
          ...baseMessage,
          from: 'attacker@evil.test'
        } as typeof baseMessage,
        {
          env: validEnv,
          fetchImpl: async (_url, init) => {
            capturedFrom = JSON.parse(String(init?.body)).from;
            return createJsonResponse({ id: 'msg_safe' }, 200);
          }
        }
      );
      assert.equal(spoofAttempt.ok, true);
      assert.equal(capturedFrom, TEST_FROM);

      const missingAppUrl = buildVerificationLink('tok_1234567890abcdef', {});
      assert.equal(missingAppUrl.ok, false);
      assert.equal(missingAppUrl.errorCode, 'INVALID_APP_URL');

      const badContentScheme = buildVerificationEmailContent({
        verificationUrl: 'javascript:alert(1)'
      });
      assert.equal(badContentScheme.ok, false);

      let sentVerificationBody: Record<string, unknown> = {};
      const verifySend = await sendVerificationEmail(
        {
          to: 'candidate@example.test',
          token: 'opaque_token_abc123',
          recipientName: '<script>alert(1)</script>',
          expiresInMinutes: 30
        },
        {
          env: validEnv,
          fetchImpl: async (_url, init) => {
            sentVerificationBody = JSON.parse(String(init?.body));
            return createJsonResponse({ id: 'msg_verify_1' }, 200);
          }
        }
      );
      assert.equal(verifySend.ok, true);
      assert.equal(verifySend.deliveryStatus, 'SENT');
      assert.ok(String(sentVerificationBody.text).includes('https://app.example.test/verify-email?token=opaque_token_abc123'));
      assert.ok(!String(sentVerificationBody.html).includes('<script>'));
      assert.ok(String(sentVerificationBody.html).includes('&lt;script&gt;'));
    }

    // 9. Provider adapter abstraction allows swapping Resend cleanly
    {
      const customProvider: EmailProviderAdapter = {
        name: 'resend',
        async send(message) {
          assert.deepEqual(message.to, ['worker@example.test']);
          return {
            ok: true,
            deliveryStatus: 'SENT',
            provider: 'resend',
            messageId: 'custom_1'
          };
        }
      };
      const adapterResult = await sendEmail(baseMessage, { env: {} }, customProvider);
      assert.equal(adapterResult.ok, true);
      assert.equal(adapterResult.messageId, 'custom_1');
    }

    // Verify no console output ever leaked the test API key
    for (const line of loggedLines) {
      assert.ok(!line.includes(TEST_API_KEY), 'Console output must never contain API key');
    }
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }

  console.log('ALL EMAIL SERVICE TESTS PASSED: 9 mocked test groups verified.');
}

runEmailServiceTests().catch((err) => {
  console.error('Email service test suite failed:', err);
  process.exit(1);
});
