import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import type { EmailProviderAdapter, NormalizedEmailMessage } from '../src/server/emailService.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-reg-access-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');

// Redirect DB_FILE inside src/server/db.ts to an isolated temp directory BEFORE importing db.ts.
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

async function runRegistrationAccessTests() {
  let server: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const evMod = await import('../src/server/emailVerification.ts');

    const db = await dbMod.getDb();
    const jwtSecret = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

    const sentMessages: NormalizedEmailMessage[] = [];
    let shouldFailDelivery = false;

    const mockProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(message) {
        if (shouldFailDelivery) {
          return {
            ok: false,
            deliveryStatus: 'FAILED',
            provider: 'resend',
            errorCode: 'PROVIDER_HTTP_ERROR',
            error: 'Simulated delivery outage',
            statusCode: 503,
            retryable: true
          };
        }
        sentMessages.push(message);
        return {
          ok: true,
          deliveryStatus: 'SENT',
          provider: 'resend',
          messageId: `reg_mock_${sentMessages.length}`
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
        emailProvider: mockProvider
      })
    );

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const postJson = async (
      route: string,
      body: unknown,
      headers: Record<string, string> = {}
    ) => {
      const res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
      const json = (await res.json()) as Record<string, unknown>;
      const setCookies = res.headers.getSetCookie?.() ?? [];
      return { status: res.status, json, setCookies };
    };

    const getJson = async (route: string, headers: Record<string, string> = {}) => {
      const res = await fetch(`${baseUrl}${route}`, { method: 'GET', headers });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    // Find an internal open opportunity & seed a published paid project for apply/proposal tests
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
        'proj_step4_test',
        'proj-step4-test',
        seededCompany.id,
        'API Audit Task',
        'Short API audit task',
        'Review API validation and test coverage for a web service.',
        'Engineering',
        futureIso,
        nowIso,
        nowIso
      ]
    );
    dbMod.persistDb();

    // -------------------------------------------------------------------------
    // Tests 1–8: New worker registration (pending, NULL profile, hashed token, restricted cookie only)
    // -------------------------------------------------------------------------
    const regResp = await postJson('/api/auth/register/applicant', {
      fullName: '  Nadia Hassan  ',
      email: 'Nadia.Hassan@Example.Test',
      password: 'Password123',
      country: 'Canada',
      accountType: 'USER'
    });

    assert.equal(regResp.status, 201);
    assert.equal(regResp.json.verificationRequired, true);
    assert.equal(regResp.json.emailSent, true);
    assert.equal(regResp.json.deliveryStatus, 'SENT');
    assert.equal('token' in regResp.json, false, 'Must not return normal auth token');

    const regUserObj = regResp.json.user as Record<string, unknown>;
    assert.equal(regUserObj.email, 'nadia.hassan@example.test');
    assert.equal(regUserObj.country, 'Canada');
    assert.equal(regUserObj.emailVerified, false);
    assert.equal(regUserObj.emailVerifiedAt, null);
    assert.equal(regUserObj.phoneVerified, false);
    assert.equal(regUserObj.isLegacyAccount, false);
    assert.equal(regUserObj.onboardingStatus, 'EMAIL_VERIFICATION_PENDING');

    // Test 7 & 8: Restricted session cookie issued, normal goh_session cleared (never issued with a value)
    const pendingCookie = getCookiePair(regResp.setCookies, evMod.PENDING_SESSION_COOKIE_NAME);
    const normalSetHeader = getSetCookieHeader(regResp.setCookies, 'goh_session');
    assert.ok(pendingCookie, 'Pending verification cookie must be issued');
    assert.ok(
      !normalSetHeader ||
        (normalSetHeader.startsWith('goh_session=;') &&
          (/Max-Age=0/i.test(normalSetHeader) || /Expires=Thu, 01 Jan 1970/i.test(normalSetHeader))),
      'Normal goh_session cookie must not be issued with a session token'
    );

    const newUserId = String(regUserObj.id);
    const userRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM users WHERE id = ?`,
      [newUserId]
    );
    assert.equal(userRow?.email, 'nadia.hassan@example.test');
    assert.equal(userRow?.country, 'Canada'); // Test 4
    assert.equal(userRow?.email_verified, 0); // Test 1
    assert.equal(userRow?.email_verified_at, null);
    assert.equal(userRow?.phone_verified, 0); // Test 3
    assert.equal(userRow?.phone_verified_at, null);
    assert.equal(userRow?.is_legacy_account, 0);
    assert.equal(userRow?.onboarding_status, 'EMAIL_VERIFICATION_PENDING'); // Test 2

    // Test 5: Country NOT copied into nationality, no fabricated defaults
    const profileRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT nationality, highest_degree, field_of_study, years_of_experience FROM user_profiles WHERE user_id = ?`,
      [newUserId]
    );
    assert.equal(profileRow?.nationality, null);
    assert.equal(profileRow?.highest_degree, null);
    assert.equal(profileRow?.field_of_study, null);
    assert.equal(profileRow?.years_of_experience, null);

    const prefRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT preferred_countries FROM user_preferences WHERE user_id = ?`,
      [newUserId]
    );
    assert.equal(prefRow?.preferred_countries, '');

    // Test 6: Verification token created & only SHA-256 hash stored
    assert.equal(sentMessages.length, 1);
    const rawVerifyToken = extractRawTokenFromText(sentMessages[0].text);
    const expectedHash = evMod.hashVerificationToken(rawVerifyToken);
    const evRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT token, sent_email, delivery_status FROM email_verifications WHERE user_id = ?`,
      [newUserId]
    );
    assert.equal(evRow?.token, expectedHash);
    assert.notEqual(evRow?.token, rawVerifyToken);
    assert.equal(evRow?.sent_email, 'nadia.hassan@example.test');
    assert.equal(evRow?.delivery_status, 'SENT');

    // Test 18: Case-insensitive duplicate registration rejected
    const dupPending = await postJson('/api/auth/register/applicant', {
      fullName: 'Duplicate Nadia',
      email: 'NADIA.HASSAN@example.test',
      password: 'Password123',
      country: 'France',
      accountType: 'USER'
    });
    assert.equal(dupPending.status, 409);

    const dupLegacy = await postJson('/api/auth/register/applicant', {
      fullName: 'Duplicate Legacy',
      email: 'APPLICANT@GLOBALHUB.ORG',
      password: 'Password123',
      country: 'France',
      accountType: 'USER'
    });
    assert.equal(dupLegacy.status, 409);

    // -------------------------------------------------------------------------
    // Test 9: Email delivery failure keeps account pending, no normal session, accurate response
    // -------------------------------------------------------------------------
    shouldFailDelivery = true;
    const regFailResp = await postJson('/api/auth/register/applicant', {
      fullName: 'Tariq Failed',
      email: 'tariq.fail@example.test',
      password: 'Password123',
      country: 'Kenya',
      accountType: 'USER'
    });
    shouldFailDelivery = false;

    assert.equal(regFailResp.status, 201);
    assert.equal(regFailResp.json.verificationRequired, true);
    assert.equal(regFailResp.json.emailSent, false);
    assert.equal(regFailResp.json.deliveryStatus, 'FAILED');
    assert.equal('token' in regFailResp.json, false);
    const failNormalSetHeader = getSetCookieHeader(regFailResp.setCookies, 'goh_session');
    assert.ok(
      !failNormalSetHeader ||
        (failNormalSetHeader.startsWith('goh_session=;') &&
          (/Max-Age=0/i.test(failNormalSetHeader) ||
            /Expires=Thu, 01 Jan 1970/i.test(failNormalSetHeader))),
      'Delivery-failed registration must not issue a normal goh_session token'
    );
    assert.ok(getCookiePair(regFailResp.setCookies, evMod.PENDING_SESSION_COOKIE_NAME));

    const failUserRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT email_verified, onboarding_status FROM users WHERE email = ?`,
      ['tariq.fail@example.test']
    );
    assert.equal(failUserRow?.email_verified, 0);
    assert.equal(failUserRow?.onboarding_status, 'EMAIL_VERIFICATION_PENDING');

    // -------------------------------------------------------------------------
    // Test 10: Pending worker login requires email verification (after password check)
    // -------------------------------------------------------------------------
    const wrongPwLogin = await postJson('/api/auth/login', {
      email: 'nadia.hassan@example.test',
      password: 'WrongPassword123'
    });
    assert.equal(wrongPwLogin.status, 401);
    assert.equal(wrongPwLogin.json.code, undefined);

    const pendingLogin = await postJson('/api/auth/login', {
      email: 'NADIA.HASSAN@example.test',
      password: 'Password123'
    });
    assert.equal(pendingLogin.status, 403);
    assert.equal(pendingLogin.json.code, 'EMAIL_VERIFICATION_REQUIRED');
    assert.equal(pendingLogin.json.verificationRequired, true);
    assert.equal('token' in pendingLogin.json, false);
    const loginPendingCookie = getCookiePair(
      pendingLogin.setCookies,
      evMod.PENDING_SESSION_COOKIE_NAME
    );
    assert.ok(loginPendingCookie, 'Pending login must issue restricted session cookie');
    const clearedNormal = getSetCookieHeader(pendingLogin.setCookies, 'goh_session');
    assert.ok(
      clearedNormal && (/Max-Age=0/i.test(clearedNormal) || /Expires=Thu, 01 Jan 1970/i.test(clearedNormal)),
      'Pending login must clear any stale goh_session cookie'
    );

    // -------------------------------------------------------------------------
    // Tests 11 & 12: Pending worker cannot access dashboard, applications, or proposals
    // (even with a stale normal JWT signed with JWT_SECRET!)
    // -------------------------------------------------------------------------
    const staleNormalJwt = jwt.sign({ sub: newUserId, role: 'USER' }, jwtSecret, {
      expiresIn: '1h'
    });
    for (const [method, route, body] of [
      ['GET', '/api/applicant/overview', undefined],
      ['GET', '/api/applicant/profile', undefined],
      ['GET', '/api/applicant/applications', undefined],
      ['GET', '/api/notifications', undefined],
      [
        'POST',
        `/api/opportunities/${internalOpp.id}/apply`,
        { coverLetter: 'Trying to bypass email verification.' }
      ],
      [
        'POST',
        '/api/paid-projects/proj_step4_test/proposals',
        { coverLetter: 'Trying to bypass email verification with a detailed proposal.', bidAmount: 900, deliveryDays: 7 }
      ]
    ] as const) {
      const guardRes: Response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${loginPendingCookie}; goh_session=${staleNormalJwt}`,
          Authorization: `Bearer ${staleNormalJwt}`
        },
        body: body ? JSON.stringify(body) : undefined
      });
      assert.equal(guardRes.status, 401, `Unverified worker must be blocked from ${method} ${route}`);
    }

    const meUnverified = await getJson('/api/auth/me', {
      Cookie: `${loginPendingCookie}; goh_session=${staleNormalJwt}`
    });
    assert.equal(meUnverified.json.user, null);

    // -------------------------------------------------------------------------
    // Tests 13 & 14: Verify email -> normal login works even with PHONE_VERIFICATION_PENDING
    // -------------------------------------------------------------------------
    const verifyRes = await postJson(
      '/api/auth/verify-email',
      { token: rawVerifyToken },
      { Cookie: loginPendingCookie }
    );
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.json.onboardingStatus, 'PHONE_VERIFICATION_PENDING');

    const verifiedLogin = await postJson('/api/auth/login', {
      email: 'nadia.hassan@example.test',
      password: 'Password123'
    });
    assert.equal(verifiedLogin.status, 200);
    assert.ok(verifiedLogin.json.token);
    const verifiedSessionCookie = getCookiePair(verifiedLogin.setCookies, 'goh_session');
    assert.ok(verifiedSessionCookie);
    const verifiedUserJson = verifiedLogin.json.user as Record<string, unknown>;
    assert.equal(verifiedUserJson.emailVerified, true);
    assert.equal(verifiedUserJson.phoneVerified, false);
    assert.equal(verifiedUserJson.onboardingStatus, 'PHONE_VERIFICATION_PENDING');

    const overviewVerified = await getJson('/api/applicant/overview', {
      Cookie: verifiedSessionCookie
    });
    assert.equal(overviewVerified.status, 200);

    const applyVerified = await postJson(
      `/api/opportunities/${internalOpp.id}/apply`,
      { coverLetter: 'Excited to apply for this international role with strong background.' },
      { Cookie: verifiedSessionCookie }
    );
    assert.equal(applyVerified.status, 201);

    const proposalVerified = await postJson(
      '/api/paid-projects/proj_step4_test/proposals',
      {
        coverLetter: 'I can deliver this API audit thoroughly with clear documentation and tests.',
        bidAmount: 1000,
        deliveryDays: 7
      },
      { Cookie: verifiedSessionCookie }
    );
    assert.equal(proposalVerified.status, 201);

    // -------------------------------------------------------------------------
    // Test 15: Legacy worker login & access remain unchanged
    // -------------------------------------------------------------------------
    const legacyLogin = await postJson('/api/auth/login', {
      email: 'applicant@globalhub.org',
      password: 'DemoPass123!'
    });
    assert.equal(legacyLogin.status, 200);
    const legacyUserJson = legacyLogin.json.user as Record<string, unknown>;
    assert.equal(legacyUserJson.isLegacyAccount, true);
    assert.equal(legacyUserJson.emailVerified, true);
    assert.equal(legacyUserJson.phoneVerified, false);
    assert.equal(legacyUserJson.onboardingStatus, 'LEGACY_PHONE_PENDING');
    const legacyCookie = getCookiePair(legacyLogin.setCookies, 'goh_session')!;
    const legacyApps = await getJson('/api/applicant/applications', { Cookie: legacyCookie });
    assert.equal(legacyApps.status, 200);

    // -------------------------------------------------------------------------
    // Test 16: Company registration & login remain unchanged
    // -------------------------------------------------------------------------
    const compReg = await postJson('/api/auth/register/company', {
      companyName: 'Alpine Robotics GmbH',
      officialEmail: 'hr@alpinerobotics.example',
      website: 'https://alpinerobotics.example',
      country: 'Switzerland',
      city: 'Zurich',
      industry: 'Robotics',
      description: 'Building autonomous precision inspection robots for energy grids worldwide.',
      password: 'Password123'
    });
    assert.equal(compReg.status, 201);
    assert.ok(compReg.json.token);
    assert.ok(getCookiePair(compReg.setCookies, 'goh_session'));
    assert.equal(getCookiePair(compReg.setCookies, evMod.PENDING_SESSION_COOKIE_NAME), null);
    assert.equal((compReg.json.user as Record<string, unknown>).emailVerified, true);
    const compRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT email_verified, onboarding_status FROM users WHERE email = ?`,
      ['hr@alpinerobotics.example']
    );
    assert.equal(compRow?.email_verified, 1);
    assert.equal(compRow?.onboarding_status, 'NOT_APPLICABLE');

    const compLogin = await postJson('/api/auth/login', {
      email: 'talent@siemens-energy-demo.org',
      password: 'DemoPass123!'
    });
    assert.equal(compLogin.status, 200);
    const compCookie = getCookiePair(compLogin.setCookies, 'goh_session')!;
    const compDash = await getJson('/api/company/dashboard', { Cookie: compCookie });
    assert.equal(compDash.status, 200);

    // -------------------------------------------------------------------------
    // Test 17: Admin login remains unchanged
    // -------------------------------------------------------------------------
    const adminLogin = await postJson('/api/auth/login', {
      email: 'admin@globalhub.org',
      password: 'DemoPass123!'
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = getCookiePair(adminLogin.setCookies, 'goh_session')!;
    const adminOverview = await getJson('/api/admin/overview', { Cookie: adminCookie });
    assert.equal(adminOverview.status, 200);

    console.log('ALL REGISTRATION & ACCESS TESTS PASSED: 18 integration checks verified on isolated DB.');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runRegistrationAccessTests().catch((err) => {
  console.error('Registration & access test suite failed:', err);
  process.exit(1);
});
