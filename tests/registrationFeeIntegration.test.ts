import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  getDefaultDashboardPath,
  isWorkerDemoOnboardingPending,
  isWorkerPhoneVerificationPending,
  isWorkerRegistrationFeePending
} from '../src/context/AuthContext.tsx';
import { isRegistrationFeePaid, type AuthUser } from '../src/shared/types.ts';

const origCwd = process.cwd();
const origNodeEnv = process.env.NODE_ENV;
const origDemoFlag = process.env.REGISTRATION_FEE_DEMO_MODE;
const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-reg-fee-integration-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';
process.env.REGISTRATION_FEE_DEMO_MODE = 'true';

function signSession(userId: string, role: string): string {
  return jwt.sign({ sub: userId, role }, JWT_SECRET, { expiresIn: '1h' });
}

function makeWorker(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'w-test',
    email: 'w@example.test',
    fullName: 'Test Worker',
    role: 'USER',
    country: 'Germany',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    onboardingStatus: 'VERIFIED_PENDING_ONBOARDING',
    registrationFeeStatus: 'UNPAID',
    registrationFeeMode: 'NONE',
    registrationFeeAmountCents: 100,
    registrationFeeCurrency: 'USD',
    registrationFeeUpdatedAt: null,
    ...overrides
  };
}

