import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  getDefaultDashboardPath,
  getWorkerOnboardingAccessDecision,
  isWorkerDemoOnboardingPending,
  isWorkerIdentityVerificationPending,
  isWorkerOnboardingDeadlineExpired,
  isWorkerProfessionalOnboardingPending
} from '../src/context/AuthContext.tsx';
import {
  ONBOARDING_DEADLINE_MS,
  type AuthUser,
  type IdentityVerificationStatus
} from '../src/shared/types.ts';

const origCwd = process.cwd();
const origNodeEnv = process.env.NODE_ENV;
const origDemoFlag = process.env.REGISTRATION_FEE_DEMO_MODE;
const origHmacSecret = process.env.IDENTITY_DOCUMENT_HMAC_SECRET;
const origEncKey = process.env.IDENTITY_STORAGE_ENCRYPTION_KEY;
const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-idv-flow-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';
process.env.REGISTRATION_FEE_DEMO_MODE = 'true';
process.env.IDENTITY_DOCUMENT_HMAC_SECRET = 'test-hmac-secret-key-value-that-is-over-32-chars-long';
process.env.IDENTITY_STORAGE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

function signSession(userId: string, role: string): string {
  return jwt.sign({ sub: userId, role }, JWT_SECRET, { expiresIn: '1h' });
}

function makeWorker(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'w-flow',
    email: 'flow@example.test',
    fullName: 'Flow Worker',
    role: 'USER',
    country: 'Pakistan',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    onboardingStatus: 'VERIFIED_PENDING_ONBOARDING',
    registrationFeeStatus: 'UNPAID',
    registrationFeeMode: 'NONE',
    registrationFeeAmountCents: 100,
    registrationFeeCurrency: 'USD',
    registrationFeeUpdatedAt: null,
    identityVerificationStatus: 'NOT_STARTED',
    registrationFeePaidAt: null,
    onboardingDeadlineAt: null,
    onboardingCompletedAt: null,
    ...overrides
  };
}

