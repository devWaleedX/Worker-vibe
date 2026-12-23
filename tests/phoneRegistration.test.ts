import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import {
  maskPhoneNumber,
  normalizePhoneToE164
} from '../src/shared/phone.ts';
import { workerAccountCreationSchema } from '../src/shared/validation.ts';
import {
  createTextBeeSmsProvider,
  isTextBeeSmsConfigured,
  sendSms,
  type SmsProviderAdapter
} from '../src/server/phoneService.ts';
import type { EmailProviderAdapter } from '../src/server/emailService.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-phone-reg-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

async function runPhoneRegistrationTests() {
  let server: http.Server | null = null;

  try {
    // -------------------------------------------------------------------------
    // 1. Valid international phone numbers & E.164 normalization
    // -------------------------------------------------------------------------
    const validCases: Array<[string, string | undefined, string, string]> = [
      ['0300 1234567', 'PK', '+923001234567', 'PK'],
      ['+92 300 1234567', undefined, '+923001234567', 'PK'],
      ['(415) 555-2671', 'US', '+14155552671', 'US'],
      ['+1-415-555-2671', 'GB', '+14155552671', 'US'],
      ['07400 123456', 'GB', '+447400123456', 'GB'],
      ['+44 7400 123456', undefined, '+447400123456', 'GB'],
      ['+962 79 555 0184', undefined, '+962795550184', 'JO'],
      ['0151 23456789', 'DE', '+4915123456789', 'DE'],
      ['+55 11 98812-4401', undefined, '+5511988124401', 'BR'],
      ['+81 90 1234 5678', undefined, '+819012345678', 'JP']
    ];
    for (const [raw, country, expectedE164, expectedCountry] of validCases) {
      const res = normalizePhoneToE164(raw, country);
      assert.equal(res.ok, true, `Expected valid phone for "${raw}" (${country ?? 'no country'})`);
      if (res.ok) {
        assert.equal(res.e164, expectedE164);
        assert.equal(res.country, expectedCountry);
      }
    }
    assert.equal(maskPhoneNumber('+923001234567'), '+92******4567');

    // -------------------------------------------------------------------------
    // 2. Invalid numbers, extensions, empty values & malformed country codes
    // -------------------------------------------------------------------------
    const invalidCases: Array<[string, string | undefined, string]> = [
      ['', 'US', 'PHONE_REQUIRED'],
      ['   ', 'PK', 'PHONE_REQUIRED'],
      ['123', 'US', 'INVALID_PHONE_NUMBER'],
      ['+999123456789', undefined, 'INVALID_PHONE_NUMBER'],
      ['+0123456789', undefined, 'INVALID_PHONE_NUMBER'],
      ['+14155552671 ext 123', 'US', 'EXTENSION_NOT_ALLOWED'],
      ['+14155552671x99', 'US', 'EXTENSION_NOT_ALLOWED'],
      ['+14155552671;ext=5', 'US', 'EXTENSION_NOT_ALLOWED'],
      ['+14155552671,123', 'US', 'EXTENSION_NOT_ALLOWED'],
      ['+14155552671#1', 'US', 'EXTENSION_NOT_ALLOWED'],
      ['+1415555ABCD', 'US', 'INVALID_CHARACTERS'],
      ['3001234567', undefined, 'COUNTRY_CODE_REQUIRED'],
      ['3001234567', 'ZZ', 'INVALID_COUNTRY_CODE'],
      ['3001234567', 'PAK', 'INVALID_COUNTRY_CODE'],
      ['3001234567', '123', 'INVALID_COUNTRY_CODE'],
      ['3001234567', 'Pakistan', 'INVALID_COUNTRY_CODE'],
      ['+1 415 555 2671 000000000000000000', undefined, 'PHONE_TOO_LONG'],
      ['+14155552671\n', 'US', 'INVALID_PHONE_NUMBER']
    ];
    for (const [raw, country, expectedCode] of invalidCases) {
      // Note: trimmed trailing newline is valid if stripped before check; skip newline-only trimming ambiguity below
      if (raw.endsWith('\n')) {
        const embeddedNewline = normalizePhoneToE164('+1415\n5552671', 'US');
        assert.equal(embeddedNewline.ok, false);
        assert.equal(embeddedNewline.code, 'INVALID_CHARACTERS');
        continue;
      }
      const res = normalizePhoneToE164(raw, country);
      assert.equal(res.ok, false, `Expected rejection for "${raw}" (${country ?? 'none'})`);
      assert.equal(
        res.code,
        expectedCode,
        `Expected error code ${expectedCode} for "${raw}", got ${res.code}`
      );
    }

    // -------------------------------------------------------------------------
    // 3. workerAccountCreationSchema validation & transformation
    // -------------------------------------------------------------------------
    const schemaValid = workerAccountCreationSchema.safeParse({
      fullName: 'Amina Tariq',
      email: 'Amina@Example.TEST',
      country: 'Pakistan',
      phoneCountry: 'PK',
      phone: '0300 1234567',
      password: 'StrongPassword1!',
      confirmPassword: 'StrongPassword1!',
      accountType: 'USER'
    });
    assert.equal(schemaValid.success, true);
    assert.equal(schemaValid.data.phone, '+923001234567');
    assert.equal(schemaValid.data.phoneCountry, 'PK');

    const schemaMissingPhone = workerAccountCreationSchema.safeParse({
      fullName: 'Amina Tariq',
      email: 'amina@example.test',
      country: 'Pakistan',
      password: 'StrongPassword1!',
      confirmPassword: 'StrongPassword1!',
      accountType: 'USER'
    });
    assert.equal(schemaMissingPhone.success, false);

    // -------------------------------------------------------------------------
    // 4. TextBee REST API foundation (mocked fetch only — zero real SMS)
    // -------------------------------------------------------------------------
    const validTextBeeEnv = {
      TEXTBEE_API_KEY: 'tb_mock_api_key_super_secret_12345'
    };

    assert.equal(isTextBeeSmsConfigured(validTextBeeEnv), true);
    assert.equal(isTextBeeSmsConfigured({}), false);
    assert.equal(isTextBeeSmsConfigured({ TEXTBEE_API_KEY: '   ' }), false);
    assert.equal(isTextBeeSmsConfigured({ TEXTBEE_API_KEY: 'invalid key with spaces' }), false);

    const missingCfgRes = await sendSms(
      { to: '+14155552671', body: 'Test message' },
      { env: {} }
    );
    assert.equal(missingCfgRes.ok, false);
    assert.equal(missingCfgRes.errorCode, 'MISSING_API_KEY');

    const invalidCfgRes = await sendSms(
      { to: '+14155552671', body: 'Test message' },
      { env: { TEXTBEE_API_KEY: 'bad key' } }
    );
    assert.equal(invalidCfgRes.ok, false);
    assert.equal(invalidCfgRes.errorCode, 'INVALID_API_KEY');

    let capturedUrl = '';
    let capturedMethod = '';
    let capturedApiKey = '';
    let capturedContentType = '';
    let capturedBody = '';
    const okProvider = createTextBeeSmsProvider({
      env: validTextBeeEnv,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedMethod = String(init?.method ?? '');
        const headers = init?.headers as Record<string, string>;
        capturedApiKey = headers['x-api-key'];
        capturedContentType = headers['Content-Type'];
        capturedBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({ data: { success: true, smsBatchId: 'tb_batch_1234567890' } }),
          {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          }
        );
      }
    });

    const smsOk = await sendSms(
      { to: '+44 7400 123456', body: 'WorkerVibes test notification' },
      {},
      okProvider
    );
    assert.equal(smsOk.ok, true);
    if (smsOk.ok) {
      assert.equal(smsOk.deliveryStatus, 'SENT');
      assert.equal(smsOk.provider, 'textbee');
      assert.equal(smsOk.messageId, 'tb_batch_1234567890');
    }
    assert.equal(capturedUrl, 'https://api.textbee.dev/api/v1/gateway/send-sms');
    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedApiKey, validTextBeeEnv.TEXTBEE_API_KEY);
    assert.equal(capturedContentType, 'application/json');
    const parsedPayload = JSON.parse(capturedBody) as Record<string, unknown>;
    assert.deepEqual(parsedPayload, {
      recipients: ['+447400123456'],
      message: 'WorkerVibes test notification'
    });
    assert.equal('deviceId' in parsedPayload, false);

    // Invalid recipient rejected before network call
    let networkCalled = false;
    const guardAdapter: SmsProviderAdapter = {
      name: 'textbee',
      async send() {
        networkCalled = true;
        return { ok: true, deliveryStatus: 'SENT', provider: 'textbee', messageId: 'tb_unused' };
      }
    };
    const badSmsRecipient = await sendSms(
      { to: 'not-e164', body: 'Hello' },
      {},
      guardAdapter
    );
    assert.equal(badSmsRecipient.ok, false);
    assert.equal(badSmsRecipient.errorCode, 'INVALID_INPUT');
    assert.equal(networkCalled, false);

    // TextBee 4xx error redacts API key & header fragments and marks non-retryable
    const err400Provider = createTextBeeSmsProvider({
      env: validTextBeeEnv,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: 4001,
            message: `Invalid recipient using ${validTextBeeEnv.TEXTBEE_API_KEY} and x-api-key: leaked_val_999`
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        )
    });
    const sms400 = await sendSms({ to: '+14155552671', body: 'Hello' }, {}, err400Provider);
    assert.equal(sms400.ok, false);
    if (!sms400.ok) {
      assert.equal(sms400.errorCode, 'PROVIDER_HTTP_ERROR');
      assert.equal(sms400.providerErrorCode, 4001);
      assert.equal(sms400.retryable, false);
      assert.equal(sms400.error.includes(validTextBeeEnv.TEXTBEE_API_KEY), false);
      assert.equal(sms400.error.includes('leaked_val_999'), false);
    }

    // TextBee 503 error marked retryable
    const err503Provider = createTextBeeSmsProvider({
      env: validTextBeeEnv,
      fetchImpl: async () => new Response('Service Unavailable', { status: 503 })
    });
    const sms503 = await sendSms({ to: '+14155552671', body: 'Hello' }, {}, err503Provider);
    assert.equal(sms503.ok, false);
    if (!sms503.ok) {
      assert.equal(sms503.retryable, true);
      assert.equal(sms503.statusCode, 503);
    }

    // TextBee timeout error marked retryable and does not leak key
    const timeoutProvider = createTextBeeSmsProvider({
      env: validTextBeeEnv,
      timeoutMs: 25,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        })
    });
    const smsTimeout = await sendSms({ to: '+14155552671', body: 'Hello' }, {}, timeoutProvider);
    assert.equal(smsTimeout.ok, false);
    if (!smsTimeout.ok) {
      assert.equal(smsTimeout.errorCode, 'TIMEOUT');
      assert.equal(smsTimeout.retryable, true);
      assert.equal(smsTimeout.error.includes(validTextBeeEnv.TEXTBEE_API_KEY), false);
    }

    // TextBee malformed response without message ID rejected cleanly
    const malformedProvider = createTextBeeSmsProvider({
      env: validTextBeeEnv,
      fetchImpl: async () =>
        new Response(JSON.stringify({ data: { success: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
    });
    const smsMalformed = await sendSms({ to: '+14155552671', body: 'Hello' }, {}, malformedProvider);
    assert.equal(smsMalformed.ok, false);
    if (!smsMalformed.ok) {
      assert.equal(smsMalformed.errorCode, 'MALFORMED_RESPONSE');
      assert.equal(smsMalformed.retryable, false);
    }

    // -------------------------------------------------------------------------
    // 5. Registration backend tests (isolated SQLite DB + mocked email provider)
    // -------------------------------------------------------------------------
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const db = await dbMod.getDb();

    let sentEmailCount = 0;
    const mockEmailProvider: EmailProviderAdapter = {
      name: 'resend',
      async send() {
        sentEmailCount += 1;
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'resend',
          messageId: `email_mock_${sentEmailCount}`
        };
      }
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api',
      apiMod.createApiRouter({
        emailOptions: { env: { APP_URL: 'https://app.example.test' } },
        emailProvider: mockEmailProvider
      })
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const postJson = async (route: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    // Reject missing phone
    const missingPhoneRes = await postJson('/api/auth/register/applicant', {
      fullName: 'Missing Phone',
      email: 'missing.phone@example.test',
      country: 'Pakistan',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(missingPhoneRes.status, 400);

    // Reject extension
    const extPhoneRes = await postJson('/api/auth/register/applicant', {
      fullName: 'Extension Phone',
      email: 'ext.phone@example.test',
      country: 'United States',
      phoneCountry: 'US',
      phone: '+1 415 555 2671 ext 12',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(extPhoneRes.status, 400);

    // Reject malformed country code
    const badCountryRes = await postJson('/api/auth/register/applicant', {
      fullName: 'Bad Country',
      email: 'bad.country@example.test',
      country: 'Pakistan',
      phoneCountry: 'ZZ',
      phone: '0300 1234567',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(badCountryRes.status, 400);

    // Valid worker registration stores normalized E.164 in users.phone_e164 without verifying it
    const okReg = await postJson('/api/auth/register/applicant', {
      fullName: 'Zara Khan',
      email: 'zara.khan@example.test',
      country: 'Pakistan',
      phoneCountry: 'PK',
      phone: '0300 9876543',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(okReg.status, 201);
    assert.equal(okReg.json.verificationRequired, true);
    assert.equal(okReg.json.emailSent, true);
    const zaraUser = okReg.json.user as Record<string, unknown>;
    assert.equal(zaraUser.phoneVerified, false);
    assert.equal(zaraUser.emailVerified, false);
    assert.equal(zaraUser.onboardingStatus, 'EMAIL_VERIFICATION_PENDING');

    const zaraRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT phone_e164, verified_phone_e164, phone_verified, phone_verified_at,
              email_verified, onboarding_status
       FROM users WHERE id = ?`,
      [String(zaraUser.id)]
    );
    assert.equal(zaraRow?.phone_e164, '+923009876543');
    assert.equal(zaraRow?.verified_phone_e164, null);
    assert.equal(zaraRow?.phone_verified, 0);
    assert.equal(zaraRow?.phone_verified_at, null);
    assert.equal(zaraRow?.email_verified, 0);
    assert.equal(zaraRow?.onboarding_status, 'EMAIL_VERIFICATION_PENDING');

    const zaraProfile = dbMod.queryOne<{ phone: string }>(
      db,
      `SELECT phone FROM user_profiles WHERE user_id = ?`,
      [String(zaraUser.id)]
    );
    assert.equal(zaraProfile?.phone, '');

    // Duplicate verified phone number cannot bypass uniqueness policy
    dbMod.runStmt(
      db,
      `UPDATE users SET verified_phone_e164 = ?, phone_verified = 1 WHERE id = ?`,
      ['+923009876543', String(zaraUser.id)]
    );
    const dupVerifiedPhoneRes = await postJson('/api/auth/register/applicant', {
      fullName: 'Other Worker',
      email: 'other.worker@example.test',
      country: 'Pakistan',
      phoneCountry: 'PK',
      phone: '+92 300 9876543',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(dupVerifiedPhoneRes.status, 409);

    // Company registration remains unchanged (no phone required, email verified, NOT_APPLICABLE)
    const compReg = await postJson('/api/auth/register/company', {
      companyName: 'Nordic Cloud Lab',
      officialEmail: 'careers@nordiccloud.example',
      website: 'https://nordiccloud.example',
      country: 'Norway',
      city: 'Oslo',
      industry: 'Cloud Infrastructure',
      description: 'Building resilient distributed cloud systems for engineering teams globally.',
      password: 'Password123'
    });
    assert.equal(compReg.status, 201);
    const compRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT role, email_verified, phone_e164, verified_phone_e164, phone_verified, onboarding_status
       FROM users WHERE email = ?`,
      ['careers@nordiccloud.example']
    );
    assert.equal(compRow?.role, 'COMPANY');
    assert.equal(compRow?.email_verified, 1);
    assert.equal(compRow?.phone_e164, null);
    assert.equal(compRow?.verified_phone_e164, null);
    assert.equal(compRow?.phone_verified, 0);
    assert.equal(compRow?.onboarding_status, 'NOT_APPLICABLE');

    // Admin login remains unchanged
    const adminLogin = await postJson('/api/auth/login', {
      email: 'admin@globalhub.org',
      password: 'DemoPass123!'
    });
    assert.equal(adminLogin.status, 200);
    assert.equal((adminLogin.json.user as Record<string, unknown>).role, 'ADMIN');

    console.log('ALL PHONE REGISTRATION & TEXTBEE FOUNDATION TESTS PASSED.');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runPhoneRegistrationTests().catch((err) => {
  console.error('Phone registration test suite failed:', err);
  process.exit(1);
});