async function runTests() {
  let server: http.Server | null = null;
  try {
    // -------------------------------------------------------------------------
    // 1. Frontend auth routing & access helper matrix (no redirect loops)
    // -------------------------------------------------------------------------
    const emailPending = makeWorker({
      emailVerified: false,
      phoneVerified: false,
      onboardingStatus: 'EMAIL_VERIFICATION_PENDING'
    });
    assert.equal(getDefaultDashboardPath(emailPending), '/verify-email');
    assert.equal(isWorkerRegistrationFeePending(emailPending), false);
    assert.equal(isWorkerDemoOnboardingPending(emailPending), false);

    const phonePending = makeWorker({
      emailVerified: true,
      phoneVerified: false,
      onboardingStatus: 'PHONE_VERIFICATION_PENDING'
    });
    assert.equal(isWorkerPhoneVerificationPending(phonePending), true);
    assert.equal(getDefaultDashboardPath(phonePending), '/verify-phone');
    assert.equal(isWorkerRegistrationFeePending(phonePending), false);
    assert.equal(isWorkerDemoOnboardingPending(phonePending), false);

    const unpaidWorker = makeWorker({
      registrationFeeStatus: 'UNPAID',
      registrationFeeMode: 'NONE'
    });
    assert.equal(isWorkerRegistrationFeePending(unpaidWorker), true);
    assert.equal(isWorkerDemoOnboardingPending(unpaidWorker), false);
    assert.equal(getDefaultDashboardPath(unpaidWorker), '/registration-fee');

    const demoWorker = makeWorker({
      registrationFeeStatus: 'DEMO_COMPLETED',
      registrationFeeMode: 'DEMO'
    });
    assert.equal(isWorkerRegistrationFeePending(demoWorker), false, 'DEMO_COMPLETED must NOT be sent back to /registration-fee');
    assert.equal(isWorkerDemoOnboardingPending(demoWorker), true, 'DEMO_COMPLETED must keep dashboard restricted');
    assert.equal(isRegistrationFeePaid(demoWorker.registrationFeeStatus, demoWorker.registrationFeeMode), false);
    assert.equal(getDefaultDashboardPath(demoWorker), '/dashboard', 'DEMO_COMPLETED routes to /dashboard restricted screen (no loop)');

    const paidWorker = makeWorker({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      identityVerificationStatus: 'NOT_STARTED'
    });
    assert.equal(isWorkerRegistrationFeePending(paidWorker), false);
    assert.equal(isWorkerDemoOnboardingPending(paidWorker), false);
    assert.equal(isRegistrationFeePaid(paidWorker.registrationFeeStatus, paidWorker.registrationFeeMode), true);
    assert.equal(getDefaultDashboardPath(paidWorker), '/identity-verification');

    const completedPaidWorker = makeWorker({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      identityVerificationStatus: 'APPROVED',
      onboardingCompletedAt: '2026-12-20T00:00:00.000Z'
    });
    assert.equal(getDefaultDashboardPath(completedPaidWorker), '/dashboard');

    const legacy = makeWorker({
      isLegacyAccount: true,
      phoneVerified: false,
      registrationFeeStatus: 'UNPAID',
      registrationFeeMode: 'NONE'
    });
    assert.equal(isWorkerRegistrationFeePending(legacy), false);
    assert.equal(isWorkerDemoOnboardingPending(legacy), false);
    assert.equal(getDefaultDashboardPath(legacy), '/dashboard');

    const company = makeWorker({ role: 'COMPANY', isLegacyAccount: false });
    assert.equal(isWorkerRegistrationFeePending(company), false);
    assert.equal(isWorkerDemoOnboardingPending(company), false);
    assert.equal(getDefaultDashboardPath(company), '/company/dashboard');

    const admin = makeWorker({ role: 'ADMIN', isLegacyAccount: false });
    assert.equal(getDefaultDashboardPath(admin), '/admin/dashboard');

    const superAdmin = makeWorker({ role: 'SUPER_ADMIN', isLegacyAccount: false });
    assert.equal(getDefaultDashboardPath(superAdmin), '/admin/dashboard');

    // Static contract checks for VerifyPhonePage & DashboardLayout
    const verifyPhoneSrc = fs.readFileSync(
      path.resolve(origCwd, 'src/auth/VerifyPhonePage.tsx'),
      'utf8'
    );
    assert.doesNotMatch(
      verifyPhoneSrc,
      /navigate\(\s*['"]\/dashboard['"]/,
      'VerifyPhonePage must not hardcode navigate("/dashboard")'
    );
    assert.match(verifyPhoneSrc, /getDefaultDashboardPath\(refreshedUser\)/);

    const dashboardLayoutSrc = fs.readFileSync(
      path.resolve(origCwd, 'src/dashboard/DashboardLayout.tsx'),
      'utf8'
    );
    assert.match(dashboardLayoutSrc, /isWorkerRegistrationFeePending\(user\)/);
    assert.match(dashboardLayoutSrc, /<Navigate to="\/registration-fee" replace \/>/);
    assert.match(dashboardLayoutSrc, /isWorkerDemoOnboardingPending\(user\)/);
    assert.match(dashboardLayoutSrc, /Dashboard Access Restricted/);

    // -------------------------------------------------------------------------
    // 2. Backend integration tests on isolated temp SQLite database
    // -------------------------------------------------------------------------
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const db = await dbMod.getDb();

    const now = new Date().toISOString();
    const futureDeadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const pwHash = await bcrypt.hash('TestPass123!', 4);

    // Ensure an internal published opportunity and published paid project exist
    const internalOpp = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE application_method = 'INTERNAL' AND status = 'PUBLISHED' LIMIT 1`
    );
    assert.ok(internalOpp, 'Seeded internal opportunity must exist');
    db.run(`UPDATE opportunities SET deadline = ? WHERE id = ?`, [futureDeadline, internalOpp.id]);

    const seededCompany = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM companies WHERE is_verified = 1 AND approval_status = 'APPROVED' LIMIT 1`
    );
    assert.ok(seededCompany, 'Seeded approved company must exist');
    db.run(
      `INSERT INTO paid_projects (
        id, slug, company_id, title, summary, description, category,
        budget_type, budget_min, budget_max, currency, duration, deadline,
        skills_json, status, views_count, created_at, updated_at
      ) VALUES (
        'proj_fee_step5', 'proj-fee-step5', ?, 'Fee Guard Test Project',
        'Summary for fee integration testing.',
        'Detailed project description for integration guard verification.',
        'Software', 'FIXED', 500, 1500, 'USD', '2 weeks', ?,
        '["TypeScript"]', 'PUBLISHED', 0, ?, ?
      )`,
      [seededCompany.id, futureDeadline, now, now]
    );

    const insertWorker = (params: {
      id: string;
      email: string;
      feeStatus: 'UNPAID' | 'DEMO_COMPLETED' | 'PAID';
      feeMode: 'NONE' | 'DEMO' | 'LIVE';
      isLegacy?: number;
      onboarding?: string;
      phoneVerified?: number;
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
        ) VALUES (?, ?, ?, ?, 'USER', 'Germany', 1, ?, ?, ?, ?, ?, ?, ?, 100, 'USD', ?, ?, ?)`,
        [
          params.id,
          params.email,
          pwHash,
          params.id,
          now,
          params.phoneVerified ?? 1,
          (params.phoneVerified ?? 1) ? now : null,
          params.isLegacy ?? 0,
          params.onboarding ?? 'VERIFIED_PENDING_ONBOARDING',
          params.feeStatus,
          params.feeMode,
          params.feeStatus === 'UNPAID' ? null : now,
          now,
          now
        ]
      );
    };

    insertWorker({ id: 'w-fee-unpaid', email: 'unpaid@example.test', feeStatus: 'UNPAID', feeMode: 'NONE' });
    insertWorker({ id: 'w-fee-demo', email: 'demo@example.test', feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    insertWorker({ id: 'w-fee-paid', email: 'paid@example.test', feeStatus: 'PAID', feeMode: 'LIVE' });
    db.run(
      `UPDATE users
       SET identity_verification_status = 'APPROVED',
           onboarding_completed_at = ?
       WHERE id = 'w-fee-paid'`,
      [now]
    );
    insertWorker({
      id: 'w-fee-legacy',
      email: 'legacy-fee@example.test',
      feeStatus: 'UNPAID',
      feeMode: 'NONE',
      isLegacy: 1,
      onboarding: 'LEGACY_PHONE_PENDING',
      phoneVerified: 0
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

    const callApi = async (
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

    const unpaidCookie = `goh_session=${signSession('w-fee-unpaid', 'USER')}`;
    const demoCookie = `goh_session=${signSession('w-fee-demo', 'USER')}`;
    const paidCookie = `goh_session=${signSession('w-fee-paid', 'USER')}`;
    const legacyCookie = `goh_session=${signSession('w-fee-legacy', 'USER')}`;

    // Login exposes authoritative fee fields
    const loginUnpaid = await callApi('POST', '/api/auth/login', {
      body: { email: 'unpaid@example.test', password: 'TestPass123!' }
    });
    assert.equal(loginUnpaid.res.status, 200);
    const loginUser = loginUnpaid.json.user as AuthUser;
    assert.equal(loginUser.registrationFeeStatus, 'UNPAID');
    assert.equal(loginUser.registrationFeeMode, 'NONE');
    assert.equal(getDefaultDashboardPath(loginUser), '/registration-fee');

    // UNPAID Worker blocked on dashboard, apply, proposal, notifications (even with spoofed header)
    const spoofHeaders = { 'X-Registration-Fee-Status': 'PAID', 'X-Registration-Fee-Mode': 'LIVE' };
    for (const [method, route, body] of [
      ['GET', '/api/applicant/overview', undefined],
      ['GET', '/api/applicant/profile', undefined],
      ['GET', '/api/notifications', undefined],
      ['POST', '/api/notifications/read-all', {}],
      ['POST', `/api/opportunities/${internalOpp.id}/apply`, { coverLetter: 'Trying to bypass fee guard with spoofed header.' }],
      ['POST', '/api/paid-projects/proj_fee_step5/proposals', { coverLetter: 'Trying to bypass proposal fee guard with spoofed header.', bidAmount: 900, deliveryDays: 5 }]
    ] as const) {
      const r = await callApi(method, route, { cookie: unpaidCookie, body, headers: spoofHeaders });
      assert.equal(r.res.status, 403, `UNPAID Worker must be blocked on ${method} ${route}`);
      assert.equal(r.json.code, 'REGISTRATION_FEE_REQUIRED');
      assert.equal(r.json.isPaid, false);
    }

    // Fee status and demo-confirm endpoints remain reachable for UNPAID Worker
    const unpaidFeeStatus = await callApi('GET', '/api/auth/registration-fee/status', { cookie: unpaidCookie });
    assert.equal(unpaidFeeStatus.res.status, 200);
    const confirmDemoRes = await callApi('POST', '/api/auth/registration-fee/demo-confirm', {
      cookie: unpaidCookie,
      body: {}
    });
    assert.equal(confirmDemoRes.res.status, 200);
    assert.equal(confirmDemoRes.json.status, 'DEMO_COMPLETED');
    assert.equal(confirmDemoRes.json.mode, 'DEMO');
    assert.equal(confirmDemoRes.json.isPaid, false);

    // After demo confirmation, onboarding_status is NOT COMPLETED and access stays restricted
    const unpaidAfterDemoDb = dbMod.queryOne<{ onboarding_status: string; registration_fee_status: string; registration_fee_mode: string }>(
      db,
      `SELECT onboarding_status, registration_fee_status, registration_fee_mode FROM users WHERE id = 'w-fee-unpaid'`
    );
    assert.ok(unpaidAfterDemoDb);
    assert.equal(unpaidAfterDemoDb.onboarding_status, 'VERIFIED_PENDING_ONBOARDING');
    assert.equal(unpaidAfterDemoDb.registration_fee_status, 'DEMO_COMPLETED');
    assert.equal(unpaidAfterDemoDb.registration_fee_mode, 'DEMO');

    // DEMO_COMPLETED Worker blocked on dashboard, apply, proposal, notifications with ONBOARDING_REQUIRED & isPaid: false
    for (const cookie of [unpaidCookie, demoCookie]) {
      for (const [method, route, body] of [
        ['GET', '/api/applicant/overview', undefined],
        ['GET', '/api/notifications', undefined],
        ['POST', '/api/notifications/read-all', {}],
        ['POST', `/api/opportunities/${internalOpp.id}/apply`, { coverLetter: 'Demo worker trying to submit an application before completing onboarding steps.' }],
        ['POST', '/api/paid-projects/proj_fee_step5/proposals', { coverLetter: 'Demo worker trying to submit a project proposal before completing onboarding steps.', bidAmount: 900, deliveryDays: 5 }]
      ] as const) {
        const r = await callApi(method, route, { cookie, body, headers: spoofHeaders });
        assert.equal(r.res.status, 403, `DEMO_COMPLETED Worker must be blocked on ${method} ${route}`);
        assert.equal(r.json.code, 'ONBOARDING_REQUIRED');
        assert.equal(r.json.isPaid, false);
        assert.equal(r.json.registrationFeeStatus, 'DEMO_COMPLETED');
      }
    }

    // Real PAID/LIVE Worker retains full access
    assert.equal((await callApi('GET', '/api/applicant/overview', { cookie: paidCookie })).res.status, 200);
    assert.equal((await callApi('GET', '/api/notifications', { cookie: paidCookie })).res.status, 200);
    assert.equal((await callApi('POST', '/api/notifications/read-all', { cookie: paidCookie, body: {} })).res.status, 200);
    assert.equal(
      (await callApi('POST', `/api/opportunities/${internalOpp.id}/apply`, {
        cookie: paidCookie,
        body: { coverLetter: 'Paid live worker submitting an eligible application with complete background details.' }
      })).res.status,
      201
    );
    assert.equal(
      (await callApi('POST', '/api/paid-projects/proj_fee_step5/proposals', {
        cookie: paidCookie,
        body: { coverLetter: 'Paid live worker submitting an eligible proposal with clear deliverables and timeline.', bidAmount: 900, deliveryDays: 5 }
      })).res.status,
      201
    );

    // Legacy Worker remains completely exempt
    assert.equal((await callApi('GET', '/api/applicant/overview', { cookie: legacyCookie })).res.status, 200);
    assert.equal((await callApi('GET', '/api/notifications', { cookie: legacyCookie })).res.status, 200);
    assert.equal(
      (await callApi('POST', `/api/opportunities/${internalOpp.id}/apply`, {
        cookie: legacyCookie,
        body: { coverLetter: 'Legacy exempt worker submitting an application.' }
      })).res.status,
      201
    );

    // Company, Admin, Super Admin remain unaffected on notifications and their dashboards
    const companyLogin = await callApi('POST', '/api/auth/login', {
      body: { email: 'talent@siemens-energy-demo.org', password: 'DemoPass123!' }
    });
    assert.equal(companyLogin.res.status, 200);
    const companyCookie = `goh_session=${String(companyLogin.json.token)}`;
    assert.equal((await callApi('GET', '/api/notifications', { cookie: companyCookie })).res.status, 200);
    assert.equal((await callApi('GET', '/api/company/dashboard', { cookie: companyCookie })).res.status, 200);

    const adminLogin = await callApi('POST', '/api/auth/login', {
      body: { email: 'admin@globalhub.org', password: 'DemoPass123!' }
    });
    assert.equal(adminLogin.res.status, 200);
    const adminCookie = `goh_session=${String(adminLogin.json.token)}`;
    assert.equal((await callApi('GET', '/api/notifications', { cookie: adminCookie })).res.status, 200);
    assert.equal((await callApi('GET', '/api/admin/overview', { cookie: adminCookie })).res.status, 200);

    const superLogin = await callApi('POST', '/api/auth/login', {
      body: { email: 'superadmin@globalhub.org', password: 'DemoPass123!' }
    });
    assert.equal(superLogin.res.status, 200);
    const superCookie = `goh_session=${String(superLogin.json.token)}`;
    assert.equal((await callApi('GET', '/api/notifications', { cookie: superCookie })).res.status, 200);
    assert.equal((await callApi('GET', '/api/admin/overview', { cookie: superCookie })).res.status, 200);

    console.log('PASS: registrationFeeIntegration tests');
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
