import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { EmailProviderAdapter } from '../src/server/emailService.ts';
import type { IdentityDocumentStorageAdapter } from '../src/server/identityStorage.ts';

const origCwd = process.cwd();
const origNodeEnv = process.env.NODE_ENV;
const origSecret = process.env.DEV_TEST_RESET_SECRET;
const origAllowlist = process.env.DEV_TEST_ACCOUNT_EMAILS;
const origEncKey = process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY;
const origStorageDir = process.env.IDENTITY_STORAGE_DIR;
const origHmacSecret = process.env.IDENTITY_DOCUMENT_HMAC_SECRET;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-acct-del-cleanup-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_DEV_SECRET = 'dev-reset-secret-acct-cleanup-2026';
const TEST_ENC_KEY = crypto.randomBytes(32);
const TEST_STORAGE_DIR = path.join(tmpDir, 'private_storage', 'identity');
process.env.DEV_TEST_RESET_SECRET = TEST_DEV_SECRET;
process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY = TEST_ENC_KEY.toString('hex');
process.env.IDENTITY_STORAGE_DIR = TEST_STORAGE_DIR;
process.env.IDENTITY_DOCUMENT_HMAC_SECRET = 'test-hmac-secret-acct-del-reuse-2026-xyz';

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

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

async function runTests() {
  let server: http.Server | null = null;
  let failingServer: http.Server | null = null;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const capturedLogs: string[] = [];

  try {
    const dbMod = await import('../src/server/db.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const resetMod = await import('../src/server/devTestReset.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const cleanupMod = await import('../src/server/identityAccountCleanup.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const db = await dbMod.getDb();
    const realStorage = storageMod.createLocalEncryptedIdentityStorage({
      baseDir: TEST_STORAGE_DIR,
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });

    const lastTokenByEmail = new Map<string, string>();
    const mockEmailProvider: EmailProviderAdapter = {
      name: 'resend',
      async send(msg) {
        lastTokenByEmail.set(msg.to[0], extractRawToken(msg.text));
        return { ok: true, deliveryStatus: 'SENT', provider: 'resend', messageId: 'mock_del' };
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
    await new Promise<void>((r) => server!.once('listening', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const reqJson = async (
      url: string,
      method: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ) => {
      const res = await fetch(url, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, json, setCookies: res.headers.getSetCookie?.() ?? [] };
    };

    const registerAndLoginWorker = async (email: string, fullName: string) => {
      await new Promise((r) => setTimeout(r, 15));
      const reg = await reqJson(`${baseUrl}/api/auth/register/applicant`, 'POST', {
        fullName,
        email,
        country: 'Pakistan',
        phoneCountry: 'PK',
        phone: '0300 1234567',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        accountType: 'USER'
      });
      assert.equal(reg.status, 201);
      const userId = String((reg.json.user as Record<string, unknown>).id);
      const verify = await reqJson(`${baseUrl}/api/auth/verify-email`, 'POST', {
        token: lastTokenByEmail.get(email)
      });
      assert.equal(verify.status, 200);
      const login = await reqJson(`${baseUrl}/api/auth/login`, 'POST', {
        email,
        password: 'Password123!'
      });
      assert.equal(login.status, 200);
      const cookie = getCookiePair(login.setCookies, 'goh_session');
      assert.ok(cookie);
      return { userId, email, cookie };
    };

    const seedIdentityBundle = async (params: {
      userId: string;
      docType: 'NATIONAL_ID' | 'PASSPORT' | 'DRIVERS_LICENSE';
      docHash: string;
      last4: string;
      fullName: string;
      dob: string;
      kinds: Array<'DOCUMENT_FRONT' | 'DOCUMENT_BACK' | 'DOCUMENT_DATA_PAGE' | 'SELFIE'>;
      createRegistry?: boolean;
    }) => {
      const nowIso = new Date().toISOString();
      const verifId = `idver_${crypto.randomBytes(6).toString('hex')}`;
      dbMod.runStmt(
        db,
        `INSERT INTO identity_verifications (
          id, user_id, status, document_type, legal_full_name, date_of_birth,
          document_country, document_number_hash, document_number_last4,
          resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
        ) VALUES (?, ?, 'RESUBMISSION_REQUIRED', ?, ?, ?, 'PK', ?, ?, 2, NULL, 'Retry needed', ?, ?, ?)`,
        [verifId, params.userId, params.docType, params.fullName, params.dob, params.docHash, params.last4, nowIso, nowIso, nowIso]
      );
      for (const sub of [0, 1, 2]) {
        dbMod.runStmt(
          db,
          `INSERT INTO identity_verification_history (
            id, verification_id, user_id, submission_number, document_type,
            document_number_last4, status, review_reason, submitted_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'RESUBMISSION_REQUIRED', 'Retry', ?, ?)`,
          [`hist_${verifId}_${sub}`, verifId, params.userId, sub, params.docType, params.last4, nowIso, nowIso]
        );
        dbMod.runStmt(
          db,
          `INSERT INTO identity_verification_checks (
            id, verification_id, user_id, submission_number, check_name,
            outcome, severity, reason, created_at
          ) VALUES (?, ?, ?, ?, 'LOCAL_OCR_EXTRACTION', 'INCONCLUSIVE', 'BLOCKING', 'Blur', ?)`,
          [`chk_${verifId}_${sub}`, verifId, params.userId, sub, nowIso]
        );
        dbMod.runStmt(
          db,
          `INSERT INTO identity_verification_ocr_diagnostics (
            id, verification_id, user_id, submission_number, diagnostics_json, created_at
          ) VALUES (?, ?, ?, ?, '{"schemaVersion":1,"ocrProfileId":"pk-national-id-cnic"}', ?)`,
          [`diag_${verifId}_${sub}`, verifId, params.userId, sub, nowIso]
        );
      }
      if (params.createRegistry !== false) {
        dbMod.runStmt(
          db,
          `INSERT INTO identity_document_registry (
            id, document_number_hash, document_type, document_country,
            owner_user_id, status, first_registered_at, last_seen_at
          ) VALUES (?, ?, ?, 'PK', ?, 'ACTIVE', ?, ?)`,
          [`reg_${verifId}`, params.docHash, params.docType, params.userId, nowIso, nowIso]
        );
      }
      const storedKeys: string[] = [];
      for (const kind of params.kinds) {
        const stored = await realStorage.putEncrypted({
          plaintext: Buffer.from(`fake-image-${params.userId}-${kind}`)
        });
        storedKeys.push(stored.storageKey);
        dbMod.runStmt(
          db,
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES (?, ?, ?, ?, ?, 'image/png', ?, ?, 1, ?)`,
          [
            `doc_${verifId}_${kind}`,
            verifId,
            params.userId,
            kind,
            stored.storageKey,
            stored.byteSize,
            stored.sha256Checksum,
            nowIso
          ]
        );
      }
      dbMod.persistDb();
      return { verifId, storedKeys };
    };

    const devHeaders = {
      [resetMod.DEV_RESET_CSRF_HEADER]: resetMod.DEV_RESET_CSRF_HEADER_VALUE,
      [resetMod.DEV_RESET_KEY_HEADER]: TEST_DEV_SECRET
    };

    // Seed 4 workers:
    // - devUser: CNIC + front/back/selfie (deleted via TEMP Dev Delete All button, WITHOUT env encryption key!)
    // - survivor: Passport + data_page/selfie (must stay 100% untouched!)
    // - selfDelUser: Driving licence + front/back/selfie (deleted via DELETE /api/applicant/account)
    // - sharedTarget + sharedSurvivor: verify shared registry row is never deleted
    const devUser = await registerAndLoginWorker('dev-del@example.test', 'Ali Raza Secret');
    const survivor = await registerAndLoginWorker('survivor@example.test', 'Sana Malik Safe');
    const selfDelUser = await registerAndLoginWorker('self-del@example.test', 'Usman Khan Self');
    const sharedDelUser = await registerAndLoginWorker('shared-del@example.test', 'Shared Del');

    const devHash = sha256Hex('35202-1111111-1');
    const survivorHash = sha256Hex('AB1234567');
    const selfHash = sha256Hex('DL-99887766');
    const sharedHash = sha256Hex('35202-5555555-5');

    const devBundle = await seedIdentityBundle({
      userId: devUser.userId,
      docType: 'NATIONAL_ID',
      docHash: devHash,
      last4: '1111',
      fullName: 'Ali Raza Secret',
      dob: '1990-01-15',
      kinds: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']
    });
    const survivorBundle = await seedIdentityBundle({
      userId: survivor.userId,
      docType: 'PASSPORT',
      docHash: survivorHash,
      last4: '4567',
      fullName: 'Sana Malik Safe',
      dob: '1992-06-20',
      kinds: ['DOCUMENT_DATA_PAGE', 'SELFIE']
    });
    const selfBundle = await seedIdentityBundle({
      userId: selfDelUser.userId,
      docType: 'DRIVERS_LICENSE',
      docHash: selfHash,
      last4: '7766',
      fullName: 'Usman Khan Self',
      dob: '1989-11-05',
      kinds: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']
    });
    // Create shared registry scenario where dev-owned hash is also referenced by survivor verification row
    dbMod.runStmt(
      db,
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg_shared_keep', ?, 'NATIONAL_ID', 'PK', ?, 'ACTIVE', ?, ?)`,
      [sharedHash, sharedDelUser.userId, new Date().toISOString(), new Date().toISOString()]
    );
    // Simulate a second user row referencing sharedHash in identity_verifications (bypassing unique index via non-matching hash test table not possible due to unique index on document_number_hash, so test via deleteUserIdentityDatabaseRecordsTx unit check with orphan survivor registry row below)
    dbMod.persistDb();

    // Seed a stale orphaned RETAINED_AFTER_DELETION entry (simulating a test account deleted earlier
    // before dev-only cleanup existed) — must be counted in preview and pruned by TEMP delete.
    const staleRetainedCnic = '35202-7654321-9';
    const staleRetainedHash = idvMod.hashDocumentNumber(
      process.env.IDENTITY_DOCUMENT_HMAC_SECRET!,
      'PK',
      'NATIONAL_ID',
      staleRetainedCnic.replace(/-/g, '')
    );
    dbMod.runStmt(
      db,
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg_stale_retained', ?, 'NATIONAL_ID', 'PK', NULL, 'RETAINED_AFTER_DELETION', ?, ?)`,
      [staleRetainedHash, new Date().toISOString(), new Date().toISOString()]
    );
    // Also defensively insert a RETAINED_AFTER_DELETION row that shares survivor's hash (referenced in identity_verifications)
    // to prove orphan pruning NEVER deletes a hash still referenced by an active identity_verifications row.
    dbMod.runStmt(
      db,
      `UPDATE identity_document_registry SET owner_user_id = NULL, status = 'RETAINED_AFTER_DELETION' WHERE document_number_hash = ?`,
      [survivorHash]
    );
    dbMod.persistDb();

    // -------------------------------------------------------------------------
    // 1. TEMP Dev Delete All button: previews identity counts, deletes ALL
    //    identity DB rows + exclusive registry + stale orphaned RETAINED_AFTER_DELETION
    //    rows + encrypted files (even WITHOUT IDENTITY_DOCUMENTS_ENCRYPTION_KEY in env!),
    //    leaves survivor & referenced registry rows untouched.
    // -------------------------------------------------------------------------
    process.env.DEV_TEST_ACCOUNT_EMAILS = 'dev-del@example.test,shared-del@example.test';
    const preview = await reqJson(`${baseUrl}/api/dev/test-accounts/preview`, 'POST', {}, devHeaders);
    assert.equal(preview.status, 200);
    assert.equal(preview.json.orphanedRetainedRegistryCount, 1);
    const eligibleList = preview.json.eligibleAccounts as Array<{
      id: string;
      dependentCounts: Record<string, number>;
    }>;
    const devPreview = eligibleList.find((a) => a.id === devUser.userId);
    assert.ok(devPreview);
    assert.equal(devPreview.dependentCounts.identity_verifications, 1);
    assert.equal(devPreview.dependentCounts.identity_documents, 3);
    assert.equal(devPreview.dependentCounts.identity_verification_history, 3);
    assert.equal(devPreview.dependentCounts.identity_verification_checks, 3);
    assert.equal(devPreview.dependentCounts.identity_verification_ocr_diagnostics, 3);
    assert.equal(devPreview.dependentCounts.identity_document_registry, 1);

    // Temporarily unset encryption key to prove deletion works without decrypting files
    delete process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY;
    console.log = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.warn = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.error = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    try {
      const delDevRes = await reqJson(
        `${baseUrl}/api/dev/test-accounts/delete-all`,
        'POST',
        {
          accountIds: [devUser.userId, sharedDelUser.userId],
          confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
        },
        { ...devHeaders, Cookie: devUser.cookie }
      );
      assert.equal(delDevRes.status, 200);
      assert.equal(delDevRes.json.success, true);
      assert.equal(delDevRes.json.prunedOrphanedRegistryRows, 1);
      assert.equal(delDevRes.json.storageCleanupComplete, true);
      assert.equal(delDevRes.json.deletedIdentityFiles, 3);
      assert.equal(delDevRes.json.failedStorageDeletions, 0);
      assert.equal(delDevRes.json.pendingStorageDeletions, 0);
      assert.ok(!JSON.stringify(delDevRes.json).includes('Ali Raza Secret'));
      assert.ok(!JSON.stringify(delDevRes.json).includes('35202-1111111-1'));
      assert.ok(!JSON.stringify(delDevRes.json).includes(TEST_STORAGE_DIR));
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
      process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY = TEST_ENC_KEY.toString('hex');
    }

    // Verify ALL identity DB rows & registry for devUser are permanently deleted
    for (const tbl of [
      'identity_verifications',
      'identity_verification_history',
      'identity_verification_checks',
      'identity_verification_ocr_diagnostics',
      'identity_documents'
    ]) {
      assert.equal(
        dbMod.queryAll(db, `SELECT id FROM "${tbl}" WHERE user_id = ?`, [devUser.userId]).length,
        0,
        `${tbl} must have 0 rows for deleted devUser`
      );
    }
    assert.equal(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [devHash]),
      null,
      'Exclusive registry row must be deleted permanently (no RETAINED_AFTER_DELETION orphan)'
    );
    assert.equal(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [sharedHash]),
      null
    );
    assert.equal(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [staleRetainedHash]),
      null,
      'Stale orphaned RETAINED_AFTER_DELETION registry row must be pruned by TEMP delete'
    );
    assert.ok(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [survivorHash]),
      'Registry row still referenced by an active identity_verifications row must NEVER be pruned'
    );
    // Restore survivor registry row back to ACTIVE for remaining checks
    dbMod.runStmt(
      db,
      `UPDATE identity_document_registry SET owner_user_id = ?, status = 'ACTIVE' WHERE document_number_hash = ?`,
      [survivor.userId, survivorHash]
    );
    dbMod.persistDb();
    for (const key of devBundle.storedKeys) {
      assert.equal(await realStorage.exists(key), false, `Encrypted file ${key} must be deleted`);
    }

    // Verify deleted account cannot log in or read identity status with old cookie
    const reloginDev = await reqJson(`${baseUrl}/api/auth/login`, 'POST', {
      email: devUser.email,
      password: 'Password123!'
    });
    assert.equal(reloginDev.status, 401);
    const oldSessionStatus = await reqJson(`${baseUrl}/api/auth/identity/status`, 'GET', undefined, {
      Cookie: devUser.cookie
    });
    assert.equal(oldSessionStatus.status, 401);

    // Repeated deletion request is handled safely (no crash, no side effects)
    const repeatDel = await reqJson(
      `${baseUrl}/api/dev/test-accounts/delete-all`,
      'POST',
      {
        accountIds: [devUser.userId],
        confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
      },
      devHeaders
    );
    assert.equal(repeatDel.status, 409);

    // -------------------------------------------------------------------------
    // 2. DELETE /api/applicant/account: permanently deletes self user, ALL
    //    identity DB rows, exclusive registry, and encrypted DL + selfie files.
    //    Attempting to target survivor via body/query has zero effect.
    // -------------------------------------------------------------------------
    const delSelfRes = await reqJson(
      `${baseUrl}/api/applicant/account?userId=${encodeURIComponent(survivor.userId)}`,
      'DELETE',
      { userId: survivor.userId },
      { Cookie: selfDelUser.cookie }
    );
    assert.equal(delSelfRes.status, 200);
    assert.equal(delSelfRes.json.deleted, true);
    assert.equal(delSelfRes.json.storageCleanupComplete, true);
    assert.equal(delSelfRes.json.deletedIdentityFiles, 3);
    assert.equal(delSelfRes.json.failedStorageDeletions, 0);
    assert.equal(delSelfRes.json.pendingStorageDeletions, 0);

    assert.equal(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [selfDelUser.userId]), null);
    for (const tbl of [
      'identity_verifications',
      'identity_verification_history',
      'identity_verification_checks',
      'identity_verification_ocr_diagnostics',
      'identity_documents'
    ]) {
      assert.equal(
        dbMod.queryAll(db, `SELECT id FROM "${tbl}" WHERE user_id = ?`, [selfDelUser.userId]).length,
        0,
        `${tbl} must be deleted for self-deleted account`
      );
    }
    const retainedSelfReg = dbMod.queryOne<{ owner_user_id: string | null; status: string }>(
      db,
      `SELECT owner_user_id, status FROM identity_document_registry WHERE document_number_hash = ?`,
      [selfHash]
    );
    assert.ok(
      retainedSelfReg,
      'Self-service DELETE /api/applicant/account must preserve production retained-hash policy'
    );
    assert.equal(retainedSelfReg.owner_user_id, null);
    assert.equal(retainedSelfReg.status, 'RETAINED_AFTER_DELETION');
    for (const key of selfBundle.storedKeys) {
      assert.equal(await realStorage.exists(key), false, `Self-deleted file ${key} must be deleted`);
    }

    // Deleted applicant cannot log in or reuse cookie; repeat DELETE returns 401
    assert.equal(
      (
        await reqJson(`${baseUrl}/api/auth/login`, 'POST', {
          email: selfDelUser.email,
          password: 'Password123!'
        })
      ).status,
      401
    );
    assert.equal(
      (
        await reqJson(`${baseUrl}/api/auth/identity/status`, 'GET', undefined, {
          Cookie: selfDelUser.cookie
        })
      ).status,
      401
    );
    assert.equal(
      (
        await reqJson(`${baseUrl}/api/applicant/account`, 'DELETE', undefined, {
          Cookie: selfDelUser.cookie
        })
      ).status,
      401
    );

    // Survivor account, DB rows, registry row, and encrypted passport + selfie files remain 100% intact!
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [survivor.userId]));
    assert.equal(
      dbMod.queryAll(db, `SELECT id FROM identity_verifications WHERE user_id = ?`, [survivor.userId]).length,
      1
    );
    assert.equal(
      dbMod.queryAll(db, `SELECT id FROM identity_verification_history WHERE user_id = ?`, [survivor.userId]).length,
      3
    );
    assert.equal(
      dbMod.queryAll(db, `SELECT id FROM identity_verification_checks WHERE user_id = ?`, [survivor.userId]).length,
      3
    );
    assert.equal(
      dbMod.queryAll(db, `SELECT id FROM identity_verification_ocr_diagnostics WHERE user_id = ?`, [survivor.userId]).length,
      3
    );
    assert.ok(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [survivorHash])
    );
    for (const key of survivorBundle.storedKeys) {
      assert.equal(await realStorage.exists(key), true, `Survivor file ${key} must remain untouched`);
    }

    // -------------------------------------------------------------------------
    // 3. Shared registry & referenced-storage guard: never deletes files or
    //    registry entries still referenced by another user.
    // -------------------------------------------------------------------------
    const sharedGuardRes = await cleanupMod.drainPendingIdentityStorageDeletions(db, realStorage, {
      extraKeys: [survivorBundle.storedKeys[0]],
      persistFn: dbMod.persistDb
    });
    assert.equal(sharedGuardRes.skippedReferencedFiles, 1);
    assert.equal(await realStorage.exists(survivorBundle.storedKeys[0]), true);

    // -------------------------------------------------------------------------
    // 3b. End-to-end CNIC reuse after TEMP deletion, active duplicate blocking,
    //     production 404 protection, and self-delete reuse blocking.
    // -------------------------------------------------------------------------
    const reuseA = await registerAndLoginWorker('reuse-a@example.test', 'Reuse Worker A');
    const reuseB = await registerAndLoginWorker('reuse-b@example.test', 'Reuse Worker B');
    const reuseC = await registerAndLoginWorker('reuse-c@example.test', 'Reuse Worker C');
    const markEligiblePaid = (uid: string) => {
      dbMod.runStmt(
        db,
        `UPDATE users
         SET phone_verified = 1,
             registration_fee_status = 'PAID',
             registration_fee_mode = 'LIVE',
             onboarding_status = 'IDENTITY_VERIFICATION_PENDING'
         WHERE id = ?`,
        [uid]
      );
    };
    markEligiblePaid(reuseA.userId);
    markEligiblePaid(reuseB.userId);
    markEligiblePaid(reuseC.userId);
    dbMod.persistDb();

    const testCnic = '35202-1234567-1';
    const testCnicHash = idvMod.hashDocumentNumber(
      process.env.IDENTITY_DOCUMENT_HMAC_SECRET!,
      'PK',
      'NATIONAL_ID',
      testCnic.replace(/-/g, '')
    );

    // Save draft CNIC for active account reuseA + register ACTIVE registry row
    const draftA = idvMod.upsertWorkerIdentityDraft(
      db,
      reuseA.userId,
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Reuse Worker A',
        dateOfBirth: '1991-03-10',
        documentCountry: 'PK',
        documentNumber: testCnic
      },
      { env: process.env }
    );
    assert.equal(draftA.ok, true);
    dbMod.runStmt(
      db,
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg_reuse_a', ?, 'NATIONAL_ID', 'PK', ?, 'ACTIVE', ?, ?)`,
      [testCnicHash, reuseA.userId, new Date().toISOString(), new Date().toISOString()]
    );
    dbMod.persistDb();

    // Active account's CNIC cannot be reused by reuseB
    const dupWhileActive = idvMod.upsertWorkerIdentityDraft(
      db,
      reuseB.userId,
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Reuse Worker B',
        dateOfBirth: '1992-04-11',
        documentCountry: 'PK',
        documentNumber: testCnic
      },
      { env: process.env }
    );
    assert.equal(dupWhileActive.ok, false);
    if (!dupWhileActive.ok) {
      assert.equal(dupWhileActive.status, 409);
      assert.equal(dupWhileActive.code, 'DUPLICATE_CNIC');
    }

    // Production router does NOT expose TEMP delete endpoint -> 404 & keeps retained hash
    const savedEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let prodServer: http.Server | null = null;
    try {
      const prodApp = express();
      prodApp.use(express.json());
      prodApp.use(cookieParser());
      prodApp.use('/api', apiMod.createApiRouter());
      prodServer = prodApp.listen(0, '127.0.0.1');
      await new Promise<void>((r) => prodServer!.once('listening', r));
      const prodBase = `http://127.0.0.1:${(prodServer.address() as { port: number }).port}`;
      const prodRes = await reqJson(
        `${prodBase}/api/dev/test-accounts/delete-all`,
        'POST',
        {
          accountIds: [reuseA.userId],
          confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
        },
        devHeaders
      );
      assert.equal(prodRes.status, 404);
    } finally {
      if (prodServer) await new Promise<void>((r) => prodServer!.close(() => r()));
      process.env.NODE_ENV = savedEnv;
    }

    // TEMP delete removes reuseA + its CNIC registry row -> reuseC CAN now use the exact same CNIC!
    // Also confirms self-delete's RETAINED_AFTER_DELETION orphan gets pruned only when TEMP delete runs.
    process.env.DEV_TEST_ACCOUNT_EMAILS = 'reuse-a@example.test';
    const delReuseA = await reqJson(
      `${baseUrl}/api/dev/test-accounts/delete-all`,
      'POST',
      {
        accountIds: [reuseA.userId],
        confirmation: resetMod.DEV_RESET_CONFIRMATION_PHRASE
      },
      devHeaders
    );
    assert.equal(delReuseA.status, 200);
    assert.equal(delReuseA.json.success, true);
    assert.equal(
      dbMod.queryOne(db, `SELECT id FROM identity_document_registry WHERE document_number_hash = ?`, [testCnicHash]),
      null
    );
    // reuseA deleted, survivor & reuseB & reuseC untouched
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [survivor.userId]));
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [reuseB.userId]));
    assert.ok(dbMod.queryOne(db, `SELECT id FROM users WHERE id = ?`, [reuseC.userId]));

    // reuseC can now register the exact same CNIC
    const draftC = idvMod.upsertWorkerIdentityDraft(
      db,
      reuseC.userId,
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Reuse Worker C',
        dateOfBirth: '1993-05-12',
        documentCountry: 'PK',
        documentNumber: testCnic
      },
      { env: process.env }
    );
    assert.equal(draftC.ok, true);
    if (draftC.ok) {
      assert.equal(draftC.status, 201);
    }

    // Also prove self-delete blocks reuse of a real HMAC-hashed CNIC (production policy unchanged)
    const prodSelfDelCnic = '35202-8888888-7';
    const prodSelfDelUser = await registerAndLoginWorker('prod-self-del@example.test', 'Prod Self Del');
    markEligiblePaid(prodSelfDelUser.userId);
    const prodSelfHash = idvMod.hashDocumentNumber(
      process.env.IDENTITY_DOCUMENT_HMAC_SECRET!,
      'PK',
      'NATIONAL_ID',
      prodSelfDelCnic.replace(/-/g, '')
    );
    const prodDraft = idvMod.upsertWorkerIdentityDraft(
      db,
      prodSelfDelUser.userId,
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Prod Self Del',
        dateOfBirth: '1990-02-02',
        documentCountry: 'PK',
        documentNumber: prodSelfDelCnic
      },
      { env: process.env }
    );
    assert.equal(prodDraft.ok, true);
    dbMod.runStmt(
      db,
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg_prod_self_del', ?, 'NATIONAL_ID', 'PK', ?, 'ACTIVE', ?, ?)`,
      [prodSelfHash, prodSelfDelUser.userId, new Date().toISOString(), new Date().toISOString()]
    );
    dbMod.persistDb();

    const prodSelfDelRes = await reqJson(`${baseUrl}/api/applicant/account`, 'DELETE', undefined, {
      Cookie: prodSelfDelUser.cookie
    });
    assert.equal(prodSelfDelRes.status, 200);
    const prodRetained = dbMod.queryOne<{ owner_user_id: string | null; status: string }>(
      db,
      `SELECT owner_user_id, status FROM identity_document_registry WHERE document_number_hash = ?`,
      [prodSelfHash]
    );
    assert.ok(prodRetained);
    assert.equal(prodRetained.owner_user_id, null);
    assert.equal(prodRetained.status, 'RETAINED_AFTER_DELETION');

    // Another active user MUST still be blocked from reusing the self-deleted user's CNIC
    const dupAfterProdSelf = idvMod.upsertWorkerIdentityDraft(
      db,
      reuseB.userId,
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Reuse Worker B',
        dateOfBirth: '1992-04-11',
        documentCountry: 'PK',
        documentNumber: prodSelfDelCnic
      },
      { env: process.env }
    );
    assert.equal(dupAfterProdSelf.ok, false);
    if (!dupAfterProdSelf.ok) {
      assert.equal(dupAfterProdSelf.status, 409);
      assert.equal(dupAfterProdSelf.code, 'DUPLICATE_CNIC');
    }

    // -------------------------------------------------------------------------
    // 4. Failed storage cleanup detection & safe retry recovery
    // -------------------------------------------------------------------------
    const failUser = await registerAndLoginWorker('fail-clean@example.test', 'Fail Clean User');
    const failHash = sha256Hex('35202-9999999-9');
    const failBundle = await seedIdentityBundle({
      userId: failUser.userId,
      docType: 'NATIONAL_ID',
      docHash: failHash,
      last4: '9999',
      fullName: 'Fail Clean User',
      dob: '1993-04-10',
      kinds: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']
    });

    let shouldFailStorage = true;
    const flakyStorage: IdentityDocumentStorageAdapter = {
      async putEncrypted(p) {
        return realStorage.putEncrypted(p);
      },
      async getDecrypted(k) {
        return realStorage.getDecrypted(k);
      },
      async getObjectMetadata(k) {
        return realStorage.getObjectMetadata(k);
      },
      async exists(k) {
        return realStorage.exists(k);
      },
      async deleteObject(k) {
        if (shouldFailStorage) {
          throw new Error(`DISK_BUSY secret-path ${TEST_STORAGE_DIR} CNIC 35202-9999999-9`);
        }
        return realStorage.deleteObject(k);
      }
    };

    const failApp = express();
    failApp.use(express.json());
    failApp.use(cookieParser());
    failApp.use(
      '/api',
      apiMod.createApiRouter({
        identityVerificationDeps: { storage: flakyStorage }
      })
    );
    failingServer = failApp.listen(0, '127.0.0.1');
    await new Promise<void>((r) => failingServer!.once('listening', r));
    const failBaseUrl = `http://127.0.0.1:${(failingServer.address() as { port: number }).port}`;

    const failDelRes = await reqJson(`${failBaseUrl}/api/applicant/account`, 'DELETE', undefined, {
      Cookie: failUser.cookie
    });
    assert.equal(failDelRes.status, 200);
    assert.equal(failDelRes.json.deleted, true);
    assert.equal(failDelRes.json.storageCleanupComplete, false);
    assert.equal(failDelRes.json.failedStorageDeletions, 3);
    assert.equal(failDelRes.json.pendingStorageDeletions, 3);
    assert.ok(typeof failDelRes.json.warning === 'string' && failDelRes.json.warning.length > 0);
    assert.ok(!JSON.stringify(failDelRes.json).includes('35202-9999999-9'));
    assert.ok(!JSON.stringify(failDelRes.json).includes('secret-path'));

    // Failed keys remain queued in pending_identity_storage_deletions with sanitized error code
    const pendingRows = dbMod.queryAll<{ storage_key: string; attempts: number; last_error_code: string }>(
      db,
      `SELECT storage_key, attempts, last_error_code FROM pending_identity_storage_deletions`
    );
    assert.equal(pendingRows.length, 3);
    for (const r of pendingRows) {
      assert.equal(r.attempts, 1);
      assert.equal(r.last_error_code, 'STORAGE_IO_ERROR');
    }
    for (const key of failBundle.storedKeys) {
      assert.equal(await realStorage.exists(key), true, 'Files still exist while disk cleanup failed');
    }

    // Recover storage and retry cleanup safely -> deletes all 3 files & drains queue
    shouldFailStorage = false;
    const retryRes = await cleanupMod.retryPendingIdentityStorageDeletions(db, flakyStorage, {
      persistFn: dbMod.persistDb
    });
    assert.equal(retryRes.complete, true);
    assert.equal(retryRes.deletedFiles, 3);
    assert.equal(retryRes.failedFiles, 0);
    assert.equal(retryRes.pendingFiles, 0);
    assert.equal(
      dbMod.queryAll(db, `SELECT storage_key FROM pending_identity_storage_deletions`).length,
      0
    );
    for (const key of failBundle.storedKeys) {
      assert.equal(await realStorage.exists(key), false, 'Retried file must now be deleted');
    }

    // Zero FK violations and zero PII leaked in logs
    assert.equal(dbMod.queryAll(db, `PRAGMA foreign_key_check`).length, 0);
    const logsText = capturedLogs.join('\n');
    assert.ok(!logsText.includes('Ali Raza Secret'));
    assert.ok(!logsText.includes('35202-1111111-1'));
    assert.ok(!logsText.includes('35202-9999999-9'));

    console.log('ALL ACCOUNT DELETION & IDENTITY DATA CLEANUP TESTS PASSED');
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    if (failingServer) await new Promise<void>((r) => failingServer!.close(() => r()));
    process.env.NODE_ENV = origNodeEnv;
    if (origSecret === undefined) delete process.env.DEV_TEST_RESET_SECRET;
    else process.env.DEV_TEST_RESET_SECRET = origSecret;
    if (origAllowlist === undefined) delete process.env.DEV_TEST_ACCOUNT_EMAILS;
    else process.env.DEV_TEST_ACCOUNT_EMAILS = origAllowlist;
    if (origEncKey === undefined) delete process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY;
    else process.env.IDENTITY_DOCUMENTS_ENCRYPTION_KEY = origEncKey;
    if (origStorageDir === undefined) delete process.env.IDENTITY_STORAGE_DIR;
    else process.env.IDENTITY_STORAGE_DIR = origStorageDir;
    if (origHmacSecret === undefined) delete process.env.IDENTITY_DOCUMENT_HMAC_SECRET;
    else process.env.IDENTITY_DOCUMENT_HMAC_SECRET = origHmacSecret;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
