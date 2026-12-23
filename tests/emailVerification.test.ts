import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import type { EmailProviderAdapter, NormalizedEmailMessage } from '../src/server/emailService.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-email-verif-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

// Redirect DB_FILE inside src/server/db.ts to an isolated temporary directory BEFORE importing db.ts.
process.chdir(tmpDir);

function extractRawTokenFromHtmlOrText(text: string): string {
  const match = text.match(/\/verify-email\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'Verification email must contain a /verify-email?token=... link');
  return decodeURIComponent(match[1]);
}

function getCookiePair(setCookies: string[] | undefined, name: string): string | null {
  if (!setCookies) return null;
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0];
    }
  }
  return null;
}

function getSetCookieHeader(setCookies: string[] | undefined, name: string): string | null {
  if (!setCookies) return null;
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header;
    }
  }
  return null;
}

async function runEmailVerificationTests() {
  let server: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const evMod = await import('../src/server/emailVerification.ts');

    const db = await dbMod.getDb();
    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'Test suite must run against an isolated temp SQLite database'
    );

    const sentMessages: NormalizedEmailMessage[] = [];
    let shouldFailDelivery = false;
    let deliveryDelayMs = 0;

    const mockProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(message) {
        if (deliveryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, deliveryDelayMs));
        }
        if (shouldFailDelivery) {
          return {
            ok: false,
            deliveryStatus: 'FAILED',
            provider: 'resend',
            errorCode: 'PROVIDER_HTTP_ERROR',
            error: 'Simulated provider outage [REDACTED]',
            statusCode: 503,
            retryable: true
          };
        }
        sentMessages.push(message);
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'resend',
          messageId: `mock_msg_${sentMessages.length}`
        };
      }
    };

    const jwtSecret = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    // Helper test-only route to mint a restricted session cookie via the real server helper.
    app.post('/__test/mint-pending-cookie', (req, res) => {
      evMod.setPendingVerificationCookie(res, jwtSecret, String(req.body.userId), String(req.body.email));
      res.json({ ok: true });
    });
    app.use(
      '/api',
      apiMod.createApiRouter({
        emailOptions: { env: { APP_URL: 'https://app.example.test' } },
        emailProvider: mockProvider
      })
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const postJson = async (
      route: string,
      body: unknown,
      extraHeaders: Record<string, string> = {}
    ) => {
      const response = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify(body)
      });
      const json = (await response.json()) as Record<string, unknown>;
      const setCookies = response.headers.getSetCookie?.() ?? [];
      return { status: response.status, json, setCookies, headers: response.headers };
    };

    const getJson = async (route: string, extraHeaders: Record<string, string> = {}) => {
      const response = await fetch(`${baseUrl}${route}`, {
        method: 'GET',
        headers: extraHeaders
      });
      const json = (await response.json()) as Record<string, unknown>;
      return { status: response.status, json };
    };

    const insertPendingWorker = async (params: {
      id: string;
      email: string;
      password?: string;
      phoneE164?: string | null;
      fullName?: string;
    }) => {
      const now = new Date().toISOString();
      const hash = await bcrypt.hash(params.password ?? 'StrongPass123!', 10);
      dbMod.runStmt(
        db,
        `INSERT INTO users (
           id, email, password_hash, full_name, role, country,
           email_verified, email_verified_at, phone_e164, verified_phone_e164,
           phone_verified, phone_verified_at, is_legacy_account, onboarding_status,
           is_suspended, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'USER', 'Germany', 0, NULL, ?, NULL, 0, NULL, 0, 'EMAIL_VERIFICATION_PENDING', 0, ?, ?)`,
        [
          params.id,
          params.email,
          hash,
          params.fullName ?? 'Pending Worker',
          params.phoneE164 ?? '+4915112345678',
          now,
          now
        ]
      );
      dbMod.persistDb();
    };

    const mintPendingCookie = async (userId: string, email: string) => {
      const res = await postJson('/__test/mint-pending-cookie', { userId, email });
      const rawSetCookie = getSetCookieHeader(res.setCookies, evMod.PENDING_SESSION_COOKIE_NAME);
      const cookiePair = getCookiePair(res.setCookies, evMod.PENDING_SESSION_COOKIE_NAME);
      assert.ok(rawSetCookie && cookiePair, 'Pending verification cookie must be issued');
      return { rawSetCookie, cookiePair, rawJwt: cookiePair.split('=')[1] };
    };

    // Helper: insert a verification row directly with controlled timestamps
    const insertTokenRow = (params: {
      id: string;
      userId: string;
      sentEmail: string;
      rawToken: string;
      createdAt?: string;
      expiresAt: string;
      usedAt?: string | null;
      invalidatedAt?: string | null;
      deliveryStatus?: 'PENDING' | 'SENT' | 'FAILED';
    }) => {
      dbMod.runStmt(
        db,
        `INSERT INTO email_verifications (
           id, user_id, token, sent_email, delivery_status, last_error,
           invalidated_at, created_at, expires_at, used_at
         ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        [
          params.id,
          params.userId,
          evMod.hashVerificationToken(params.rawToken),
          params.sentEmail,
          params.deliveryStatus ?? 'SENT',
          params.invalidatedAt ?? null,
          params.createdAt ?? new Date().toISOString(),
          params.expiresAt,
          params.usedAt ?? null
        ]
      );
      dbMod.persistDb();
    };

    // -------------------------------------------------------------------------
    // Setup Pending Worker 1
    // -------------------------------------------------------------------------
    await insertPendingWorker({
      id: 'usr_pending_1',
      email: 'pending1@example.test',
      phoneE164: '+4915100000001'
    });
    const pending1Cookie = await mintPendingCookie('usr_pending_1', 'pending1@example.test');

    // Cookie security attributes check (HttpOnly, SameSite, Path=/api/auth, Max-Age=1800)
    assert.ok(/HttpOnly/i.test(pending1Cookie.rawSetCookie), 'Cookie must be HttpOnly');
    assert.ok(/SameSite=Lax/i.test(pending1Cookie.rawSetCookie), 'Cookie must set SameSite=Lax');
    assert.ok(/Path=\/api\/auth/i.test(pending1Cookie.rawSetCookie), 'Cookie must be scoped to /api/auth');
    assert.ok(/Max-Age=1800/i.test(pending1Cookie.rawSetCookie), 'Cookie must expire in 30 minutes');

    // -------------------------------------------------------------------------
    // Test 17 & 18: Restricted session isolation
    // -------------------------------------------------------------------------
    const authMeWithRestrictedCookie = await getJson('/api/auth/me', {
      Cookie: pending1Cookie.cookiePair
    });
    assert.equal(authMeWithRestrictedCookie.status, 200);
    assert.equal(authMeWithRestrictedCookie.json.user, null);

    const authMeWithRestrictedBearer = await getJson('/api/auth/me', {
      Authorization: `Bearer ${pending1Cookie.rawJwt}`
    });
    assert.equal(authMeWithRestrictedBearer.json.user, null);

    const authMeWithRenamedCookie = await getJson('/api/auth/me', {
      Cookie: `goh_session=${pending1Cookie.rawJwt}`
    });
    assert.equal(authMeWithRenamedCookie.json.user, null);

    // Crafted JWT signed with normal JWT_SECRET but wrong typ must also be rejected
    const forgedTypedJwt = jwt.sign(
      { sub: 'usr_pending_1', role: 'USER', typ: evMod.PENDING_SESSION_TOKEN_TYPE },
      jwtSecret,
      { expiresIn: '30m' }
    );
    const authMeForged = await getJson('/api/auth/me', {
      Authorization: `Bearer ${forgedTypedJwt}`
    });
    assert.equal(authMeForged.json.user, null);

    for (const [method, route, body] of [
      ['GET', '/api/applicant/applications', undefined],
      ['GET', '/api/applicant/profile', undefined],
      ['PUT', '/api/applicant/profile', { headline: 'Unauthorized' }],
      ['POST', '/api/opportunities/opp_1/apply', { coverLetter: 'test' }],
      ['POST', '/api/paid-projects/proj_1/proposals', { coverLetter: 'test', bidAmount: 100, deliveryDays: 5 }]
    ] as const) {
      const resp =
        method === 'GET'
          ? await getJson(route, { Cookie: pending1Cookie.cookiePair, Authorization: `Bearer ${pending1Cookie.rawJwt}` })
          : await fetch(`${baseUrl}${route}`, {
              method,
              headers: {
                'Content-Type': 'application/json',
                Cookie: pending1Cookie.cookiePair,
                Authorization: `Bearer ${pending1Cookie.rawJwt}`
              },
              body: JSON.stringify(body)
            });
      assert.equal(resp.status, 401, `Restricted session must not access ${method} ${route}`);
    }

    // Normal legacy login must NOT authorize resend-verification or change-pending-email
    const legacyLogin = await postJson('/api/auth/login', {
      email: 'applicant@globalhub.org',
      password: 'DemoPass123!'
    });
    assert.equal(legacyLogin.status, 200);
    const legacySessionCookie = getCookiePair(legacyLogin.setCookies, 'goh_session');
    assert.ok(legacySessionCookie);

    const legacyApps = await getJson('/api/applicant/applications', {
      Cookie: legacySessionCookie
    });
    assert.equal(legacyApps.status, 200); // Test 20: legacy worker behavior unchanged

    // Test 20 & 21: Legacy, company, and admin accounts cannot use restricted verification endpoints
    for (const creds of [
      { id: 'usr_applicant_1', email: 'applicant@globalhub.org', label: 'legacy worker' },
      { id: 'usr_company_1', email: 'talent@siemens-energy-demo.org', label: 'company' },
      { id: 'usr_admin_1', email: 'admin@globalhub.org', label: 'admin' }
    ]) {
      const c = await mintPendingCookie(creds.id, creds.email);
      const r1 = await postJson('/api/auth/resend-verification', {}, { Cookie: c.cookiePair });
      assert.equal(r1.status, 401, `${creds.label} must not use resend-verification`);
      const r2 = await postJson(
        '/api/auth/change-pending-email',
        { currentPassword: 'DemoPass123!', newEmail: 'hijack@example.test' },
        { Cookie: c.cookiePair }
      );
      assert.equal(r2.status, 401, `${creds.label} must not use change-pending-email`);
    }

    // -------------------------------------------------------------------------
    // Test 5, 6, 7, 8: Resend issues hashed token, invalidates previous, enforces 60s cooldown
    // -------------------------------------------------------------------------
    const resend1 = await postJson('/api/auth/resend-verification', {}, { Cookie: pending1Cookie.cookiePair });
    assert.equal(resend1.status, 200);
    assert.equal(resend1.json.emailSent, true);
    assert.equal(resend1.json.deliveryStatus, 'SENT');
    assert.equal(JSON.stringify(resend1.json).includes('token'), false);

    const token1Raw = extractRawTokenFromHtmlOrText(sentMessages[0].text);
    const token1Hash = evMod.hashVerificationToken(token1Raw);

    const storedRows1 = dbMod.queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM email_verifications WHERE user_id = ?`,
      ['usr_pending_1']
    );
    assert.equal(storedRows1.length, 1);
    assert.equal(storedRows1[0].token, token1Hash); // Test 6: hash stored
    assert.notEqual(storedRows1[0].token, token1Raw); // Test 5: raw token never stored
    assert.equal(storedRows1[0].delivery_status, 'SENT');
    assert.equal(storedRows1[0].sent_email, 'pending1@example.test');
    const ttlDiffMs =
      Date.parse(String(storedRows1[0].expires_at)) -
      Date.parse(String(storedRows1[0].created_at));
    assert.equal(ttlDiffMs, 30 * 60 * 1000, 'Token expiry must be exactly 30 minutes');

    // Test 8: Immediate second resend is blocked by 60-second cooldown
    const resendCooldown = await postJson('/api/auth/resend-verification', {}, { Cookie: pending1Cookie.cookiePair });
    assert.equal(resendCooldown.status, 429);
    assert.equal(resendCooldown.json.code, 'COOLDOWN_ACTIVE');
    assert.ok(Number(resendCooldown.json.retryAfterSeconds) >= 1);

    // Backdate row 1 by 2 minutes to allow resend #2
    const twoMinAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    dbMod.runStmt(db, `UPDATE email_verifications SET created_at = ? WHERE user_id = ?`, [
      twoMinAgo,
      'usr_pending_1'
    ]);
    dbMod.persistDb();

    const resend2 = await postJson('/api/auth/resend-verification', {}, { Cookie: pending1Cookie.cookiePair });
    assert.equal(resend2.status, 200);
    const token2Raw = extractRawTokenFromHtmlOrText(sentMessages[1].text);
    assert.notEqual(token2Raw, token1Raw);

    // Test 7 & Test 4: Token 1 is now invalidated and rejected
    const row1After = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT invalidated_at FROM email_verifications WHERE token = ?`,
      [token1Hash]
    );
    assert.ok(row1After?.invalidated_at, 'Previous active token must be invalidated on resend');

    const verifyInvalidated = await postJson('/api/auth/verify-email', { token: token1Raw });
    assert.equal(verifyInvalidated.status, 400);
    assert.equal(verifyInvalidated.json.code, 'TOKEN_INVALIDATED');

    // -------------------------------------------------------------------------
    // Test 9: Rolling 5/hour resend limit
    // -------------------------------------------------------------------------
    const baseTenMinAgo = Date.now() - 40 * 60 * 1000;
    for (let i = 0; i < 3; i++) {
      insertTokenRow({
        id: `ev_quota_${i}`,
        userId: 'usr_pending_1',
        sentEmail: 'pending1@example.test',
        rawToken: crypto.randomBytes(32).toString('base64url'),
        createdAt: new Date(baseTenMinAgo + i * 2 * 60 * 1000).toISOString(),
        expiresAt: new Date(baseTenMinAgo + (i * 2 + 30) * 60 * 1000).toISOString(),
        invalidatedAt: new Date().toISOString()
      });
    }
    // Backdate resend2 row to avoid cooldown triggering before hourly cap
    dbMod.runStmt(db, `UPDATE email_verifications SET created_at = ? WHERE token = ?`, [
      new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      evMod.hashVerificationToken(token2Raw)
    ]);
    dbMod.persistDb();

    const resendQuotaBlocked = await postJson(
      '/api/auth/resend-verification',
      {},
      { Cookie: pending1Cookie.cookiePair }
    );
    assert.equal(resendQuotaBlocked.status, 429);
    assert.equal(resendQuotaBlocked.json.code, 'HOURLY_LIMIT_REACHED');

    // -------------------------------------------------------------------------
    // Test 15: Resend delivery failure is handled honestly & leaves no active undelivered token
    // -------------------------------------------------------------------------
    await insertPendingWorker({
      id: 'usr_fail_test',
      email: 'failtest@example.test'
    });
    const failCookie = await mintPendingCookie('usr_fail_test', 'failtest@example.test');
    shouldFailDelivery = true;
    const resendFail = await postJson('/api/auth/resend-verification', {}, { Cookie: failCookie.cookiePair });
    shouldFailDelivery = false;
    assert.equal(resendFail.status, 503);
    assert.equal(resendFail.json.emailSent, false);
    assert.equal(resendFail.json.deliveryStatus, 'FAILED');
    assert.equal(resendFail.json.retryable, true);
    const failedRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT delivery_status, last_error, invalidated_at FROM email_verifications WHERE user_id = ?`,
      ['usr_fail_test']
    );
    assert.equal(failedRow?.delivery_status, 'FAILED');
    assert.ok(String(failedRow?.last_error || '').length > 0);
    assert.ok(failedRow?.invalidated_at, 'Undelivered failed token should not remain active');

    // -------------------------------------------------------------------------
    // Test 10, 11, 12, 13, 14, 16: Change pending email flow
    // -------------------------------------------------------------------------
    await insertPendingWorker({
      id: 'usr_change_1',
      email: 'oldpending@example.test',
      phoneE164: '+4915199998888'
    });
    let changeCookie = await mintPendingCookie('usr_change_1', 'oldpending@example.test');
    const oldChangeToken = crypto.randomBytes(32).toString('base64url');
    insertTokenRow({
      id: 'ev_change_old',
      userId: 'usr_change_1',
      sentEmail: 'oldpending@example.test',
      rawToken: oldChangeToken,
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      expiresAt: new Date(Date.now() + 20 * 60 * 1000).toISOString()
    });

    // Test 10: missing currentPassword rejected
    const missingPw = await postJson(
      '/api/auth/change-pending-email',
      { newEmail: 'newpending@example.test' },
      { Cookie: changeCookie.cookiePair }
    );
    assert.equal(missingPw.status, 400);

    // Test 11: incorrect password rejected
    const wrongPw = await postJson(
      '/api/auth/change-pending-email',
      { currentPassword: 'WrongPassword1!', newEmail: 'newpending@example.test' },
      { Cookie: changeCookie.cookiePair }
    );
    assert.equal(wrongPw.status, 401);
    assert.equal(wrongPw.json.code, 'INVALID_PASSWORD');

    // Test 12: duplicate email rejected case-insensitively
    const dupEmail = await postJson(
      '/api/auth/change-pending-email',
      { currentPassword: 'StrongPass123!', newEmail: '  APPLICANT@GLOBALHUB.ORG  ' },
      { Cookie: changeCookie.cookiePair }
    );
    assert.equal(dupEmail.status, 409);
    assert.equal(dupEmail.json.code, 'EMAIL_TAKEN');

    // Test 13 & 14: successful change invalidates old token, rotates cookie, sends new token
    const messagesBeforeChange = sentMessages.length;
    const changeOk = await postJson(
      '/api/auth/change-pending-email',
      { currentPassword: 'StrongPass123!', newEmail: '  NewPending@Example.Test ' },
      { Cookie: changeCookie.cookiePair }
    );
    assert.equal(changeOk.status, 200);
    assert.equal(changeOk.json.emailUpdated, true);
    assert.equal(changeOk.json.emailSent, true);
    assert.equal(changeOk.json.cooldownSeconds, 60);
    assert.equal(changeOk.json.email, 'newpending@example.test');
    const rotatedCookiePair = getCookiePair(changeOk.setCookies, evMod.PENDING_SESSION_COOKIE_NAME);
    assert.ok(rotatedCookiePair, 'Restricted cookie must rotate with updated email');
    changeCookie = { ...changeCookie, cookiePair: rotatedCookiePair };

    const oldChangeVerify = await postJson('/api/auth/verify-email', { token: oldChangeToken });
    assert.equal(oldChangeVerify.status, 400);
    assert.equal(oldChangeVerify.json.code, 'TOKEN_INVALIDATED');

    assert.equal(sentMessages.length, messagesBeforeChange + 1);
    assert.deepEqual(sentMessages[sentMessages.length - 1].to, ['newpending@example.test']);
    const newChangeToken = extractRawTokenFromHtmlOrText(sentMessages[sentMessages.length - 1].text);

    // Check DB invariants: email_verified = 0, email_verified_at = NULL, phone untouched
    const updatedUser = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT email, email_verified, email_verified_at, phone_e164, phone_verified, verified_phone_e164 FROM users WHERE id = ?`,
      ['usr_change_1']
    );
    assert.equal(updatedUser?.email, 'newpending@example.test');
    assert.equal(updatedUser?.email_verified, 0);
    assert.equal(updatedUser?.email_verified_at, null);
    assert.equal(updatedUser?.phone_e164, '+4915199998888');
    assert.equal(updatedUser?.phone_verified, 0);
    assert.equal(updatedUser?.verified_phone_e164, null);

    // Test 16: Change-email delivery failure reports emailUpdated=true, emailSent=false
    shouldFailDelivery = true;
    const changeFailSend = await postJson(
      '/api/auth/change-pending-email',
      { currentPassword: 'StrongPass123!', newEmail: 'newpending2@example.test' },
      { Cookie: changeCookie.cookiePair }
    );
    shouldFailDelivery = false;
    assert.equal(changeFailSend.status, 503);
    assert.equal(changeFailSend.json.emailUpdated, true);
    assert.equal(changeFailSend.json.emailSent, false);
    assert.equal(changeFailSend.json.deliveryStatus, 'FAILED');
    assert.equal(changeFailSend.json.email, 'newpending2@example.test');
    // Old token from newpending@example.test must also be invalidated
    const prevNewVerify = await postJson('/api/auth/verify-email', { token: newChangeToken });
    assert.equal(prevNewVerify.status, 400);

    // Hourly cap on change-pending-email (10 total email_verifications rows/hour)
    const changeCapCookie = await mintPendingCookie('usr_change_1', 'newpending2@example.test');
    const existingChangeRows = dbMod.queryAll<{ id: string }>(
      db,
      `SELECT id FROM email_verifications WHERE user_id = ? AND created_at >= ?`,
      ['usr_change_1', new Date(Date.now() - 60 * 60 * 1000).toISOString()]
    );
    const neededToHitCap = Math.max(0, 10 - existingChangeRows.length);
    for (let i = 0; i < neededToHitCap; i++) {
      insertTokenRow({
        id: `ev_change_cap_${i}`,
        userId: 'usr_change_1',
        sentEmail: 'newpending2@example.test',
        rawToken: crypto.randomBytes(32).toString('base64url'),
        createdAt: new Date(Date.now() - (i + 2) * 60 * 1000).toISOString(),
        expiresAt: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
        invalidatedAt: new Date().toISOString()
      });
    }
    const changeCapBlocked = await postJson(
      '/api/auth/change-pending-email',
      { currentPassword: 'StrongPass123!', newEmail: 'shouldblock@example.test' },
      { Cookie: changeCapCookie.cookiePair }
    );
    assert.equal(changeCapBlocked.status, 429);
    assert.equal(changeCapBlocked.json.code, 'HOURLY_LIMIT_REACHED');
    assert.equal(changeCapBlocked.json.emailUpdated, false);
    assert.equal(changeCapBlocked.json.emailSent, false);
    assert.ok(Number(changeCapBlocked.json.retryAfterSeconds) >= 1);
    assert.ok(Number(changeCapBlocked.headers.get('Retry-After')) >= 1);
    const userAfterCap = dbMod.queryOne<{ email: string }>(
      db,
      `SELECT email FROM users WHERE id = ?`,
      ['usr_change_1']
    );
    assert.equal(userAfterCap?.email, 'newpending2@example.test');

    // -------------------------------------------------------------------------
    // Test 2, 3, 1, 19: Expired token, valid token, already-used token, restricted cookie cleared
    // -------------------------------------------------------------------------
    await insertPendingWorker({
      id: 'usr_verify_ok',
      email: 'verifyok@example.test',
      phoneE164: '+4915177776666'
    });
    const verifyOkCookie = await mintPendingCookie('usr_verify_ok', 'verifyok@example.test');
    const expiredRaw = crypto.randomBytes(32).toString('base64url');
    insertTokenRow({
      id: 'ev_expired',
      userId: 'usr_verify_ok',
      sentEmail: 'verifyok@example.test',
      rawToken: expiredRaw,
      createdAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
      expiresAt: new Date(Date.now() - 10 * 60 * 1000).toISOString()
    });
    const verifyExpired = await postJson('/api/auth/verify-email', { token: expiredRaw });
    assert.equal(verifyExpired.status, 400);
    assert.equal(verifyExpired.json.code, 'TOKEN_EXPIRED');

    // Mismatched sent_email rejected
    const mismatchRaw = crypto.randomBytes(32).toString('base64url');
    insertTokenRow({
      id: 'ev_mismatch',
      userId: 'usr_verify_ok',
      sentEmail: 'different@example.test',
      rawToken: mismatchRaw,
      expiresAt: new Date(Date.now() + 25 * 60 * 1000).toISOString()
    });
    const verifyMismatch = await postJson('/api/auth/verify-email', { token: mismatchRaw });
    assert.equal(verifyMismatch.status, 400);
    assert.equal(verifyMismatch.json.code, 'EMAIL_MISMATCH');

    // Test 22: Concurrent verification attempts cannot consume the same token twice
    const validRaw = crypto.randomBytes(32).toString('base64url');
    insertTokenRow({
      id: 'ev_valid_concurrent',
      userId: 'usr_verify_ok',
      sentEmail: 'verifyok@example.test',
      rawToken: validRaw,
      expiresAt: new Date(Date.now() + 25 * 60 * 1000).toISOString()
    });
    const [concA, concB] = await Promise.all([
      postJson('/api/auth/verify-email', { token: validRaw }, { Cookie: verifyOkCookie.cookiePair }),
      postJson('/api/auth/verify-email', { token: validRaw }, { Cookie: verifyOkCookie.cookiePair })
    ]);
    const okCount = [concA, concB].filter((r) => r.status === 200).length;
    const failCount = [concA, concB].filter((r) => r.status === 400).length;
    assert.equal(okCount, 1, 'Exactly one concurrent verification attempt may succeed');
    assert.equal(failCount, 1, 'Second concurrent verification attempt must be rejected');

    // Test 19: Successful verification clears restricted session cookie & DB invalidates it
    const successResp = concA.status === 200 ? concA : concB;
    assert.equal(successResp.json.verified, true);
    assert.equal(successResp.json.onboardingStatus, 'PHONE_VERIFICATION_PENDING');
    const clearedHeader = getSetCookieHeader(
      successResp.setCookies,
      evMod.PENDING_SESSION_COOKIE_NAME
    );
    assert.ok(
      clearedHeader && (/Max-Age=0/i.test(clearedHeader) || /Expires=Thu, 01 Jan 1970/i.test(clearedHeader)),
      'Successful verification must clear pending verification cookie'
    );

    const reuseCookieAfterVerify = await postJson(
      '/api/auth/resend-verification',
      {},
      { Cookie: verifyOkCookie.cookiePair }
    );
    assert.equal(reuseCookieAfterVerify.status, 401);

    // Test 3: Already-used token rejected on subsequent call
    const replayVerify = await postJson('/api/auth/verify-email', { token: validRaw });
    assert.equal(replayVerify.status, 400);
    assert.equal(replayVerify.json.code, 'TOKEN_ALREADY_USED');

    // Verify phone stayed unverified and untouched
    const verifiedUser = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT email_verified, email_verified_at, onboarding_status, phone_e164, phone_verified, verified_phone_e164 FROM users WHERE id = ?`,
      ['usr_verify_ok']
    );
    assert.equal(verifiedUser?.email_verified, 1);
    assert.ok(verifiedUser?.email_verified_at);
    assert.equal(verifiedUser?.onboarding_status, 'PHONE_VERIFICATION_PENDING');
    assert.equal(verifiedUser?.phone_e164, '+4915177776666');
    assert.equal(verifiedUser?.phone_verified, 0);
    assert.equal(verifiedUser?.verified_phone_e164, null);

    // -------------------------------------------------------------------------
    // Test 23: Concurrent resend attempts cannot leave multiple active tokens
    // -------------------------------------------------------------------------
    await insertPendingWorker({
      id: 'usr_conc_resend',
      email: 'concresend@example.test'
    });
    const concResendCookie = await mintPendingCookie('usr_conc_resend', 'concresend@example.test');
    deliveryDelayMs = 40;
    const [rConcA, rConcB] = await Promise.all([
      postJson('/api/auth/resend-verification', {}, { Cookie: concResendCookie.cookiePair }),
      postJson('/api/auth/resend-verification', {}, { Cookie: concResendCookie.cookiePair })
    ]);
    deliveryDelayMs = 0;

    const rOkCount = [rConcA, rConcB].filter((r) => r.status === 200).length;
    const rCooldownCount = [rConcA, rConcB].filter((r) => r.status === 429).length;
    assert.equal(rOkCount, 1, 'Only one concurrent resend should succeed');
    assert.equal(rCooldownCount, 1, 'Second concurrent resend must hit cooldown');

    const activeConcTokens = dbMod.queryAll<Record<string, unknown>>(
      db,
      `SELECT id FROM email_verifications WHERE user_id = ? AND used_at IS NULL AND invalidated_at IS NULL`,
      ['usr_conc_resend']
    );
    assert.equal(activeConcTokens.length, 1, 'At most one active verification token may exist');

    console.log('ALL EMAIL VERIFICATION TESTS PASSED: 25 scenarios verified on isolated DB.');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runEmailVerificationTests().catch((err) => {
  console.error('Email verification test suite failed:', err);
  process.exit(1);
});
