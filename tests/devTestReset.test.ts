import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { EmailProviderAdapter } from '../src/server/emailService.ts';

const origCwd = process.cwd();
const origNodeEnv = process.env.NODE_ENV;
const origAllowlist = process.env.DEV_TEST_ACCOUNT_EMAILS;
const origEnabled = process.env.DEV_TEST_RESET_ENABLED;
const origSecret = process.env.DEV_TEST_RESET_SECRET;

const TEST_OWNER_SECRET = 'local-dev-reset-secret-2026';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-dev-owner-key-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';
delete process.env.DEV_TEST_ACCOUNT_EMAILS;
delete process.env.DEV_TEST_RESET_ENABLED;
delete process.env.DEV_TEST_RESET_SECRET;

function extractRawToken(text: string): string {
  const match = text.match(/\/verify-email\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'Verification email must contain a token link');
  return decodeURIComponent(match[1]);
}

function getCookiePair(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) return header.split(';')[0];
  }
  return null;
}

function getSetCookieHeader(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) return header;
  }
  return null;
}

async function runTests() {
  let server: http.Server | null = null;
  let prodServer: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const resetMod = await import('../src/server/devTestReset.ts');

    const db = await dbMod.getDb();
    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'Tests must execute on an isolated temporary SQLite database'
    );

    const lastTokenByEmail = new Map<string, string>();
    const mockProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(msg) {
        lastTokenByEmail.set(msg.to[0], extractRawToken(msg.text));
        return { ok: true, deliveryStatus: 'SENT', provider: 'resend', messageId: 'mock_owner' };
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
    await new Promise<void>((r) => server!.once('listening', r));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const postJson = async (
      url: string,
      body: unknown,
      headers: Record<string, string> = {}
    ) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, json, setCookies: res.headers.getSetCookie?.() ?? [] };
    };

    const csrfHeaders = {
      [resetMod.DEV_RESET_CSRF_HEADER]: resetMod.DEV_RESET_CSRF_HEADER_VALUE
    };
    const ownerHeaders = {
      ...csrfHeaders,
      [resetMod.DEV_RESET_KEY_HEADER]: TEST_OWNER_SECRET
    };

    // 1. Fail-closed checks for NODE_ENV & kill-switch
    assert.equal(resetMod.isDevBulkResetEnabled({ NODE_ENV: 'production' }), false);
    assert.equal(resetMod.isDevBulkResetEnabled({}), false);
    assert.equal(
      resetMod.isDevBulkResetEnabled({ NODE_ENV: 'development', DEV_TEST_RESET_ENABLED: 'false' }),
      false
    );
    assert.equal(resetMod.isDevBulkResetEnabled({ NODE_ENV: 'development' }), true);

    // 2. Production router does NOT register routes -> 404
    process.env.NODE_ENV = 'production';
    process.env.DEV_TEST_RESET_SECRET = TEST_OWNER_SECRET;
    const prodApp = express();
    prodApp.use(express.json());
    prodApp.use(cookieParser());
    prodApp.use('/api', apiMod.createApiRouter());
    prodServer = prodApp.listen(0, '127.0.0.1');
    await new Promise<void>((r) => prodServer!.once('listening', r));
    const prodAddr = prodServer.address();
    assert.ok(prodAddr && typeof prodAddr === 'object');
    const prodBase = `http://127.0.0.1:${prodAddr.port}`;
    assert.equal((await postJson(`${prodBase}/api/dev/test-accounts/preview`, {}, ownerHeaders)).status, 404);
    assert.equal(
      (
        await postJson(
          `${prodBase}/api/dev/test-accounts/delete-all`,
          {
            accountIds: ['usr_11111111-1111-4111-8111-111111111111'],
            confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
          },
          ownerHeaders
        )
      ).status,
      404
    );
    process.env.NODE_ENV = 'test';
    delete process.env.DEV_TEST_RESET_SECRET;

    // 3. Unconfigured or too-short DEV_TEST_RESET_SECRET -> 503 (fails closed)
    assert.equal((await postJson(`${baseUrl}/api/dev/test-accounts/preview`, {}, ownerHeaders)).status, 503);
    process.env.DEV_TEST_RESET_SECRET = 'short';
    assert.equal((await postJson(`${baseUrl}/api/dev/test-accounts/preview`, {}, ownerHeaders)).status, 503);

    // Configure strong local secret
    process.env.DEV_TEST_RESET_SECRET = TEST_OWNER_SECRET;

    // 4. Missing or wrong X-Dev-Reset-Key -> 401
    assert.equal((await postJson(`${baseUrl}/api/dev/test-accounts/preview`, {}, csrfHeaders)).status, 401);
    assert.equal(
      (
        await postJson(
          `${baseUrl}/api/dev/test-accounts/preview`,
          {},
          { ...csrfHeaders, [resetMod.DEV_RESET_KEY_HEADER]: 'wrong-secret-value' }
        )
      ).status,
      401
    );
    assert.equal(
      (
        await postJson(
          `${baseUrl}/api/dev/test-accounts/delete-all`,
          {
            accountIds: ['usr_11111111-1111-4111-8111-111111111111'],
            confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
          },
          { ...csrfHeaders, [resetMod.DEV_RESET_KEY_HEADER]: 'wrong-secret-value' }
        )
      ).status,
      401
    );

    // 5. Missing CSRF header / cross-origin Origin -> 403
    assert.equal(
      (
        await postJson(
          `${baseUrl}/api/dev/test-accounts/preview`,
          {},
          { [resetMod.DEV_RESET_KEY_HEADER]: TEST_OWNER_SECRET }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await postJson(
          `${baseUrl}/api/dev/test-accounts/preview`,
          {},
          { ...ownerHeaders, Origin: 'https://evil.example' }
        )
      ).status,
      403
    );

    // 6. Seed 3 valid test Worker accounts + 3 excluded non-legacy accounts
    await new Promise((r) => setTimeout(r, 20));
    const registerWorker = async (fullName: string, email: string) => {
      const r = await postJson(`${baseUrl}/api/auth/register/applicant`, {
        fullName,
        email,
        country: 'Pakistan',
        phoneCountry: 'PK',
        phone: '0300 1234567',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        accountType: 'USER'
      });
      assert.equal(r.status, 201);
      return String((r.json.user as Record<string, unknown>).id);
    };

    const tester1Id = await registerWorker('Tester One', 'tester1@example.test');
    const tester2Id = await registerWorker('Tester Two', 'tester2@example.test');
    const tester3Id = await registerWorker('Tester Three', 'tester3@example.test');
    const uncertainId = await registerWorker('Uncertain Owner', 'uncertain@example.test');

    // Verify tester1 & add application + document
    const vRes = await postJson(`${baseUrl}/api/auth/verify-email`, {
      token: lastTokenByEmail.get('tester1@example.test')
    });
    assert.equal(vRes.status, 200);
    const login1 = await postJson(`${baseUrl}/api/auth/login`, {
      email: 'tester1@example.test',
      password: 'Password123!'
    });
    assert.equal(login1.status, 200);
    const tester1Cookie = getCookiePair(login1.setCookies, 'goh_session')!;

    const internalOpp = dbMod.queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE application_method = 'INTERNAL' AND status = 'PUBLISHED' LIMIT 1`
    );
    assert.ok(internalOpp);
    dbMod.runStmt(
      db,
      `INSERT INTO applications (id, opportunity_id, user_id, cover_letter, status, created_at, updated_at)
       VALUES ('app_owner_1', ?, ?, 'Cover letter', 'SUBMITTED', ?, ?)`,
      [internalOpp.id, tester1Id, new Date().toISOString(), new Date().toISOString()]
    );
    dbMod.runStmt(
      db,
      `INSERT INTO application_documents (id, application_id, file_name, file_type, file_size, storage_key, uploaded_at)
       VALUES ('doc_owner_1', 'app_owner_1', 'cv.pdf', 'application/pdf', 999, 'dev/cv.pdf', ?)`,
      [new Date().toISOString()]
    );

    const noEvId = 'usr_22222222-2222-4222-8222-222222222222';
    dbMod.runStmt(
      db,
      `INSERT INTO users (id, email, password_hash, full_name, role, country, email_verified, phone_verified, is_legacy_account, onboarding_status, created_at, updated_at)
       VALUES (?, 'noev@example.test', 'x', 'No EV', 'USER', 'Canada', 0, 0, 0, 'EMAIL_VERIFICATION_PENDING', ?, ?)`,
      [noEvId, new Date().toISOString(), new Date().toISOString()]
    );
    const preBackfillId = 'usr_33333333-3333-4333-8333-333333333333';
    dbMod.runStmt(
      db,
      `INSERT INTO users (id, email, password_hash, full_name, role, country, email_verified, phone_verified, is_legacy_account, onboarding_status, created_at, updated_at)
       VALUES (?, 'preback@example.test', 'x', 'Pre Backfill', 'USER', 'Canada', 0, 0, 0, 'EMAIL_VERIFICATION_PENDING', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
      [preBackfillId]
    );
    dbMod.persistDb();

    // 7. With valid owner key (NO LOGIN) and empty allowlist -> 0 eligible accounts
    const emptyPreview = await postJson(`${baseUrl}/api/dev/test-accounts/preview`, {}, ownerHeaders);
    assert.equal(emptyPreview.status, 200);
    assert.equal((emptyPreview.json.eligibleAccounts as unknown[]).length, 0);

    // Configure allowlist (also include invalid/protected emails to confirm they are still excluded)
    process.env.DEV_TEST_ACCOUNT_EMAILS =
      'tester1@example.test,tester2@example.test,tester3@example.test,noev@example.test,preback@example.test,applicant@globalhub.org,admin@globalhub.org';

    // 8. Valid owner key with NO login cookie previews ALL 3 eligible testing accounts
    const preview = await postJson(`${baseUrl}/api/dev/test-accounts/preview`, {}, ownerHeaders);
    assert.equal(preview.status, 200);
    const eligible = preview.json.eligibleAccounts as Array<{ id: string; totalDependentRows: number }>;
    assert.deepEqual(
      new Set(eligible.map((a) => a.id)),
      new Set([tester1Id, tester2Id, tester3Id])
    );
    assert.ok(eligible.find((a) => a.id === tester1Id)!.totalDependentRows >= 6);

    // 9. Wrong confirmation phrase -> 400
    assert.equal(
      (
        await postJson(
          `${baseUrl}/api/dev/test-accounts/delete-all`,
          { accountIds: [tester1Id], confirmation: 'YES' },
          ownerHeaders
        )
      ).status,
      400
    );

    // 10. Forced mid-batch rollback leaves ALL accounts & dependent rows untouched
    const ownerCaller = { id: 'dev_owner', email: 'dev-owner@local', role: 'ADMIN' as const, authType: 'dev_reset_secret' as const };
    let hookCalls = 0;
    assert.throws(() => {
      resetMod.deleteAllConfirmedTestAccounts(
        db,
        ownerCaller,
        [tester1Id, tester2Id],
        process.env,
        undefined,
        () => {
          hookCalls += 1;
          if (hookCalls === 2) throw new Error('Simulated failure');
        }
      );
    }, /Simulated failure/);
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester1Id]));
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester2Id]));
    assert.ok(dbMod.queryOne(db, `SELECT id FROM applications WHERE id = 'app_owner_1'`));

    // 11. Mixing an unallowlisted ID aborts entire transaction -> 409
    const mixed = await postJson(
      `${baseUrl}/api/dev/test-accounts/delete-all`,
      { accountIds: [tester1Id, uncertainId], confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE },
      ownerHeaders
    );
    assert.equal(mixed.status, 409);
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester1Id]));

    // 12. Valid owner key with NO login cookie deletes tester2 & tester3 atomically
    const delTwo = await postJson(
      `${baseUrl}/api/dev/test-accounts/delete-all`,
      { accountIds: [tester2Id, tester3Id], confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE },
      ownerHeaders
    );
    assert.equal(delTwo.status, 200);
    assert.equal(delTwo.json.deletedSelf, false);
    assert.equal(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester2Id]), null);
    assert.equal(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester3Id]), null);

    // 13. Valid owner key WITH tester1's session cookie deletes tester1, cascades docs/apps, and clears cookie
    const delSelf = await postJson(
      `${baseUrl}/api/dev/test-accounts/delete-all`,
      { accountIds: [tester1Id], confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE },
      { ...ownerHeaders, Cookie: tester1Cookie }
    );
    assert.equal(delSelf.status, 200);
    assert.equal(delSelf.json.deletedSelf, true);
    const clearedSession = getSetCookieHeader(delSelf.setCookies, 'goh_session');
    assert.ok(clearedSession && /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(clearedSession));
    assert.equal(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [tester1Id]), null);
    assert.equal(dbMod.queryOne(db, `SELECT id FROM applications WHERE id = 'app_owner_1'`), null);
    assert.equal(dbMod.queryOne(db, `SELECT id FROM application_documents WHERE id = 'doc_owner_1'`), null);

    // 14. All 6 protected accounts + 3 excluded non-legacy accounts remain intact, 0 FK violations
    for (const sid of [
      'usr_applicant_1',
      'usr_applicant_2',
      'usr_company_1',
      'usr_company_2',
      'usr_admin_1',
      'usr_superadmin_1',
      uncertainId,
      noEvId,
      preBackfillId
    ]) {
      assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [sid]), `${sid} must survive`);
    }
    assert.equal(dbMod.queryAll(db, `PRAGMA foreign_key_check`).length, 0);

    console.log('ALL DEV OWNER-KEY RESET TESTS PASSED: 14 isolated security & integrity scenarios verified.');
  } finally {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    if (prodServer) await new Promise<void>((r) => prodServer!.close(() => r()));
    process.env.NODE_ENV = origNodeEnv;
    if (origAllowlist === undefined) delete process.env.DEV_TEST_ACCOUNT_EMAILS;
    else process.env.DEV_TEST_ACCOUNT_EMAILS = origAllowlist;
    if (origEnabled === undefined) delete process.env.DEV_TEST_RESET_ENABLED;
    else process.env.DEV_TEST_RESET_ENABLED = origEnabled;
    if (origSecret === undefined) delete process.env.DEV_TEST_RESET_SECRET;
    else process.env.DEV_TEST_RESET_SECRET = origSecret;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('Dev owner-key test suite failed:', err);
  process.exit(1);
});
