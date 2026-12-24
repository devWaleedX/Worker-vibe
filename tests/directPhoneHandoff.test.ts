import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { EmailProviderAdapter, NormalizedEmailMessage } from '../src/server/emailService.ts';
import type { SmsProviderAdapter } from '../src/server/phoneService.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-direct-handoff-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

// Redirect SQLite DB to an isolated temp directory before importing db.ts.
process.chdir(tmpDir);

function extractRawTokenFromText(text: string): string {
  const match = text.match(/\/verify-email\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'Verification email must include /verify-email?token=...');
  return decodeURIComponent(match[1]);
}

function getCookiePair(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0];
    }
  }
  return null;
}

function getSetCookieHeader(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header;
    }
  }
  return null;
}

function isClearedCookie(header: string | null, name: string): boolean {
  return Boolean(
    header &&
      header.startsWith(`${name}=;`) &&
      (/Max-Age=0/i.test(header) || /Expires=Thu, 01 Jan 1970/i.test(header))
  );
}

async function runDirectPhoneHandoffTests() {
  let server: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const evMod = await import('../src/server/emailVerification.ts');
    const ppsMod = await import('../src/server/pendingPhoneSession.ts');

    const db = await dbMod.getDb();
    const jwtSecret = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';
    const derivedPhoneSecret = crypto
      .createHmac('sha256', jwtSecret)
      .update('goh:pending_phone_verification:v1', 'utf8')
      .digest('hex');

    const sentEmails: NormalizedEmailMessage[] = [];
    const mockEmailProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(message) {
        sentEmails.push(message);
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'resend',
          messageId: `handoff_email_${sentEmails.length}`
        };
      }
    };

    const sentSmsOtps: string[] = [];
    const testHmacSecret = crypto.randomBytes(32).toString('hex');
    const mockSmsProvider: SmsProviderAdapter = {
      name: 'textbee',
      async send(message) {
        const match = message.body.match(/\b(\d{6})\b/);
        assert.ok(match, 'SMS body must include 6-digit OTP');
        sentSmsOtps.push(match[1]);
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'textbee',
          messageId: `handoff_sms_${sentSmsOtps.length}`
        };
      }
    };
    const smsTestEnv = {
      PHONE_OTP_HMAC_SECRET: testHmacSecret,
      TEXTBEE_API_KEY: 'mock_textbee_api_key_for_handoff_tests'
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use(
      '/api',
      apiMod.createApiRouter({
        emailOptions: { env: { APP_URL: 'https://app.example.test' } },
        emailProvider: mockEmailProvider,
        phoneVerificationDeps: {
          env: smsTestEnv,
          smsOptions: { env: smsTestEnv },
          smsProvider: mockSmsProvider
        }
      })
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    async function requestJson(
      method: string,
      route: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ) {
      const res: Response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const json = (await res.json()) as Record<string, unknown>;
      return {
        status: res.status,
        json,
        setCookies: res.headers.getSetCookie()
      };
    }

    // Find a seeded internal opportunity & seed a published paid project for apply/proposal tests.
    const internalOpp = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE application_method = 'INTERNAL' AND status = 'PUBLISHED' LIMIT 1`
    );
    assert.ok(internalOpp, 'Seeded internal opportunity required for test');

    const seededCompany = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM companies WHERE is_verified = 1 AND approval_status = 'APPROVED' AND is_suspended = 0 LIMIT 1`
    );
    assert.ok(seededCompany, 'Seeded verified company required for test');

    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    dbMod.runStmt(
      db,
      `INSERT INTO paid_projects (
         id, slug, company_id, title, summary, description, category,
         budget_type, budget_min, budget_max, currency, duration, deadline,
         skills_json, status, views_count, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'FIXED', 500, 1500, 'USD', '2 weeks', ?, '["TypeScript"]', 'PUBLISHED', 0, ?, ?)`,
      [
        'proj_handoff_test',
        'proj-handoff-test',
        seededCompany.id,
        'Handoff Test Project',
        'Short project for handoff test',
        'Verify restricted phone handoff session cannot submit proposals.',
        'Engineering',
        futureIso,
        nowIso,
        nowIso
      ]
    );
    dbMod.persistDb();

    // -------------------------------------------------------------------------
    // 1. Register new Worker A, verify email with concurrent replay + stale goh_session
    // -------------------------------------------------------------------------
    const workerAPassword = 'StrongPassword1!';
    const regA = await requestJson('POST', '/api/auth/register/applicant', {
      fullName: 'Handoff Worker',
      email: 'handoff.worker@example.test',
      country: 'Germany',
      phoneCountry: 'DE',
      phone: '15123456789',
      password: workerAPassword,
      confirmPassword: workerAPassword,
      accountType: 'USER'
    });
    assert.equal(regA.status, 201);
    const workerAId = String((regA.json.user as Record<string, unknown>).id);
    const pendingEmailCookieA = getCookiePair(regA.setCookies, evMod.PENDING_SESSION_COOKIE_NAME);
    assert.ok(pendingEmailCookieA, 'Registration must issue restricted pending email cookie');
    const rawEmailTokenA = extractRawTokenFromText(sentEmails[sentEmails.length - 1].text);

    // Cross-origin POST to /auth/verify-email must be rejected.
    const crossOriginVerify = await requestJson(
      'POST',
      '/api/auth/verify-email',
      { token: rawEmailTokenA },
      { Origin: 'https://evil.example.net' }
    );
    assert.equal(crossOriginVerify.status, 403, 'Cross-origin verify-email request must be blocked');

    // Pending email cookie must NOT work on /api/auth/phone/*
    const emailCookieOnPhone = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: pendingEmailCookieA
    });
    assert.equal(emailCookieOnPhone.status, 401);

    // Concurrent verify-email replay: exactly one wins & gets restricted phone cookie.
    const staleNormalJwt = jwt.sign({ sub: 'usr_stale_other', role: 'USER' }, jwtSecret, {
      expiresIn: '1h'
    });
    const [verifyWinCandidate1, verifyWinCandidate2] = await Promise.all([
      requestJson(
        'POST',
        '/api/auth/verify-email',
        { token: rawEmailTokenA },
        { Cookie: `${pendingEmailCookieA}; goh_session=${staleNormalJwt}` }
      ),
      requestJson(
        'POST',
        '/api/auth/verify-email',
        { token: rawEmailTokenA },
        { Cookie: `${pendingEmailCookieA}; goh_session=${staleNormalJwt}` }
      )
    ]);

    const winners = [verifyWinCandidate1, verifyWinCandidate2].filter((r) => r.status === 200);
    const losers = [verifyWinCandidate1, verifyWinCandidate2].filter((r) => r.status === 400);
    assert.equal(winners.length, 1, 'Exactly one concurrent email verification may succeed');
    assert.equal(losers.length, 1, 'Concurrent duplicate email verification must fail');
    assert.equal(
      getCookiePair(losers[0].setCookies, ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME),
      null,
      'Failed email verification must NOT issue a restricted phone cookie'
    );

    const verifyA = winners[0];
    assert.equal(verifyA.json.verified, true);
    assert.equal(verifyA.json.onboardingStatus, 'PHONE_VERIFICATION_PENDING');
    assert.equal(verifyA.json.phoneVerificationSessionIssued, true);
    assert.equal(verifyA.json.redirectTo, '/verify-phone');

    // Clears pending email cookie and stale normal goh_session cookie; issues restricted phone cookie.
    assert.ok(
      isClearedCookie(
        getSetCookieHeader(verifyA.setCookies, evMod.PENDING_SESSION_COOKIE_NAME),
        evMod.PENDING_SESSION_COOKIE_NAME
      ),
      'verify-email must clear pending email verification cookie'
    );
    assert.ok(
      isClearedCookie(getSetCookieHeader(verifyA.setCookies, 'goh_session'), 'goh_session'),
      'verify-email must clear any stale normal goh_session cookie'
    );

    const phoneHandoffHeader = getSetCookieHeader(
      verifyA.setCookies,
      ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
    );
    assert.ok(phoneHandoffHeader, 'verify-email must issue restricted phone verification cookie');
    assert.match(phoneHandoffHeader, /HttpOnly/i);
    assert.match(phoneHandoffHeader, /SameSite=Lax/i);
    assert.match(phoneHandoffHeader, /Path=\/api\/auth/i);
    assert.match(phoneHandoffHeader, new RegExp(`Max-Age=${ppsMod.PENDING_PHONE_SESSION_TTL_SECONDS}`, 'i'));

    const phoneHandoffCookieA = getCookiePair(
      verifyA.setCookies,
      ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
    )!;
    const phoneHandoffRawJwtA = phoneHandoffCookieA.slice(
      `${ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME}=`.length
    );

    // Replaying the used email token must fail and issue NO cookie.
    const replayEmailToken = await requestJson('POST', '/api/auth/verify-email', {
      token: rawEmailTokenA
    });
    assert.equal(replayEmailToken.status, 400);
    assert.equal(replayEmailToken.json.code, 'TOKEN_ALREADY_USED');
    assert.equal(
      getCookiePair(replayEmailToken.setCookies, ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME),
      null
    );

    // -------------------------------------------------------------------------
    // 2. Restricted phone session permissions: BLOCKED on all non-phone endpoints
    // -------------------------------------------------------------------------
    const meWithHandoff = await requestJson('GET', '/api/auth/me', undefined, {
      Cookie: phoneHandoffCookieA
    });
    assert.equal(meWithHandoff.status, 200);
    assert.equal(
      meWithHandoff.json.user,
      null,
      '/api/auth/me must NOT treat restricted handoff cookie as a normal signed-in session'
    );

    for (const [method, route, body] of [
      ['GET', '/api/applicant/overview', undefined],
      ['GET', '/api/applicant/profile', undefined],
      ['GET', '/api/applicant/applications', undefined],
      ['GET', '/api/applicant/saved', undefined],
      ['GET', '/api/applicant/recommendations', undefined],
      ['GET', '/api/notifications', undefined],
      ['POST', '/api/notifications/read-all', {}],
      ['POST', `/api/opportunities/${internalOpp.id}/apply`, { coverNote: 'bypass attempt' }],
      [
        'POST',
        '/api/paid-projects/proj_handoff_test/proposals',
        {
          coverLetter: 'Trying to submit a project proposal using only restricted handoff cookie.',
          bidAmount: 1200,
          deliveryDays: 7
        }
      ],
      ['POST', '/api/auth/resend-verification', {}],
      [
        'POST',
        '/api/auth/change-pending-email',
        { newEmail: 'changed@example.test', currentPassword: workerAPassword }
      ],
      ['GET', '/api/company/dashboard', undefined],
      ['GET', '/api/admin/overview', undefined]
    ] as const) {
      const blocked = await requestJson(method, route, body, { Cookie: phoneHandoffCookieA });
      assert.equal(
        blocked.status,
        401,
        `Restricted handoff cookie must be denied on ${method} ${route} (got ${blocked.status})`
      );
    }

    // Cross-token confusion: restricted phone JWT as Bearer token or goh_session cookie must fail.
    const bearerAttempt = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Authorization: `Bearer ${phoneHandoffRawJwtA}`
    });
    assert.equal(bearerAttempt.status, 401);

    const swappedCookieAttempt = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: `goh_session=${phoneHandoffRawJwtA}`
    });
    assert.equal(swappedCookieAttempt.status, 401);

    const tamperedCookieAttempt = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: `${ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME}=${phoneHandoffRawJwtA}tamper`
    });
    assert.equal(tamperedCookieAttempt.status, 401);

    // Wrong email / emailVerifiedAt / expired JWT must all be rejected.
    const dbUserA = dbMod.queryOne<{ email_verified_at: string }>(
      db,
      `SELECT email_verified_at FROM users WHERE id = ?`,
      [workerAId]
    )!;
    const wrongEmailJwt = jwt.sign(
      {
        sub: workerAId,
        role: 'USER',
        typ: ppsMod.PENDING_PHONE_SESSION_TOKEN_TYPE,
        email: 'wrong@example.test',
        emailVerifiedAt: dbUserA.email_verified_at,
        jti: crypto.randomUUID()
      },
      derivedPhoneSecret,
      { algorithm: 'HS256', expiresIn: 300 }
    );
    assert.equal(
      (
        await requestJson('GET', '/api/auth/phone/status', undefined, {
          Cookie: `${ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME}=${wrongEmailJwt}`
        })
      ).status,
      401
    );

    const wrongVerifiedAtJwt = jwt.sign(
      {
        sub: workerAId,
        role: 'USER',
        typ: ppsMod.PENDING_PHONE_SESSION_TOKEN_TYPE,
        email: 'handoff.worker@example.test',
        emailVerifiedAt: '2020-01-01T00:00:00.000Z',
        jti: crypto.randomUUID()
      },
      derivedPhoneSecret,
      { algorithm: 'HS256', expiresIn: 300 }
    );
    assert.equal(
      (
        await requestJson('GET', '/api/auth/phone/status', undefined, {
          Cookie: `${ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME}=${wrongVerifiedAtJwt}`
        })
      ).status,
      401
    );

    const expiredJwt = jwt.sign(
      {
        sub: workerAId,
        role: 'USER',
        typ: ppsMod.PENDING_PHONE_SESSION_TOKEN_TYPE,
        email: 'handoff.worker@example.test',
        emailVerifiedAt: dbUserA.email_verified_at,
        jti: crypto.randomUUID(),
        exp: Math.floor(Date.now() / 1000) - 60
      },
      derivedPhoneSecret,
      { algorithm: 'HS256' }
    );
    assert.equal(
      (
        await requestJson('GET', '/api/auth/phone/status', undefined, {
          Cookie: `${ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME}=${expiredJwt}`
        })
      ).status,
      401
    );

    // -------------------------------------------------------------------------
    // 3. Restricted phone session PERMITS all 4 phone verification operations
    // -------------------------------------------------------------------------
    const statusOk = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: phoneHandoffCookieA
    });
    assert.equal(statusOk.status, 200);
    assert.equal(statusOk.json.phoneVerified, false);
    assert.equal(statusOk.json.onboardingStatus, 'PHONE_VERIFICATION_PENDING');
    assert.equal(statusOk.json.verificationOptional, false);

    // Send OTP via restricted session
    const sendOtpRes = await requestJson(
      'POST',
      '/api/auth/phone/send-otp',
      { phoneCountry: 'DE', phone: '15123456789' },
      { Cookie: phoneHandoffCookieA }
    );
    assert.equal(sendOtpRes.status, 200);
    assert.equal(sendOtpRes.json.smsSent, true);

    // Change pending phone requires current password
    const badChangeRes = await requestJson(
      'POST',
      '/api/auth/phone/change-pending-phone',
      { currentPassword: 'WrongPassword1!', phoneCountry: 'DE', phone: '15199998888' },
      { Cookie: phoneHandoffCookieA }
    );
    assert.equal(badChangeRes.status, 401);
    assert.equal(badChangeRes.json.code, 'INVALID_PASSWORD');

    // Backdate previous OTP so cooldown does not block the password-confirmed change test
    dbMod.runStmt(
      db,
      `UPDATE phone_verifications SET created_at = ? WHERE user_id = ?`,
      [new Date(Date.now() - 120_000).toISOString(), workerAId]
    );

    const goodChangeRes = await requestJson(
      'POST',
      '/api/auth/phone/change-pending-phone',
      { currentPassword: workerAPassword, phoneCountry: 'DE', phone: '15199998888' },
      { Cookie: phoneHandoffCookieA }
    );
    assert.equal(goodChangeRes.status, 200);
    assert.equal(goodChangeRes.json.smsSent, true);
    const latestOtp = sentSmsOtps[sentSmsOtps.length - 1];

    // Verify OTP via restricted session
    const verifyOtpRes = await requestJson(
      'POST',
      '/api/auth/phone/verify-otp',
      { code: latestOtp },
      { Cookie: phoneHandoffCookieA }
    );
    assert.equal(verifyOtpRes.status, 200);
    assert.equal(verifyOtpRes.json.verified, true);
    assert.equal(verifyOtpRes.json.onboardingStatus, 'VERIFIED_PENDING_ONBOARDING');
    assert.equal(verifyOtpRes.json.sessionTransition, 'LOGIN_REQUIRED');

    // Must clear restricted cookie and MUST NOT auto-issue a full goh_session cookie.
    assert.ok(
      isClearedCookie(
        getSetCookieHeader(verifyOtpRes.setCookies, ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME),
        ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
      ),
      'Completing OTP via restricted session must clear restricted phone cookie'
    );
    assert.equal(
      getCookiePair(verifyOtpRes.setCookies, 'goh_session'),
      null,
      'Completing OTP via restricted handoff must NOT mint a full 7-day goh_session'
    );

    // DB must be VERIFIED_PENDING_ONBOARDING (never auto-marked COMPLETED)
    const afterVerifyRow = dbMod.queryOne<{
      phone_verified: number;
      verified_phone_e164: string;
      onboarding_status: string;
    }>(
      db,
      `SELECT phone_verified, verified_phone_e164, onboarding_status FROM users WHERE id = ?`,
      [workerAId]
    );
    assert.equal(afterVerifyRow?.phone_verified, 1);
    assert.equal(afterVerifyRow?.verified_phone_e164, '+4915199998888');
    assert.equal(afterVerifyRow?.onboarding_status, 'VERIFIED_PENDING_ONBOARDING');

    // Replaying the captured restricted phone cookie after completion must fail with 401.
    for (const [method, route, body] of [
      ['GET', '/api/auth/phone/status', undefined],
      ['POST', '/api/auth/phone/send-otp', { phoneCountry: 'DE', phone: '15199998888' }],
      ['POST', '/api/auth/phone/verify-otp', { code: latestOtp }],
      [
        'POST',
        '/api/auth/phone/change-pending-phone',
        { currentPassword: workerAPassword, phoneCountry: 'DE', phone: '15188887777' }
      ]
    ] as const) {
      const replayRes = await requestJson(method, route, body, { Cookie: phoneHandoffCookieA });
      assert.equal(replayRes.status, 401, `Replayed handoff cookie must fail on ${method} ${route}`);
    }

    // Normal password login afterward succeeds with VERIFIED_PENDING_ONBOARDING and UNPAID registration fee.
    const normalLogin = await requestJson('POST', '/api/auth/login', {
      email: 'handoff.worker@example.test',
      password: workerAPassword
    });
    assert.equal(normalLogin.status, 200);
    const normalCookie = getCookiePair(normalLogin.setCookies, 'goh_session')!;
    assert.ok(normalCookie);
    const normalUser = normalLogin.json.user as Record<string, unknown>;
    assert.equal(normalUser.onboardingStatus, 'VERIFIED_PENDING_ONBOARDING');
    assert.equal(normalUser.registrationFeeStatus, 'UNPAID');
    assert.equal(normalUser.registrationFeeMode, 'NONE');

    const feeStatusRes = await requestJson('GET', '/api/auth/registration-fee/status', undefined, {
      Cookie: normalCookie
    });
    assert.equal(feeStatusRes.status, 200);
    assert.equal(feeStatusRes.json.status, 'UNPAID');

    const blockedOverview = await requestJson('GET', '/api/applicant/overview', undefined, {
      Cookie: normalCookie
    });
    assert.equal(blockedOverview.status, 403);
    assert.equal(blockedOverview.json.code, 'REGISTRATION_FEE_REQUIRED');

    // -------------------------------------------------------------------------
    // 4. Logout revocation & login cookie cleanup (Worker B)
    // -------------------------------------------------------------------------
    const regB = await requestJson('POST', '/api/auth/register/applicant', {
      fullName: 'Revoke Worker',
      email: 'revoke.worker@example.test',
      country: 'Canada',
      phoneCountry: 'CA',
      phone: '4165550142',
      password: workerAPassword,
      confirmPassword: workerAPassword,
      accountType: 'USER'
    });
    assert.equal(regB.status, 201);
    const tokenB = extractRawTokenFromText(sentEmails[sentEmails.length - 1].text);
    const verifyB = await requestJson('POST', '/api/auth/verify-email', { token: tokenB });
    assert.equal(verifyB.status, 200);
    const handoffCookieB = getCookiePair(
      verifyB.setCookies,
      ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
    )!;
    assert.ok(handoffCookieB);

    // Works before logout
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: handoffCookieB }))
        .status,
      200
    );

    // Logout clears and immediately revokes the restricted phone session jti
    const logoutB = await requestJson('POST', '/api/auth/logout', {}, { Cookie: handoffCookieB });
    assert.equal(logoutB.status, 200);
    assert.ok(
      isClearedCookie(
        getSetCookieHeader(logoutB.setCookies, ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME),
        ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
      )
    );
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: handoffCookieB }))
        .status,
      401,
      'Replaying restricted phone cookie after logout must be rejected'
    );

    // Password login while holding a restricted phone cookie clears it (no duplicate sessions)
    const regC = await requestJson('POST', '/api/auth/register/applicant', {
      fullName: 'Cleanup Worker',
      email: 'cleanup.worker@example.test',
      country: 'Canada',
      phoneCountry: 'CA',
      phone: '4165550198',
      password: workerAPassword,
      confirmPassword: workerAPassword,
      accountType: 'USER'
    });
    assert.equal(regC.status, 201);
    const tokenC = extractRawTokenFromText(sentEmails[sentEmails.length - 1].text);
    const verifyC = await requestJson('POST', '/api/auth/verify-email', { token: tokenC });
    const handoffCookieC = getCookiePair(
      verifyC.setCookies,
      ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
    )!;
    const loginC = await requestJson(
      'POST',
      '/api/auth/login',
      { email: 'cleanup.worker@example.test', password: workerAPassword },
      { Cookie: handoffCookieC }
    );
    assert.equal(loginC.status, 200);
    assert.ok(getCookiePair(loginC.setCookies, 'goh_session'));
    assert.ok(
      isClearedCookie(
        getSetCookieHeader(loginC.setCookies, ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME),
        ppsMod.PENDING_PHONE_SESSION_COOKIE_NAME
      )
    );
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: handoffCookieC }))
        .status,
      401,
      'Previous restricted phone cookie must be revoked when user signs in normally'
    );

    // -------------------------------------------------------------------------
    // 5. Legacy Worker, Company, Admin, and Super Admin remain unaffected
    // -------------------------------------------------------------------------
    const hash = await bcrypt.hash(workerAPassword, 10);
    dbMod.runStmt(
      db,
      `INSERT INTO users (
         id, email, password_hash, full_name, role, country,
         email_verified, phone_verified, is_legacy_account, onboarding_status,
         is_suspended, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'USER', 'Jordan', 1, 0, 1, 'LEGACY_PHONE_PENDING', 0, ?, ?)`,
      ['usr_legacy_handoff', 'legacy.handoff@example.test', hash, 'Legacy Handoff', nowIso, nowIso]
    );
    const legacyLogin = await requestJson('POST', '/api/auth/login', {
      email: 'legacy.handoff@example.test',
      password: workerAPassword
    });
    assert.equal(legacyLogin.status, 200);
    const legacyCookie = getCookiePair(legacyLogin.setCookies, 'goh_session')!;
    assert.equal(
      (await requestJson('GET', '/api/applicant/overview', undefined, { Cookie: legacyCookie })).status,
      200
    );
    const legacyPhoneStatus = await requestJson('GET', '/api/auth/phone/status', undefined, {
      Cookie: legacyCookie
    });
    assert.equal(legacyPhoneStatus.status, 200);
    assert.equal(legacyPhoneStatus.json.verificationOptional, true);

    const compReg = await requestJson('POST', '/api/auth/register/company', {
      companyName: 'Handoff Corp',
      officialEmail: 'hr@handoffcorp.test',
      website: 'https://handoffcorp.test',
      country: 'Germany',
      city: 'Berlin',
      industry: 'Technology',
      description: 'Testing company unaffected by phone handoff.',
      password: workerAPassword
    });
    assert.equal(compReg.status, 201);
    const compCookie = getCookiePair(compReg.setCookies, 'goh_session')!;
    assert.equal(
      (await requestJson('GET', '/api/company/dashboard', undefined, { Cookie: compCookie })).status,
      200
    );
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: compCookie })).status,
      403
    );

    dbMod.runStmt(
      db,
      `INSERT INTO users (
         id, email, password_hash, full_name, role, country,
         email_verified, phone_verified, is_legacy_account, onboarding_status,
         is_suspended, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'ADMIN', 'United States', 1, 0, 1, 'NOT_APPLICABLE', 0, ?, ?)`,
      ['usr_admin_handoff', 'admin.handoff@example.test', hash, 'Admin Handoff', nowIso, nowIso]
    );
    dbMod.runStmt(
      db,
      `INSERT INTO users (
         id, email, password_hash, full_name, role, country,
         email_verified, phone_verified, is_legacy_account, onboarding_status,
         is_suspended, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'SUPER_ADMIN', 'United States', 1, 0, 1, 'NOT_APPLICABLE', 0, ?, ?)`,
      ['usr_sadmin_handoff', 'sadmin.handoff@example.test', hash, 'Super Admin Handoff', nowIso, nowIso]
    );

    const adminLogin = await requestJson('POST', '/api/auth/login', {
      email: 'admin.handoff@example.test',
      password: workerAPassword
    });
    const adminCookie = getCookiePair(adminLogin.setCookies, 'goh_session')!;
    assert.equal(
      (await requestJson('GET', '/api/admin/overview', undefined, { Cookie: adminCookie })).status,
      200
    );
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: adminCookie })).status,
      403
    );

    const sadminLogin = await requestJson('POST', '/api/auth/login', {
      email: 'sadmin.handoff@example.test',
      password: workerAPassword
    });
    const sadminCookie = getCookiePair(sadminLogin.setCookies, 'goh_session')!;
    assert.equal(
      (await requestJson('GET', '/api/admin/overview', undefined, { Cookie: sadminCookie })).status,
      200
    );
    assert.equal(
      (await requestJson('GET', '/api/auth/phone/status', undefined, { Cookie: sadminCookie })).status,
      403
    );

    console.log(
      'ALL DIRECT EMAIL-TO-PHONE HANDOFF TESTS PASSED: direct redirect, restricted permissions, expiry/tampering/replay prevention, logout/login revocation, OTP completion, and legacy/Company/Admin/Super Admin verified.'
    );
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runDirectPhoneHandoffTests().catch((err) => {
  console.error('Direct phone handoff test failed:', err);
  process.exit(1);
});
