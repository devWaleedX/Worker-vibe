import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import type { EmailProviderAdapter, NormalizedEmailMessage } from '../src/server/emailService.ts';
import type { NormalizedSmsMessage, SmsProviderAdapter } from '../src/server/phoneService.ts';
import {
  sendPhoneOtpSchema,
  verifyPhoneOtpSchema,
  changePendingPhoneSchema
} from '../src/shared/validation.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-phone-otp-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

function extractEmailToken(text: string): string {
  const match = text.match(/\/verify-email\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'Verification email must include token URL');
  return decodeURIComponent(match[1]);
}

function extractOtpFromSms(body: string): string {
  const match = body.match(/\b(\d{6})\b/);
  assert.ok(match, 'SMS body must contain 6-digit OTP code');
  return match[1];
}

function getCookiePair(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0];
    }
  }
  return null;
}

async function runPhoneVerificationTests() {
  let server: http.Server | null = null;

  const origConsoleLog = console.log;
  const origConsoleError = console.error;
  const origConsoleWarn = console.warn;
  const capturedLogs: string[] = [];
  const capture = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };

  try {
    // -------------------------------------------------------------------------
    // 1. Validation schemas (SMS-only v1, E.164, extensions, malformed codes)
    // -------------------------------------------------------------------------
    const validSend = sendPhoneOtpSchema.safeParse({
      phoneCountry: 'PK',
      phone: '0300 1234567',
      channel: 'SMS'
    });
    assert.equal(validSend.success, true);
    assert.equal(validSend.data.phone, '+923001234567');

    assert.equal(
      sendPhoneOtpSchema.safeParse({ phone: '+923001234567', channel: 'WHATSAPP' }).success,
      false
    );
    assert.equal(
      sendPhoneOtpSchema.safeParse({ phone: '+1 415 555 2671 ext 9', phoneCountry: 'US' }).success,
      false
    );
    assert.equal(
      sendPhoneOtpSchema.safeParse({ phone: '0300 1234567', phoneCountry: 'ZZ' }).success,
      false
    );
    assert.equal(verifyPhoneOtpSchema.safeParse({ code: '12345' }).success, false);
    assert.equal(verifyPhoneOtpSchema.safeParse({ code: '1234567' }).success, false);
    assert.equal(verifyPhoneOtpSchema.safeParse({ code: '12ab56' }).success, false);
    assert.equal(verifyPhoneOtpSchema.safeParse({ code: '004219' }).success, true);
    assert.equal(
      changePendingPhoneSchema.safeParse({ phone: '+14155552671', currentPassword: '' }).success,
      false
    );

    const dbMod = await import('../src/server/db.ts');
    const pvMod = await import('../src/server/phoneVerification.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');

    const db = await dbMod.getDb();
    const TEST_HMAC_SECRET = crypto.randomBytes(32).toString('hex');
    const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

    // Controllable clock for testing expiry, cooldown, hourly & daily limits
    let currentNow = new Date('2026-12-23T10:00:00.000Z');
    const advanceMs = (ms: number) => {
      currentNow = new Date(currentNow.getTime() + ms);
    };

    // -------------------------------------------------------------------------
    // 2. CSPRNG OTP generation & keyed HMAC-SHA256 binding
    // -------------------------------------------------------------------------
    const sampleOtp = pvMod.generatePhoneOtp();
    assert.match(sampleOtp, /^\d{6}$/);
    const h1 = pvMod.hashPhoneOtp(sampleOtp, { recordId: 'pv_1', userId: 'u_1', phoneE164: '+14155552671' }, TEST_HMAC_SECRET);
    const hDiffRecord = pvMod.hashPhoneOtp(sampleOtp, { recordId: 'pv_2', userId: 'u_1', phoneE164: '+14155552671' }, TEST_HMAC_SECRET);
    const hDiffUser = pvMod.hashPhoneOtp(sampleOtp, { recordId: 'pv_1', userId: 'u_2', phoneE164: '+14155552671' }, TEST_HMAC_SECRET);
    const hDiffPhone = pvMod.hashPhoneOtp(sampleOtp, { recordId: 'pv_1', userId: 'u_1', phoneE164: '+14155552672' }, TEST_HMAC_SECRET);
    assert.notEqual(h1, sampleOtp);
    assert.notEqual(h1, hDiffRecord);
    assert.notEqual(h1, hDiffUser);
    assert.notEqual(h1, hDiffPhone);

    // -------------------------------------------------------------------------
    // 3. Mocked Email & SMS providers + Express test app
    // -------------------------------------------------------------------------
    const sentEmails: NormalizedEmailMessage[] = [];
    const sentSmsList: NormalizedSmsMessage[] = [];
    const issuedOtps: string[] = [];
    let shouldFailSms = false;
    let smsFailureSecretLeak = 'TEXTBEE_SECRET_SHOULD_NOT_LEAK_999';

    const mockEmailProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(msg) {
        sentEmails.push(msg);
        return { ok: true, deliveryStatus: 'SENT', provider: 'resend', messageId: `em_${sentEmails.length}` };
      }
    };

    const mockSmsProvider: SmsProviderAdapter = {
      name: 'textbee',
      async send(msg) {
        if (shouldFailSms) {
          return {
            ok: false,
            deliveryStatus: 'FAILED',
            provider: 'textbee',
            errorCode: 'PROVIDER_HTTP_ERROR',
            error: 'TextBee HTTP 400 (code 4001): rejected [REDACTED]',
            providerErrorCode: 4001,
            statusCode: 400,
            retryable: false
          };
        }
        sentSmsList.push(msg);
        issuedOtps.push(extractOtpFromSms(msg.body));
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'textbee',
          messageId: `tb_mock_${sentSmsList.length}`
        };
      }
    };

    const testEnv = {
      APP_URL: 'https://app.example.test',
      PHONE_OTP_HMAC_SECRET: TEST_HMAC_SECRET,
      TEXTBEE_API_KEY: smsFailureSecretLeak
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api',
      apiMod.createApiRouter({
        emailOptions: { env: testEnv },
        emailProvider: mockEmailProvider,
        phoneVerificationDeps: {
          env: testEnv,
          smsOptions: { env: testEnv },
          smsProvider: mockSmsProvider,
          now: () => currentNow
        }
      })
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const requestJson = async (
      method: string,
      route: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const json = (await res.json()) as Record<string, unknown>;
      return {
        status: res.status,
        json,
        retryAfter: res.headers.get('retry-after'),
        setCookies: res.headers.getSetCookie?.() ?? []
      };
    };

    // Helper: register & email-verify a worker
    const createVerifiedWorker = async (
      name: string,
      email: string,
      phoneCountry: string,
      phone: string,
      password = 'Password123!'
    ) => {
      const reg = await requestJson('POST', '/api/auth/register/applicant', {
        fullName: name,
        email,
        country: 'Pakistan',
        phoneCountry,
        phone,
        password,
        confirmPassword: password,
        accountType: 'USER'
      });
      assert.equal(reg.status, 201);
      const userId = String((reg.json.user as Record<string, unknown>).id);
      const lastEmail = sentEmails[sentEmails.length - 1];
      const emailToken = extractEmailToken(lastEmail.text);
      const ver = await requestJson('POST', '/api/auth/verify-email', { token: emailToken });
      assert.equal(ver.status, 200);
      const login = await requestJson('POST', '/api/auth/login', { email, password });
      assert.equal(login.status, 200);
      const cookie = getCookiePair(login.setCookies, 'goh_session')!;
      return { userId, cookie, email, password };
    };

    // Intercept logs during sensitive OTP operations
    console.log = capture;
    console.error = capture;
    console.warn = capture;

    // -------------------------------------------------------------------------
    // 4. Unauthenticated, unverified-email, Company, Admin & Super Admin isolation
    // -------------------------------------------------------------------------
    assert.equal((await requestJson('GET', '/api/auth/phone/status')).status, 401);
    assert.equal(
      (await requestJson('POST', '/api/auth/phone/send-otp', { phone: '+923001112223' })).status,
      401
    );

    // Register worker WITHOUT verifying email
    const unverifiedReg = await requestJson('POST', '/api/auth/register/applicant', {
      fullName: 'Pending Email',
      email: 'pending.email@example.test',
      country: 'Pakistan',
      phoneCountry: 'PK',
      phone: '0300 5550001',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      accountType: 'USER'
    });
    assert.equal(unverifiedReg.status, 201);
    const unverifiedId = String((unverifiedReg.json.user as Record<string, unknown>).id);
    const forgedNormalJwt = jwt.sign({ sub: unverifiedId, role: 'USER' }, JWT_SECRET, { expiresIn: '1h' });
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Authorization: `Bearer ${forgedNormalJwt}` })).status,
      401
    );
    const directUnverified = pvMod.getPhoneVerificationStatus(db, unverifiedId, { env: testEnv });
    assert.equal(directUnverified.ok, false);
    if (!directUnverified.ok) {
      assert.equal(directUnverified.code, 'EMAIL_VERIFICATION_REQUIRED');
    }

    // Company, Admin, Super Admin must be blocked from all 4 phone endpoints
    for (const [roleEmail, rolePass] of [
      ['talent@siemens-energy-demo.org', 'DemoPass123!'],
      ['admin@globalhub.org', 'DemoPass123!'],
      ['superadmin@globalhub.org', 'DemoPass123!']
    ]) {
      const l = await requestJson('POST', '/api/auth/login', { email: roleEmail, password: rolePass });
      assert.equal(l.status, 200);
      const roleCookie = getCookiePair(l.setCookies, 'goh_session')!;
      assert.equal((await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: roleCookie })).status, 403);
      assert.equal(
        (await requestJson('POST', '/api/auth/phone/send-otp', { phone: '+923001112223' }, { Cookie: roleCookie })).status,
        403
      );
      assert.equal(
        (await requestJson('POST', '/api/auth/phone/verify-otp', { code: '123456' }, { Cookie: roleCookie })).status,
        403
      );
      assert.equal(
        (
          await requestJson(
            'POST',
            '/api/auth/phone/change-pending-phone',
            { currentPassword: rolePass, phone: '+923001112223' },
            { Cookie: roleCookie }
          )
        ).status,
        403
      );
    }

    // -------------------------------------------------------------------------
    // 5. Missing/weak HMAC secret fails closed
    // -------------------------------------------------------------------------
    const workerA = await createVerifiedWorker('Worker A', 'workera@example.test', 'PK', '0300 1110001');
    const missingSecretRes = await pvMod.sendPhoneOtp(
      db,
      { userId: workerA.userId, phone: '+923001110001' },
      { env: { PHONE_OTP_HMAC_SECRET: 'short' }, smsProvider: mockSmsProvider }
    );
    assert.equal(missingSecretRes.ok, false);
    assert.equal(missingSecretRes.code, 'OTP_SECRET_NOT_CONFIGURED');
    assert.equal(missingSecretRes.status, 503);

    // -------------------------------------------------------------------------
    // 6. Legacy Worker compatibility (optional, suggestedPhone unverified, state untouched)
    // -------------------------------------------------------------------------
    const legacyLogin = await requestJson('POST', '/api/auth/login', {
      email: 'applicant@globalhub.org',
      password: 'DemoPass123!'
    });
    assert.equal(legacyLogin.status, 200);
    const legacyCookie = getCookiePair(legacyLogin.setCookies, 'goh_session')!;
    const legacyStatus = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: legacyCookie
    });
    assert.equal(legacyStatus.status, 200);
    assert.equal(legacyStatus.json.isLegacyAccount, true);
    assert.equal(legacyStatus.json.verificationOptional, true);
    assert.equal(legacyStatus.json.phoneVerified, false);
    assert.equal(legacyStatus.json.onboardingStatus, 'LEGACY_PHONE_PENDING');
    assert.equal(legacyStatus.json.maskedPhone, null);
    assert.equal(typeof legacyStatus.json.suggestedPhone, 'string'); // pre-fill hint only

    // -------------------------------------------------------------------------
    // 7. Cross-origin rejection on state-changing endpoint
    // -------------------------------------------------------------------------
    const crossOriginRes = await requestJson(
      'POST',
      '/api/auth/phone/send-otp',
      { phone: '+923001110001' },
      { Cookie: workerA.cookie, Origin: 'https://evil.example' }
    );
    assert.equal(crossOriginRes.status, 403);

    // -------------------------------------------------------------------------
    // 8. Send OTP, verify safe status, no plaintext OTP stored/returned, cooldown
    // -------------------------------------------------------------------------
    const sendA1 = await requestJson(
      'POST',
      '/api/auth/phone/send-otp',
      { phone: '0300 1110001', phoneCountry: 'PK', channel: 'SMS' },
      { Cookie: workerA.cookie }
    );
    assert.equal(sendA1.status, 200);
    assert.equal(sendA1.json.smsSent, true);
    assert.equal(sendA1.json.deliveryStatus, 'SENT');
    assert.equal(sendA1.json.cooldownSeconds, 60);
    assert.equal(sendA1.json.remainingAttempts, 5);
    const otpA1 = issuedOtps[issuedOtps.length - 1];
    assert.equal(JSON.stringify(sendA1.json).includes(otpA1), false, 'Never return OTP in API response');

    const pvRowA1 = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT id, phone_e164, otp_hash, delivery_status, provider_message_id
       FROM phone_verifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      [workerA.userId]
    );
    assert.equal(pvRowA1?.phone_e164, '+923001110001');
    assert.equal(pvRowA1?.delivery_status, 'SENT');
    assert.equal(pvRowA1?.provider_message_id, 'tb_mock_1');
    assert.notEqual(pvRowA1?.otp_hash, otpA1);
    assert.equal(String(pvRowA1?.otp_hash).includes(otpA1), false);
    assert.equal(
      pvRowA1?.otp_hash,
      pvMod.hashPhoneOtp(
        otpA1,
        { recordId: String(pvRowA1?.id), userId: workerA.userId, phoneE164: '+923001110001' },
        TEST_HMAC_SECRET
      )
    );

    // Resend within 60 seconds blocked by cooldown
    const cooldownRes = await requestJson(
      'POST',
      '/api/auth/phone/send-otp',
      { phone: '+923001110001', channel: 'SMS' },
      { Cookie: workerA.cookie }
    );
    assert.equal(cooldownRes.status, 429);
    assert.equal(cooldownRes.json.code, 'COOLDOWN_ACTIVE');
    assert.ok(Number(cooldownRes.retryAfter) > 0);

    // Changing pending phone via send-otp WITHOUT password confirmation rejected
    advanceMs(61_000);
    const unauthSwap = await requestJson(
      'POST',
      '/api/auth/phone/send-otp',
      { phone: '+923001119999', channel: 'SMS' },
      { Cookie: workerA.cookie }
    );
    assert.equal(unauthSwap.status, 409);
    assert.equal(unauthSwap.json.code, 'PASSWORD_CONFIRMATION_REQUIRED');

    // Status reflects masked phone & remaining attempts
    const statusA = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: workerA.cookie
    });
    assert.equal(statusA.status, 200);
    assert.equal(statusA.json.phoneVerified, false);
    assert.equal(statusA.json.hasPendingPhone, true);
    assert.equal(statusA.json.remainingAttempts, 5);
    assert.equal(statusA.json.smsConfigured, true);
    assert.equal(String(statusA.json.maskedPhone).includes('1110001'), false);

    // -------------------------------------------------------------------------
    // 9. OTP Expiry (10 minutes)
    // -------------------------------------------------------------------------
    advanceMs(10 * 60_000 + 1_000);
    const expiredRes = await requestJson(
      'POST',
      '/api/auth/phone/verify-otp',
      { code: otpA1 },
      { Cookie: workerA.cookie }
    );
    assert.equal(expiredRes.status, 400);
    assert.equal(expiredRes.json.code, 'OTP_EXPIRED');

    // -------------------------------------------------------------------------
    // 10. Five failed attempts -> lockout (even correct OTP fails afterward)
    // -------------------------------------------------------------------------
    const sendA2 = pvMod.sendPhoneOtp(
      db,
      { userId: workerA.userId, phone: '+923001110001' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    const resA2 = await sendA2;
    assert.equal(resA2.ok, true);
    const otpA2 = issuedOtps[issuedOtps.length - 1];
    const wrongOtp = otpA2 === '000000' ? '999999' : '000000';

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const bad = pvMod.verifyPhoneOtp(
        db,
        { userId: workerA.userId, code: wrongOtp },
        { env: testEnv, now: () => currentNow }
      );
      assert.equal(bad.ok, false);
      assert.equal(bad.code, 'INVALID_OTP');
      assert.equal(bad.remainingAttempts, 5 - attempt);
    }
    const fifthBad = pvMod.verifyPhoneOtp(
      db,
      { userId: workerA.userId, code: wrongOtp },
      { env: testEnv, now: () => currentNow }
    );
    assert.equal(fifthBad.ok, false);
    assert.equal(fifthBad.status, 429);
    assert.equal(fifthBad.code, 'OTP_LOCKED');
    assert.equal(fifthBad.remainingAttempts, 0);

    // Even the correct OTP fails after lockout
    const afterLock = pvMod.verifyPhoneOtp(
      db,
      { userId: workerA.userId, code: otpA2 },
      { env: testEnv, now: () => currentNow }
    );
    assert.equal(afterLock.ok, false);
    assert.equal(afterLock.code, 'OTP_LOCKED');

    // -------------------------------------------------------------------------
    // 11. Password-required change pending phone (invalidates old OTP)
    // -------------------------------------------------------------------------
    advanceMs(61_000);
    const sendA3 = await pvMod.sendPhoneOtp(
      db,
      { userId: workerA.userId, phone: '+923001110001' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(sendA3.ok, true);
    const otpA3Old = issuedOtps[issuedOtps.length - 1];

    advanceMs(61_000);
    const wrongPwChange = await requestJson(
      'POST',
      '/api/auth/phone/change-pending-phone',
      { currentPassword: 'WrongPassword!', phone: '+923001110099', channel: 'SMS' },
      { Cookie: workerA.cookie }
    );
    assert.equal(wrongPwChange.status, 401);
    assert.equal(wrongPwChange.json.code, 'INVALID_PASSWORD');

    const okChange = await pvMod.changePendingPhoneAndSendOtp(
      db,
      { userId: workerA.userId, currentPassword: workerA.password, phone: '0300 1110099', phoneCountry: 'PK' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(okChange.ok, true);
    const otpA4New = issuedOtps[issuedOtps.length - 1];

    // Old OTP is invalidated
    const tryOld = pvMod.verifyPhoneOtp(
      db,
      { userId: workerA.userId, code: otpA3Old },
      { env: testEnv, now: () => currentNow }
    );
    assert.equal(tryOld.ok, false);

    // -------------------------------------------------------------------------
    // 12. Concurrent verification requests & single-use OTP
    // -------------------------------------------------------------------------
    const concurrentSameUser = await Promise.all([
      requestJson('POST', '/api/auth/phone/verify-otp', { code: otpA4New }, { Cookie: workerA.cookie }),
      requestJson('POST', '/api/auth/phone/verify-otp', { code: otpA4New }, { Cookie: workerA.cookie })
    ]);
    const okCount = concurrentSameUser.filter((r) => r.status === 200).length;
    const conflictCount = concurrentSameUser.filter((r) => r.status === 409).length;
    assert.equal(okCount, 1, 'Exactly one concurrent verification must succeed');
    assert.equal(conflictCount, 1, 'Second concurrent verification must be rejected');

    const verifiedRowA = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT phone_e164, verified_phone_e164, phone_verified, phone_verified_at, onboarding_status
       FROM users WHERE id = ?`,
      [workerA.userId]
    );
    assert.equal(verifiedRowA?.phone_e164, '+923001110099');
    assert.equal(verifiedRowA?.verified_phone_e164, '+923001110099');
    assert.equal(verifiedRowA?.phone_verified, 1);
    assert.ok(verifiedRowA?.phone_verified_at);
    assert.equal(verifiedRowA?.onboarding_status, 'VERIFIED_PENDING_ONBOARDING');

    // Re-use OTP fails
    const reuseRes = pvMod.verifyPhoneOtp(
      db,
      { userId: workerA.userId, code: otpA4New },
      { env: testEnv, now: () => currentNow }
    );
    assert.equal(reuseRes.ok, false);
    assert.equal(reuseRes.status, 409);

    // -------------------------------------------------------------------------
    // 13. Duplicate verified phone exact error message (send, change, and concurrent verify race)
    // -------------------------------------------------------------------------
    const workerB = await createVerifiedWorker('Worker B', 'workerb@example.test', 'PK', '0300 2220002');
    const dupChangeRes = await pvMod.changePendingPhoneAndSendOtp(
      db,
      { userId: workerB.userId, currentPassword: workerB.password, phone: '+923001110099' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(dupChangeRes.ok, false);
    assert.equal(dupChangeRes.status, 409);
    assert.equal(dupChangeRes.error, 'This phone number is already registered with another account.');

    // Concurrent race: Worker B & Worker C both have valid OTPs for +923002220002
    const workerC = await createVerifiedWorker('Worker C', 'workerc@example.test', 'PK', '0300 3330003');
    const sendB = await pvMod.sendPhoneOtp(
      db,
      { userId: workerB.userId, phone: '+923002220002' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(sendB.ok, true);
    const otpB = issuedOtps[issuedOtps.length - 1];

    advanceMs(61_000);
    const changeC = await pvMod.changePendingPhoneAndSendOtp(
      db,
      { userId: workerC.userId, currentPassword: workerC.password, phone: '+923002220002' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(changeC.ok, true);
    const otpC = issuedOtps[issuedOtps.length - 1];

    const raceResults = await Promise.all([
      Promise.resolve(pvMod.verifyPhoneOtp(db, { userId: workerB.userId, code: otpB }, { env: testEnv, now: () => currentNow })),
      Promise.resolve(pvMod.verifyPhoneOtp(db, { userId: workerC.userId, code: otpC }, { env: testEnv, now: () => currentNow }))
    ]);
    assert.equal(raceResults.filter((r) => r.ok).length, 1);
    const loser = raceResults.find((r) => !r.ok);
    assert.ok(loser && !loser.ok);
    assert.equal(loser.status, 409);
    assert.equal(loser.code, 'DUPLICATE_PHONE');
    assert.equal(loser.error, 'This phone number is already registered with another account.');

    // -------------------------------------------------------------------------
    // 14. TextBee delivery failure persisted honestly & OTP invalidated
    // -------------------------------------------------------------------------
    const workerD = await createVerifiedWorker('Worker D', 'workerd@example.test', 'PK', '0300 4440004');
    shouldFailSms = true;
    const failSmsRes = await pvMod.sendPhoneOtp(
      db,
      { userId: workerD.userId, phone: '+923004440004' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    shouldFailSms = false;
    assert.equal(failSmsRes.ok, false);
    assert.equal(failSmsRes.code, 'DELIVERY_FAILED');
    assert.equal(failSmsRes.smsSent, false);
    assert.equal(failSmsRes.deliveryStatus, 'FAILED');
    const failedRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT delivery_status, provider_message_id, last_error, invalidated_at
       FROM phone_verifications WHERE user_id = ?`,
      [workerD.userId]
    );
    assert.equal(failedRow?.delivery_status, 'FAILED');
    assert.equal(failedRow?.provider_message_id, null);
    assert.ok(failedRow?.invalidated_at);
    assert.equal(String(failedRow?.last_error ?? '').includes('TextBee HTTP 400'), true);
    assert.equal(String(failedRow?.last_error ?? '').includes(smsFailureSecretLeak), false);

    // -------------------------------------------------------------------------
    // 15. User hourly (5) & daily (10) limits + Per-phone hourly (5) & daily (10) limits
    // -------------------------------------------------------------------------
    const workerE = await createVerifiedWorker('Worker E', 'workere@example.test', 'PK', '0300 5550005');
    for (let i = 1; i <= 5; i += 1) {
      advanceMs(61_000);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: workerE.userId, phone: '+923005550005' },
        { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Send ${i}/5 in hour 1 should succeed`);
    }
    advanceMs(61_000);
    const userHourlyBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: workerE.userId, phone: '+923005550005' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(userHourlyBlocked.ok, false);
    assert.equal(userHourlyBlocked.status, 429);
    assert.equal(userHourlyBlocked.code, 'USER_HOURLY_LIMIT_REACHED');

    // Move forward > 1 hour, send 5 more (reaching 10/day)
    advanceMs(65 * 60_000);
    for (let i = 6; i <= 10; i += 1) {
      advanceMs(61_000);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: workerE.userId, phone: '+923005550005' },
        { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Send ${i}/10 in day 1 should succeed`);
    }
    advanceMs(65 * 60_000);
    const userDailyBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: workerE.userId, phone: '+923005550005' },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(userDailyBlocked.ok, false);
    assert.equal(userDailyBlocked.status, 429);
    assert.equal(userDailyBlocked.code, 'USER_DAILY_LIMIT_REACHED');

    // Per-phone hourly limit across distinct users
    const phoneTarget = '+923006660006';
    const wordNums = ['One', 'Two', 'Three', 'Four', 'Five'];
    for (let i = 1; i <= 5; i += 1) {
      advanceMs(61_000);
      const w = await createVerifiedWorker(`PhoneUser ${wordNums[i - 1]}`, `phoneuser${i}@example.test`, 'PK', phoneTarget);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: w.userId, phone: phoneTarget },
        { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Per-phone send ${i}/5 should succeed`);
    }
    advanceMs(61_000);
    const w6 = await createVerifiedWorker('PhoneUser Six', 'phoneuser6@example.test', 'PK', phoneTarget);
    const phoneHourlyBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: w6.userId, phone: phoneTarget },
      { env: testEnv, smsOptions: { env: testEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(phoneHourlyBlocked.ok, false);
    assert.equal(phoneHourlyBlocked.status, 429);
    assert.equal(phoneHourlyBlocked.code, 'PHONE_HOURLY_LIMIT_REACHED');

    // -------------------------------------------------------------------------
    // 16. Per-IP stricter rate limiting on /api/auth/phone/send-otp (max 5 / min)
    // -------------------------------------------------------------------------
    const workerIp = await createVerifiedWorker('Worker IP', 'workerip@example.test', 'PK', '0300 7770007');
    let ipBlocked = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await requestJson(
        'POST',
        '/api/auth/phone/send-otp',
        { phone: 'bad-phone' }, // fast 400 still counts against IP limiter
        { Cookie: workerIp.cookie }
      );
      if (r.status === 429 && r.json.code === 'IP_RATE_LIMIT_REACHED') {
        ipBlocked = true;
        break;
      }
    }
    assert.equal(ipBlocked, true, 'Strict per-IP limit must return 429 IP_RATE_LIMIT_REACHED');

    // -------------------------------------------------------------------------
    // 17. Temporary dev-only OTP_HOURLY_LIMIT=10 (strictly NODE_ENV=development)
    // -------------------------------------------------------------------------
    assert.deepEqual(
      pvMod.resolvePhoneOtpLimits({ NODE_ENV: 'production', OTP_HOURLY_LIMIT: '10' }),
      {
        userHourlyMax: 5,
        phoneHourlyMax: 5,
        userDailyMax: 10,
        phoneDailyMax: 10,
        isDevOverrideActive: false
      },
      'Production must ignore OTP_HOURLY_LIMIT completely'
    );
    assert.deepEqual(
      pvMod.resolvePhoneOtpLimits({ NODE_ENV: 'test', OTP_HOURLY_LIMIT: '10' }),
      {
        userHourlyMax: 5,
        phoneHourlyMax: 5,
        userDailyMax: 10,
        phoneDailyMax: 10,
        isDevOverrideActive: false
      },
      'Non-development environments must ignore OTP_HOURLY_LIMIT'
    );
    for (const badVal of ['', '0', '-5', '10.5', 'abc']) {
      assert.equal(
        pvMod.resolvePhoneOtpLimits({ NODE_ENV: 'development', OTP_HOURLY_LIMIT: badVal }).userHourlyMax,
        5,
        `Invalid OTP_HOURLY_LIMIT="${badVal}" must fall back to production default 5`
      );
    }
    assert.deepEqual(
      pvMod.resolvePhoneOtpLimits({ NODE_ENV: 'development', OTP_HOURLY_LIMIT: '10' }),
      {
        userHourlyMax: 10,
        phoneHourlyMax: 10,
        userDailyMax: 20,
        phoneDailyMax: 20,
        isDevOverrideActive: true
      }
    );

    const devLimitEnv = {
      ...testEnv,
      NODE_ENV: 'development',
      OTP_HOURLY_LIMIT: '10'
    };
    const workerDev = await createVerifiedWorker('Worker DevOtp', 'workerdevotp@example.test', 'PK', '0300 8880008');
    const devStatus0 = pvMod.getPhoneVerificationStatus(db, workerDev.userId, {
      env: devLimitEnv,
      smsOptions: { env: devLimitEnv },
      now: () => currentNow
    });
    assert.equal(devStatus0.ok, true);
    if (devStatus0.ok) {
      assert.equal(devStatus0.data.hourlyRemaining, 10);
      assert.equal(devStatus0.data.dailyRemaining, 20);
    }

    // 10 requests succeed within one rolling hour
    for (let i = 1; i <= 10; i += 1) {
      advanceMs(61_000);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: workerDev.userId, phone: '+923008880008' },
        { env: devLimitEnv, smsOptions: { env: devLimitEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Dev send ${i}/10 in rolling hour should succeed`);
      if (r.ok) {
        assert.equal(r.remainingAttempts, 5);
        assert.equal(r.cooldownSeconds, 60);
      }
    }

    // 11th request within the same rolling hour is blocked (persisted in SQLite)
    advanceMs(61_000);
    const devStatusExhausted = pvMod.getPhoneVerificationStatus(db, workerDev.userId, {
      env: devLimitEnv,
      smsOptions: { env: devLimitEnv },
      now: () => currentNow
    });
    assert.equal(devStatusExhausted.ok, true);
    if (devStatusExhausted.ok) {
      assert.equal(devStatusExhausted.data.hourlyRemaining, 0);
    }
    const devEleventhBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: workerDev.userId, phone: '+923008880008' },
      { env: devLimitEnv, smsOptions: { env: devLimitEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(devEleventhBlocked.ok, false);
    assert.equal(devEleventhBlocked.status, 429);
    assert.equal(devEleventhBlocked.code, 'USER_HOURLY_LIMIT_REACHED');

    // Rolling 1-hour window reset: advance past 60 minutes from the oldest send
    advanceMs(61 * 60_000);
    const devAfterReset = await pvMod.sendPhoneOtp(
      db,
      { userId: workerDev.userId, phone: '+923008880008' },
      { env: devLimitEnv, smsOptions: { env: devLimitEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(devAfterReset.ok, true, 'Hourly limit must reset after the rolling 1-hour window');

    const seedVerifiedWorkerDb = (id: string, email: string) => {
      const ts = currentNow.toISOString();
      dbMod.runStmt(
        db,
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, 'USER', 'Pakistan', 1, 0, 0, 'PHONE_VERIFICATION_PENDING', ?, ?)`,
        [id, email, id, ts, ts]
      );
      return { userId: id };
    };

    // Per-phone hourly limit in development (10 allowed across distinct accounts, 11th blocked)
    const devPhoneTarget = '+923007778889';
    for (let i = 1; i <= 10; i += 1) {
      advanceMs(61_000);
      const u = seedVerifiedWorkerDb(`devphone-u${i}`, `devphone${i}@example.test`);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: u.userId, phone: devPhoneTarget },
        { env: devLimitEnv, smsOptions: { env: devLimitEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Dev per-phone send ${i}/10 should succeed`);
    }
    advanceMs(61_000);
    const u11 = seedVerifiedWorkerDb('devphone-u11', 'devphone11@example.test');
    const devPhoneEleventhBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: u11.userId, phone: devPhoneTarget },
      { env: devLimitEnv, smsOptions: { env: devLimitEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(devPhoneEleventhBlocked.ok, false);
    assert.equal(devPhoneEleventhBlocked.status, 429);
    assert.equal(devPhoneEleventhBlocked.code, 'PHONE_HOURLY_LIMIT_REACHED');

    // Production mode ignores OTP_HOURLY_LIMIT=10 and still enforces 5/hour
    const prodOverrideEnv = {
      ...testEnv,
      NODE_ENV: 'production',
      OTP_HOURLY_LIMIT: '10'
    };
    const workerProd = seedVerifiedWorkerDb('worker-prodotp', 'workerprodotp@example.test');
    for (let i = 1; i <= 5; i += 1) {
      advanceMs(61_000);
      const r = await pvMod.sendPhoneOtp(
        db,
        { userId: workerProd.userId, phone: '+923009990009' },
        { env: prodOverrideEnv, smsOptions: { env: prodOverrideEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
      );
      assert.equal(r.ok, true, `Prod send ${i}/5 should succeed`);
    }
    advanceMs(61_000);
    const prodSixthBlocked = await pvMod.sendPhoneOtp(
      db,
      { userId: workerProd.userId, phone: '+923009990009' },
      { env: prodOverrideEnv, smsOptions: { env: prodOverrideEnv }, smsProvider: mockSmsProvider, now: () => currentNow }
    );
    assert.equal(prodSixthBlocked.ok, false);
    assert.equal(prodSixthBlocked.status, 429);
    assert.equal(prodSixthBlocked.code, 'USER_HOURLY_LIMIT_REACHED');

    // -------------------------------------------------------------------------
    // 18. Verify NO plaintext OTP codes were logged
    // -------------------------------------------------------------------------
    const combinedLogs = capturedLogs.join('\n');
    for (const otp of issuedOtps) {
      assert.equal(combinedLogs.includes(otp), false, 'Raw OTP must never appear in logs');
    }

    console.log = origConsoleLog;
    console.error = origConsoleError;
    console.warn = origConsoleWarn;
    console.log(`ALL PHONE OTP BACKEND & TEXTBEE TESTS PASSED (${issuedOtps.length} mocked OTPs verified).`);
  } finally {
    console.log = origConsoleLog;
    console.error = origConsoleError;
    console.warn = origConsoleWarn;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runPhoneVerificationTests().catch((err) => {
  console.error('Phone verification test suite failed:', err);
  process.exit(1);
});