async function runTests() {
  let server: http.Server | null = null;
  try {
    const fixedNow = new Date('2026-12-24T00:00:00.000Z');
    const activePaidAt = new Date(fixedNow.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const activeDeadlineAt = new Date(fixedNow.getTime() + 25 * 24 * 60 * 60 * 1000).toISOString();
    const expiredPaidAt = new Date(fixedNow.getTime() - 35 * 24 * 60 * 60 * 1000).toISOString();
    const expiredDeadlineAt = new Date(fixedNow.getTime() - 5 * 24 * 60 * 60 * 1000).toISOString();

    // -------------------------------------------------------------------------
    // 1. Complete frontend routing & direct-URL onboarding guard matrix
    // -------------------------------------------------------------------------
    assert.equal(getDefaultDashboardPath(null), '/auth');
    assert.equal(getDefaultDashboardPath(makeWorker({ emailVerified: false, phoneVerified: false })), '/verify-email');
    assert.equal(getDefaultDashboardPath(makeWorker({ emailVerified: true, phoneVerified: false })), '/verify-phone');
    assert.equal(getDefaultDashboardPath(makeWorker({ registrationFeeStatus: 'UNPAID', registrationFeeMode: 'NONE' })), '/registration-fee');

    const demoWorker = makeWorker({
      registrationFeeStatus: 'DEMO_COMPLETED',
      registrationFeeMode: 'DEMO',
      identityVerificationStatus: 'NOT_STARTED'
    });
    assert.equal(isWorkerDemoOnboardingPending(demoWorker), true);
    assert.equal(isWorkerIdentityVerificationPending(demoWorker), false);
    assert.equal(isWorkerProfessionalOnboardingPending(demoWorker), false);
    assert.equal(isWorkerOnboardingDeadlineExpired(demoWorker, fixedNow), false);
    assert.equal(getDefaultDashboardPath(demoWorker), '/dashboard');

    const demoOnboarding = getWorkerOnboardingAccessDecision(demoWorker, fixedNow);
    assert.equal(demoOnboarding.allowed, false);
    assert.equal(demoOnboarding.denialCode, 'DEMO_FEE_NOT_PAID');
    assert.equal(demoOnboarding.redirectTo, null);

    const unpaidOnboarding = getWorkerOnboardingAccessDecision(
      makeWorker({ registrationFeeStatus: 'UNPAID', registrationFeeMode: 'NONE' }),
      fixedNow
    );
    assert.equal(unpaidOnboarding.allowed, false);
    assert.equal(unpaidOnboarding.denialCode, 'FEE_UNPAID');
    assert.equal(unpaidOnboarding.redirectTo, null);

    for (const status of [
      'NOT_STARTED',
      'PENDING_REVIEW',
      'REJECTED',
      'RESUBMISSION_REQUIRED'
    ] as IdentityVerificationStatus[]) {
      const w = makeWorker({
        registrationFeeStatus: 'PAID',
        registrationFeeMode: 'LIVE',
        identityVerificationStatus: status,
        registrationFeePaidAt: activePaidAt,
        onboardingDeadlineAt: activeDeadlineAt
      });
      assert.equal(isWorkerIdentityVerificationPending(w), true, `${status} must be identity-pending`);
      assert.equal(isWorkerProfessionalOnboardingPending(w), false);
      assert.equal(getDefaultDashboardPath(w), '/identity-verification', `${status} routes to /identity-verification`);
      const ob = getWorkerOnboardingAccessDecision(w, fixedNow);
      assert.equal(ob.allowed, false);
      assert.equal(ob.redirectTo, '/identity-verification');
    }

    const approvedIncomplete = makeWorker({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      identityVerificationStatus: 'APPROVED',
      registrationFeePaidAt: activePaidAt,
      onboardingDeadlineAt: activeDeadlineAt,
      onboardingCompletedAt: null
    });
    assert.equal(isWorkerIdentityVerificationPending(approvedIncomplete), false);
    assert.equal(isWorkerProfessionalOnboardingPending(approvedIncomplete), true);
    assert.equal(isWorkerOnboardingDeadlineExpired(approvedIncomplete, fixedNow), false);
    assert.equal(getDefaultDashboardPath(approvedIncomplete), '/onboarding');
    const obApproved = getWorkerOnboardingAccessDecision(approvedIncomplete, fixedNow);
    assert.equal(obApproved.allowed, true);
    assert.equal(obApproved.isExpired, false);

    const approvedExpired = makeWorker({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      identityVerificationStatus: 'APPROVED',
      registrationFeePaidAt: expiredPaidAt,
      onboardingDeadlineAt: expiredDeadlineAt,
      onboardingCompletedAt: null
    });
    assert.equal(isWorkerOnboardingDeadlineExpired(approvedExpired, fixedNow), true);
    const obExpired = getWorkerOnboardingAccessDecision(approvedExpired, fixedNow);
    assert.equal(obExpired.allowed, true);
    assert.equal(obExpired.isExpired, true);

    const approvedCompleted = makeWorker({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      identityVerificationStatus: 'APPROVED',
      registrationFeePaidAt: expiredPaidAt,
      onboardingDeadlineAt: expiredDeadlineAt,
      onboardingCompletedAt: new Date(fixedNow.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString()
    });
    assert.equal(isWorkerOnboardingDeadlineExpired(approvedCompleted, fixedNow), false);
    assert.equal(isWorkerProfessionalOnboardingPending(approvedCompleted), false);
    assert.equal(getDefaultDashboardPath(approvedCompleted), '/dashboard');
    assert.equal(getWorkerOnboardingAccessDecision(approvedCompleted, fixedNow).redirectTo, '/dashboard');

    const legacyWorker = makeWorker({
      isLegacyAccount: true,
      phoneVerified: false,
      registrationFeeStatus: 'UNPAID',
      registrationFeeMode: 'NONE'
    });
    assert.equal(getDefaultDashboardPath(legacyWorker), '/dashboard');
    assert.equal(isWorkerIdentityVerificationPending(legacyWorker), false);
    assert.equal(isWorkerProfessionalOnboardingPending(legacyWorker), false);
    assert.equal(getWorkerOnboardingAccessDecision(legacyWorker, fixedNow).redirectTo, '/dashboard');

    assert.equal(getDefaultDashboardPath(makeWorker({ role: 'COMPANY' })), '/company/dashboard');
    assert.equal(getDefaultDashboardPath(makeWorker({ role: 'ADMIN' })), '/admin/dashboard');
    assert.equal(getDefaultDashboardPath(makeWorker({ role: 'SUPER_ADMIN' })), '/admin/dashboard');

    // -------------------------------------------------------------------------
    // 2. Backend HTTP + 30-day deadline + re-payment + APPROVED preservation tests
    // -------------------------------------------------------------------------
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const feeMod = await import('../src/server/registrationFee.ts');
    const db = await dbMod.getDb();

    const nowIso = new Date().toISOString();
    const futureOppDeadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    const dbActivePaidAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const dbActiveDeadlineAt = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000).toISOString();
    const dbExpiredPaidAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    const dbExpiredDeadlineAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const pwHash = await bcrypt.hash('TestPass123!', 4);

    const internalOpp = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE application_method = 'INTERNAL' AND status = 'PUBLISHED' LIMIT 1`
    );
    assert.ok(internalOpp);
    db.run(`UPDATE opportunities SET deadline = ? WHERE id = ?`, [futureOppDeadline, internalOpp.id]);

    const seededCompany = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM companies WHERE is_verified = 1 AND approval_status = 'APPROVED' LIMIT 1`
    );
    assert.ok(seededCompany);
    db.run(
      `INSERT INTO paid_projects (
        id, slug, company_id, title, summary, description, category,
        budget_type, budget_min, budget_max, currency, duration, deadline,
        skills_json, status, views_count, created_at, updated_at
      ) VALUES (
        'proj_idv_flow', 'proj-idv-flow', ?, 'IDV Flow Project',
        'Summary for identity verification flow tests.',
        'Detailed project description for Phase 5 Step 6 integration testing.',
        'Software', 'FIXED', 500, 1500, 'USD', '2 weeks', ?,
        '["TypeScript"]', 'PUBLISHED', 0, ?, ?
      )`,
      [seededCompany.id, futureOppDeadline, nowIso, nowIso]
    );

    const insertWorker = (params: {
      id: string;
      email: string;
      feeStatus: 'UNPAID' | 'DEMO_COMPLETED' | 'PAID';
      feeMode: 'NONE' | 'DEMO' | 'LIVE';
      idvStatus?: IdentityVerificationStatus;
      paidAt?: string | null;
      deadlineAt?: string | null;
      completedAt?: string | null;
      isLegacy?: number;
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
          identity_verification_status,
          registration_fee_paid_at,
          onboarding_deadline_at,
          onboarding_completed_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'USER', 'Pakistan', 1, ?, ?, ?, ?, 'VERIFIED_PENDING_ONBOARDING', ?, ?, 100, 'USD', ?, ?, ?, ?, ?, ?, ?)`,
        [
          params.id,
          params.email,
          pwHash,
          params.id,
          nowIso,
          params.phoneVerified ?? 1,
          (params.phoneVerified ?? 1) ? nowIso : null,
          params.isLegacy ?? 0,
          params.feeStatus,
          params.feeMode,
          params.feeStatus === 'UNPAID' ? null : nowIso,
          params.idvStatus ?? 'NOT_STARTED',
          params.paidAt ?? null,
          params.deadlineAt ?? null,
          params.completedAt ?? null,
          nowIso,
          nowIso
        ]
      );
    };

    insertWorker({ id: 'wf-unpaid', email: 'wf-unpaid@example.test', feeStatus: 'UNPAID', feeMode: 'NONE' });
    insertWorker({ id: 'wf-demo', email: 'wf-demo@example.test', feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    insertWorker({
      id: 'wf-notstarted',
      email: 'wf-ns@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'NOT_STARTED',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt
    });
    insertWorker({
      id: 'wf-pending',
      email: 'wf-pending@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'PENDING_REVIEW',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt
    });
    insertWorker({
      id: 'wf-rejected',
      email: 'wf-rej@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'REJECTED',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt
    });
    insertWorker({
      id: 'wf-resub',
      email: 'wf-resub@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'RESUBMISSION_REQUIRED',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt
    });
    insertWorker({
      id: 'wf-approved-inc',
      email: 'wf-app-inc@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'APPROVED',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt,
      completedAt: null
    });
    insertWorker({
      id: 'wf-approved-done',
      email: 'wf-app-done@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'APPROVED',
      paidAt: dbActivePaidAt,
      deadlineAt: dbActiveDeadlineAt,
      completedAt: nowIso
    });
    insertWorker({
      id: 'wf-expired-ns',
      email: 'wf-exp-ns@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'NOT_STARTED',
      paidAt: dbExpiredPaidAt,
      deadlineAt: dbExpiredDeadlineAt
    });
    insertWorker({
      id: 'wf-expired-app',
      email: 'wf-exp-app@example.test',
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      idvStatus: 'APPROVED',
      paidAt: dbExpiredPaidAt,
      deadlineAt: dbExpiredDeadlineAt,
      completedAt: null
    });
    insertWorker({
      id: 'wf-legacy',
      email: 'wf-legacy@example.test',
      feeStatus: 'UNPAID',
      feeMode: 'NONE',
      isLegacy: 1,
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
      method: 'GET' | 'POST' | 'DELETE',
      route: string,
      opts: { cookie?: string; body?: unknown } = {}
    ) => {
      const headers: Record<string, string> = {};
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

    const ck = (id: string, role = 'USER') => `goh_session=${signSession(id, role)}`;

    // Verify /api/auth/me exposes identity & deadline fields
    const meApproved = await callApi('GET', '/api/auth/me', { cookie: ck('wf-approved-inc') });
    assert.equal(meApproved.res.status, 200);
    const meUser = meApproved.json.user as Record<string, unknown>;
    assert.equal(meUser.identityVerificationStatus, 'APPROVED');
    assert.equal(meUser.registrationFeePaidAt, dbActivePaidAt);
    assert.equal(meUser.onboardingDeadlineAt, dbActiveDeadlineAt);
    assert.equal(meUser.onboardingCompletedAt, null);

    // Helper asserting all 5 protected platform actions are denied with expected code
    const assertPlatformRestricted = async (cookie: string, expectedCode: string, label: string) => {
      for (const [m, route, body] of [
        ['GET', '/api/applicant/overview', undefined],
        ['GET', '/api/notifications', undefined],
        ['POST', '/api/notifications/read-all', {}],
        ['POST', `/api/opportunities/${internalOpp.id}/apply`, { coverLetter: 'Testing access guard restrictions with complete cover letter.' }],
        ['POST', '/api/paid-projects/proj_idv_flow/proposals', { coverLetter: 'Testing proposal access guard restrictions with timeline.', bidAmount: 900, deliveryDays: 5 }]
      ] as const) {
        const r = await callApi(m, route, { cookie, body });
        assert.equal(r.res.status, 403, `${label}: ${m} ${route} must return 403`);
        assert.equal(r.json.code, expectedCode, `${label}: ${m} ${route} code mismatch`);
      }
    };

    // UNPAID & DEMO_COMPLETED blocked on platform AND identity endpoints
    await assertPlatformRestricted(ck('wf-unpaid'), 'REGISTRATION_FEE_REQUIRED', 'unpaid');
    await assertPlatformRestricted(ck('wf-demo'), 'ONBOARDING_REQUIRED', 'demo');
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-unpaid') })).res.status, 403);
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-demo') })).res.status, 403);

    // NOT_STARTED, REJECTED, RESUBMISSION_REQUIRED blocked on platform
    await assertPlatformRestricted(ck('wf-notstarted'), 'IDENTITY_VERIFICATION_REQUIRED', 'not-started');
    await assertPlatformRestricted(ck('wf-rejected'), 'IDENTITY_VERIFICATION_REQUIRED', 'rejected');
    await assertPlatformRestricted(ck('wf-resub'), 'IDENTITY_VERIFICATION_REQUIRED', 'resub');

    // PENDING_REVIEW strictly blocked on dashboard, applications, proposals, notifications
    await assertPlatformRestricted(ck('wf-pending'), 'IDENTITY_PENDING_REVIEW', 'pending-review');
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-pending') })).res.status, 200);

    // APPROVED + incomplete Professional Onboarding blocked from unrestricted dashboard
    await assertPlatformRestricted(ck('wf-approved-inc'), 'PROFESSIONAL_ONBOARDING_REQUIRED', 'approved-incomplete');

    // Expired 30-day window restricts incomplete onboarding & identity writes, keeps GET /status readable
    await assertPlatformRestricted(ck('wf-expired-ns'), 'ONBOARDING_DEADLINE_EXPIRED', 'expired-notstarted');
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-expired-ns') })).res.status, 200);
    const expiredDraft = await callApi('POST', '/api/auth/identity/draft', {
      cookie: ck('wf-expired-ns'),
      body: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Expired Worker',
        dateOfBirth: '1992-01-10',
        documentCountry: 'PK',
        documentNumber: '4210111122223'
      }
    });
    assert.equal(expiredDraft.res.status, 403);
    assert.equal(expiredDraft.json.code, 'ONBOARDING_DEADLINE_EXPIRED');

    const expiredSubmit = await callApi('POST', '/api/auth/identity/submit', {
      cookie: ck('wf-expired-ns'),
      body: {}
    });
    assert.equal(expiredSubmit.res.status, 403);
    assert.equal(expiredSubmit.json.code, 'ONBOARDING_DEADLINE_EXPIRED');

    // Expired APPROVED + incomplete onboarding: restricted, AND APPROVED status stays preserved
    await assertPlatformRestricted(ck('wf-expired-app'), 'ONBOARDING_DEADLINE_EXPIRED', 'expired-approved');
    const expAppStatus = await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-expired-app') });
    assert.equal(expAppStatus.res.status, 200);
    assert.equal(expAppStatus.json.status, 'APPROVED');

    // Re-payment starts a new 30-day period and preserves APPROVED identity verification
    const repayTime = new Date();
    const activeRepayBlocked = feeMod.recordRealRegistrationFeePayment(db, 'wf-notstarted', repayTime);
    assert.equal(activeRepayBlocked.ok, false);
    if (!activeRepayBlocked.ok) assert.equal(activeRepayBlocked.code, 'ALREADY_PAID');

    const legacyPayBlocked = feeMod.recordRealRegistrationFeePayment(db, 'wf-legacy', repayTime);
    assert.equal(legacyPayBlocked.ok, false);
    if (!legacyPayBlocked.ok) assert.equal(legacyPayBlocked.code, 'REGISTRATION_FEE_EXEMPT');

    const repayResult = feeMod.recordRealRegistrationFeePayment(db, 'wf-expired-app', repayTime);
    assert.equal(repayResult.ok, true);
    if (repayResult.ok) {
      assert.equal(repayResult.data.status, 'PAID');
      assert.equal(repayResult.data.mode, 'LIVE');
      assert.equal(repayResult.data.isRepayment, true);
      assert.equal(repayResult.data.identityVerificationStatus, 'APPROVED', 'Re-payment must preserve APPROVED identity');
      const diffMs =
        new Date(repayResult.data.onboardingDeadlineAt).getTime() -
        new Date(repayResult.data.registrationFeePaidAt).getTime();
      assert.equal(diffMs, ONBOARDING_DEADLINE_MS);
    }

    // After re-payment, wf-expired-app is no longer expired (now gated only by PROFESSIONAL_ONBOARDING_REQUIRED)
    await assertPlatformRestricted(ck('wf-expired-app'), 'PROFESSIONAL_ONBOARDING_REQUIRED', 'repaid-approved');

    // Re-payment on DEMO_COMPLETED starts first real 30-day window
    const demoToReal = feeMod.recordRealRegistrationFeePayment(db, 'wf-demo', repayTime);
    assert.equal(demoToReal.ok, true);
    if (demoToReal.ok) {
      assert.equal(demoToReal.data.isRepayment, false);
      assert.equal(demoToReal.data.identityVerificationStatus, 'NOT_STARTED');
    }
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-demo') })).res.status, 200);

    // Completed PAID/LIVE + APPROVED Worker has full dashboard/apply/proposal/notifications access
    assert.equal((await callApi('GET', '/api/applicant/overview', { cookie: ck('wf-approved-done') })).res.status, 200);
    assert.equal((await callApi('GET', '/api/notifications', { cookie: ck('wf-approved-done') })).res.status, 200);
    assert.equal((await callApi('POST', `/api/opportunities/${internalOpp.id}/apply`, { cookie: ck('wf-approved-done'), body: { coverLetter: 'Completed Worker submitting an eligible application with background details.' } })).res.status, 201);
    assert.equal((await callApi('POST', '/api/paid-projects/proj_idv_flow/proposals', { cookie: ck('wf-approved-done'), body: { coverLetter: 'Completed Worker submitting an eligible proposal with clear milestones.', bidAmount: 950, deliveryDays: 6 } })).res.status, 201);

    // Legacy Worker remains completely exempt on dashboard, denied on identity workflow
    assert.equal((await callApi('GET', '/api/applicant/overview', { cookie: ck('wf-legacy') })).res.status, 200);
    assert.equal((await callApi('GET', '/api/auth/identity/status', { cookie: ck('wf-legacy') })).res.status, 403);

    // Company, Admin, Super Admin remain unaffected
    const compLogin = await callApi('POST', '/api/auth/login', {
      body: { email: 'talent@siemens-energy-demo.org', password: 'DemoPass123!' }
    });
    assert.equal((await callApi('GET', '/api/company/dashboard', { cookie: `goh_session=${String(compLogin.json.token)}` })).res.status, 200);
    const adminLogin = await callApi('POST', '/api/auth/login', {
      body: { email: 'admin@globalhub.org', password: 'DemoPass123!' }
    });
    assert.equal((await callApi('GET', '/api/admin/overview', { cookie: `goh_session=${String(adminLogin.json.token)}` })).res.status, 200);

    // -------------------------------------------------------------------------
    // 3. Static UI contract checks
    // -------------------------------------------------------------------------
    const appSrc = fs.readFileSync(path.resolve(origCwd, 'src/App.tsx'), 'utf8');
    assert.match(appSrc, /path="\/onboarding"/);
    assert.match(appSrc, /<ProfessionalOnboardingPage\s*\/>/);

    const onboardingSrc = fs.readFileSync(path.resolve(origCwd, 'src/auth/ProfessionalOnboardingPage.tsx'), 'utf8');
    assert.match(onboardingSrc, /getWorkerOnboardingAccessDecision/);
    assert.match(onboardingSrc, /APPROVED/);
    assert.match(onboardingSrc, /Re-Payment Required/);

    const feeSrc = fs.readFileSync(path.resolve(origCwd, 'src/auth/RegistrationFeePage.tsx'), 'utf8');
    assert.match(feeSrc, /Continue to Identity Verification/);
    assert.match(feeSrc, /isFeeReallyPaid\(snapshot\)/);

    const idvSrc = fs.readFileSync(path.resolve(origCwd, 'src/auth/IdentityVerificationPage.tsx'), 'utf8');
    assert.match(idvSrc, /Continue to Professional Onboarding/);
    assert.match(idvSrc, /deadlineExpired/);

    const layoutSrc = fs.readFileSync(path.resolve(origCwd, 'src/dashboard/DashboardLayout.tsx'), 'utf8');
    assert.match(layoutSrc, /isWorkerIdentityVerificationPending/);
    assert.match(layoutSrc, /isWorkerProfessionalOnboardingPending/);
    assert.match(layoutSrc, /isWorkerOnboardingDeadlineExpired/);
    assert.match(layoutSrc, /PENDING_REVIEW/);

    console.log('PASS: identityFlowIntegration tests');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origDemoFlag === undefined) delete process.env.REGISTRATION_FEE_DEMO_MODE;
    else process.env.REGISTRATION_FEE_DEMO_MODE = origDemoFlag;
    if (origHmacSecret === undefined) delete process.env.IDENTITY_DOCUMENT_HMAC_SECRET;
    else process.env.IDENTITY_DOCUMENT_HMAC_SECRET = origHmacSecret;
    if (origEncKey === undefined) delete process.env.IDENTITY_STORAGE_ENCRYPTION_KEY;
    else process.env.IDENTITY_STORAGE_ENCRYPTION_KEY = origEncKey;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
