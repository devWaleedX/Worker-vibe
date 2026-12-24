import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import {
  REGISTRATION_FEE_AMOUNT_CENTS,
  REGISTRATION_FEE_CURRENCY,
  isRegistrationFeePaid
} from '../src/shared/types.ts';

const origCwd = process.cwd();
const origNodeEnv = process.env.NODE_ENV;
const origDemoFlag = process.env.REGISTRATION_FEE_DEMO_MODE;
const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-reg-fee-demo-api-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';
delete process.env.REGISTRATION_FEE_DEMO_MODE;

function signSession(userId: string, role: string): string {
  return jwt.sign({ sub: userId, role }, JWT_SECRET, { expiresIn: '1h' });
}

async function runTests() {
  let server: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const feeMod = await import('../src/server/registrationFee.ts');
    const pendingPhoneMod = await import('../src/server/pendingPhoneSession.ts');

    const db = await dbMod.getDb();
    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'Tests must execute on an isolated temporary SQLite database'
    );

    const now = new Date().toISOString();
    const insertUser = (params: {
      id: string;
      email: string;
      role: 'USER' | 'COMPANY' | 'ADMIN' | 'SUPER_ADMIN';
      emailVerified: number;
      phoneVerified: number;
      isLegacy: number;
      onboardingStatus: string;
      feeStatus?: 'UNPAID' | 'DEMO_COMPLETED' | 'PAID';
      feeMode?: 'NONE' | 'DEMO' | 'LIVE';
      feeUpdatedAt?: string | null;
    }) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, email_verified_at, phone_verified, phone_verified_at,
          is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          registration_fee_amount_cents, registration_fee_currency,
          registration_fee_updated_at,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'Global', ?, ?, ?, ?, ?, ?, ?, ?, 100, 'USD', ?, ?, ?)`,
        [
          params.id,
          params.email,
          params.id,
          params.role,
          params.emailVerified,
          params.emailVerified ? now : null,
          params.phoneVerified,
          params.phoneVerified ? now : null,
          params.isLegacy,
          params.onboardingStatus,
          params.feeStatus ?? 'UNPAID',
          params.feeMode ?? 'NONE',
          params.feeUpdatedAt ?? null,
          now,
          now
        ]
      );
    };

    insertUser({
      id: 'w-verified',
      email: 'w-verified@example.com',
      role: 'USER',
      emailVerified: 1,
      phoneVerified: 1,
      isLegacy: 0,
      onboardingStatus: 'VERIFIED_PENDING_ONBOARDING'
    });
    insertUser({
      id: 'w-no-phone',
      email: 'w-no-phone@example.com',
      role: 'USER',
      emailVerified: 1,
      phoneVerified: 0,
      isLegacy: 0,
      onboardingStatus: 'PHONE_VERIFICATION_PENDING'
    });
    insertUser({
      id: 'w-no-email',
      email: 'w-no-email@example.com',
      role: 'USER',
      emailVerified: 0,
      phoneVerified: 0,
      isLegacy: 0,
      onboardingStatus: 'EMAIL_VERIFICATION_PENDING'
    });
    insertUser({
      id: 'w-legacy',
      email: 'w-legacy@example.com',
      role: 'USER',
      emailVerified: 1,
      phoneVerified: 1,
      isLegacy: 1,
      onboardingStatus: 'LEGACY_PHONE_PENDING'
    });
    insertUser({
      id: 'w-already-paid',
      email: 'w-already-paid@example.com',
      role: 'USER',
      emailVerified: 1,
      phoneVerified: 1,
      isLegacy: 0,
      onboardingStatus: 'VERIFIED_PENDING_ONBOARDING',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      feeUpdatedAt: '2026-12-20T00:00:00.000Z'
    });
    insertUser({
      id: 'c-user',
      email: 'company@example.com',
      role: 'COMPANY',
      emailVerified: 1,
      phoneVerified: 0,
      isLegacy: 1,
      onboardingStatus: 'NOT_APPLICABLE'
    });
    insertUser({
      id: 'a-user',
      email: 'admin@example.com',
      role: 'ADMIN',
      emailVerified: 1,
      phoneVerified: 0,
      isLegacy: 1,
      onboardingStatus: 'NOT_APPLICABLE'
    });
    insertUser({
      id: 'sa-user',
      email: 'super@example.com',
      role: 'SUPER_ADMIN',
      emailVerified: 1,
      phoneVerified: 0,
      isLegacy: 1,
      onboardingStatus: 'NOT_APPLICABLE'
    });

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api', apiMod.createApiRouter());

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const reqJson = async (
      method: 'GET' | 'POST',
      route: string,
      opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {}
    ) => {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (opts.cookie) headers.Cookie = opts.cookie;
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { res, json };
    };

    const workerCookie = `goh_session=${signSession('w-verified', 'USER')}`;
    const noPhoneCookie = `goh_session=${signSession('w-no-phone', 'USER')}`;
    const noEmailCookie = `goh_session=${signSession('w-no-email', 'USER')}`;
    const legacyCookie = `goh_session=${signSession('w-legacy', 'USER')}`;
    const paidCookie = `goh_session=${signSession('w-already-paid', 'USER')}`;
    const companyCookie = `goh_session=${signSession('c-user', 'COMPANY')}`;
    const adminCookie = `goh_session=${signSession('a-user', 'ADMIN')}`;
    const superCookie = `goh_session=${signSession('sa-user', 'SUPER_ADMIN')}`;
    let restrictedPhoneToken = '';
    const fakeRes = {
      cookie: (_name: string, val: string) => {
        restrictedPhoneToken = val;
      }
    } as unknown as express.Response;
    pendingPhoneMod.setPendingPhoneVerificationCookie(fakeRes, JWT_SECRET, {
      userId: 'w-no-phone',
      email: 'w-no-phone@example.com',
      emailVerifiedAt: now
    });
    const restrictedPhoneCookie = `${pendingPhoneMod.PENDING_PHONE_SESSION_COOKIE_NAME}=${restrictedPhoneToken}`;

    // 1. Feature flag parsing (must be strictly "true")
    for (const val of [undefined, '', 'false', 'FALSE', '1', 'yes', 'enabled']) {
      if (val === undefined) delete process.env.REGISTRATION_FEE_DEMO_MODE;
      else process.env.REGISTRATION_FEE_DEMO_MODE = val;
      assert.equal(feeMod.isRegistrationFeeDemoModeEnabled(), false, `Flag value "${String(val)}" must stay disabled`);
    }
    delete process.env.REGISTRATION_FEE_DEMO_MODE;

    // 2. Authentication & restricted session rejection
    const unauthStatus = await reqJson('GET', '/api/auth/registration-fee/status');
    assert.equal(unauthStatus.res.status, 401);
    const unauthConfirm = await reqJson('POST', '/api/auth/registration-fee/demo-confirm');
    assert.equal(unauthConfirm.res.status, 401);

    const restrictedStatus = await reqJson('GET', '/api/auth/registration-fee/status', {
      cookie: restrictedPhoneCookie
    });
    assert.equal(restrictedStatus.res.status, 401);
    const restrictedConfirm = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: restrictedPhoneCookie
    });
    assert.equal(restrictedConfirm.res.status, 401);

    const noEmailStatus = await reqJson('GET', '/api/auth/registration-fee/status', {
      cookie: noEmailCookie
    });
    assert.equal(noEmailStatus.res.status, 401);

    // Email-unverified direct service check
    process.env.REGISTRATION_FEE_DEMO_MODE = 'true';
    const noEmailServiceRes = feeMod.confirmRegistrationFeeDemo(db, 'w-no-email');
    assert.equal(noEmailServiceRes.ok, false);
    if (!noEmailServiceRes.ok) {
      assert.equal(noEmailServiceRes.status, 403);
      assert.equal(noEmailServiceRes.code, 'EMAIL_VERIFICATION_REQUIRED');
    }
    delete process.env.REGISTRATION_FEE_DEMO_MODE;

    // 3. Role isolation: Company, Admin, Super Admin rejected from both endpoints
    for (const cookie of [companyCookie, adminCookie, superCookie]) {
      const s = await reqJson('GET', '/api/auth/registration-fee/status', { cookie });
      assert.equal(s.res.status, 403);
      const c = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', { cookie });
      assert.equal(c.res.status, 403);
    }

    // 4. Status endpoint returns non-sensitive fee metadata & Cache-Control: no-store
    const initialStatus = await reqJson('GET', '/api/auth/registration-fee/status', {
      cookie: workerCookie
    });
    assert.equal(initialStatus.res.status, 200);
    assert.equal(initialStatus.res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(initialStatus.json, {
      status: 'UNPAID',
      mode: 'NONE',
      amountCents: REGISTRATION_FEE_AMOUNT_CENTS,
      currency: REGISTRATION_FEE_CURRENCY,
      updatedAt: null,
      isPaid: false,
      isExempt: false,
      demoModeEnabled: false
    });
    // Ensure sensitive/identifying fields are not leaked
    assert.equal('email' in initialStatus.json, false);
    assert.equal('passwordHash' in initialStatus.json, false);
    assert.equal('phoneE164' in initialStatus.json, false);
    assert.equal('id' in initialStatus.json, false);

    // Legacy Worker status shows exemption clearly
    const legacyStatus = await reqJson('GET', '/api/auth/registration-fee/status', {
      cookie: legacyCookie
    });
    assert.equal(legacyStatus.res.status, 200);
    assert.equal(legacyStatus.json.isExempt, true);
    assert.equal(legacyStatus.json.isPaid, false);

    // 5. Reject card, bank, token, transaction, or custom fee payload fields
    process.env.REGISTRATION_FEE_DEMO_MODE = 'true';
    const cardPayloadRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie,
      body: { cardNumber: '4242424242424242', cvv: '123' }
    });
    assert.equal(cardPayloadRes.res.status, 400);
    assert.equal(cardPayloadRes.json.code, 'UNEXPECTED_PAYMENT_PAYLOAD');
    assert.equal(cardPayloadRes.json.realPaymentProcessed, false);

    const tamperPayloadRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie,
      body: { status: 'PAID', mode: 'LIVE', amountCents: 0, transactionId: 'tx_123' }
    });
    assert.equal(tamperPayloadRes.res.status, 400);
    assert.equal(tamperPayloadRes.json.code, 'UNEXPECTED_PAYMENT_PAYLOAD');

    // 6. Demo feature flag disabled -> demo-confirm rejected with zero DB mutation
    delete process.env.REGISTRATION_FEE_DEMO_MODE;
    const disabledRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie
    });
    assert.equal(disabledRes.res.status, 403);
    assert.equal(disabledRes.json.code, 'DEMO_MODE_DISABLED');
    assert.equal(disabledRes.json.realPaymentProcessed, false);

    // Enable feature flag for remaining checks
    process.env.REGISTRATION_FEE_DEMO_MODE = 'true';

    // 7. Phone verification required
    const noPhoneRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: noPhoneCookie
    });
    assert.equal(noPhoneRes.res.status, 403);
    assert.equal(noPhoneRes.json.code, 'PHONE_VERIFICATION_REQUIRED');

    // 8. Legacy Worker rejected (exempt)
    const legacyConfirmRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: legacyCookie
    });
    assert.equal(legacyConfirmRes.res.status, 403);
    assert.equal(legacyConfirmRes.json.code, 'REGISTRATION_FEE_EXEMPT');

    // 9. Successful demo confirmation for verified non-legacy Worker
    const confirmRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie,
      body: {}
    });
    assert.equal(confirmRes.res.status, 200);
    assert.equal(confirmRes.res.headers.get('cache-control'), 'no-store');
    assert.equal(confirmRes.json.success, true);
    assert.equal(confirmRes.json.demoMode, true);
    assert.equal(confirmRes.json.realPaymentProcessed, false);
    assert.equal(confirmRes.json.isPaid, false);
    assert.equal(confirmRes.json.status, 'DEMO_COMPLETED');
    assert.equal(confirmRes.json.mode, 'DEMO');
    assert.equal(confirmRes.json.amountCents, 100);
    assert.equal(confirmRes.json.currency, 'USD');
    assert.equal(typeof confirmRes.json.updatedAt, 'string');
    assert.match(String(confirmRes.json.message), /DEMO/i);
    assert.match(String(confirmRes.json.message), /no real payment/i);

    const firstUpdatedAt = String(confirmRes.json.updatedAt);

    // Confirm DB state & onboarding_status untouched & DEMO_COMPLETED !== PAID
    const dbRowAfter = dbMod.queryOne<{
      registration_fee_status: 'UNPAID' | 'DEMO_COMPLETED' | 'PAID';
      registration_fee_mode: 'NONE' | 'DEMO' | 'LIVE';
      registration_fee_amount_cents: number;
      registration_fee_currency: string;
      registration_fee_updated_at: string | null;
      onboarding_status: string;
    }>(
      db,
      `SELECT registration_fee_status, registration_fee_mode,
              registration_fee_amount_cents, registration_fee_currency,
              registration_fee_updated_at, onboarding_status
       FROM users WHERE id = 'w-verified'`
    );
    assert.ok(dbRowAfter);
    assert.equal(dbRowAfter.registration_fee_status, 'DEMO_COMPLETED');
    assert.equal(dbRowAfter.registration_fee_mode, 'DEMO');
    assert.equal(dbRowAfter.registration_fee_amount_cents, 100);
    assert.equal(dbRowAfter.registration_fee_currency, 'USD');
    assert.equal(dbRowAfter.registration_fee_updated_at, firstUpdatedAt);
    assert.equal(dbRowAfter.onboarding_status, 'VERIFIED_PENDING_ONBOARDING');
    assert.equal(
      isRegistrationFeePaid(dbRowAfter.registration_fee_status, dbRowAfter.registration_fee_mode),
      false
    );

    // Status endpoint reflects DEMO_COMPLETED with isPaid: false
    const afterStatus = await reqJson('GET', '/api/auth/registration-fee/status', {
      cookie: workerCookie
    });
    assert.equal(afterStatus.res.status, 200);
    assert.equal(afterStatus.json.status, 'DEMO_COMPLETED');
    assert.equal(afterStatus.json.mode, 'DEMO');
    assert.equal(afterStatus.json.isPaid, false);
    assert.equal(afterStatus.json.demoModeEnabled, true);

    // 10. Repeated confirmation is safe/idempotent and does not alter timestamp or state
    await new Promise((r) => setTimeout(r, 15));
    const repeatRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie
    });
    assert.equal(repeatRes.res.status, 409);
    assert.equal(repeatRes.json.code, 'ALREADY_DEMO_COMPLETED');
    assert.equal(repeatRes.json.alreadyCompleted, true);
    assert.equal(repeatRes.json.demoMode, true);
    assert.equal(repeatRes.json.realPaymentProcessed, false);
    assert.equal(repeatRes.json.isPaid, false);
    assert.equal(repeatRes.json.status, 'DEMO_COMPLETED');
    assert.equal(repeatRes.json.mode, 'DEMO');
    assert.equal(repeatRes.json.updatedAt, firstUpdatedAt);

    // 11. Already PAID/LIVE Worker cannot be downgraded to DEMO_COMPLETED
    const paidConfirmRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: paidCookie
    });
    assert.equal(paidConfirmRes.res.status, 409);
    assert.equal(paidConfirmRes.json.code, 'ALREADY_PAID');
    assert.equal(paidConfirmRes.json.isPaid, true);
    assert.equal(paidConfirmRes.json.status, 'PAID');
    assert.equal(paidConfirmRes.json.mode, 'LIVE');

    // Cross-origin request rejected
    const crossOriginRes = await reqJson('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: workerCookie,
      headers: { Origin: 'https://evil.example' }
    });
    assert.equal(crossOriginRes.res.status, 403);

    // Confirm legacy, Company, Admin, Super Admin rows were untouched
    for (const id of ['w-legacy', 'c-user', 'a-user', 'sa-user']) {
      const row = dbMod.queryOne<{
        registration_fee_status: string;
        registration_fee_mode: string;
        registration_fee_updated_at: string | null;
      }>(
        db,
        `SELECT registration_fee_status, registration_fee_mode, registration_fee_updated_at
         FROM users WHERE id = ?`,
        [id]
      );
      assert.ok(row);
      assert.equal(row.registration_fee_status, 'UNPAID');
      assert.equal(row.registration_fee_mode, 'NONE');
      assert.equal(row.registration_fee_updated_at, null);
    }

    console.log('PASS: registrationFeeDemoApi tests');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origDemoFlag === undefined) delete process.env.REGISTRATION_FEE_DEMO_MODE;
    else process.env.REGISTRATION_FEE_DEMO_MODE = origDemoFlag;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
