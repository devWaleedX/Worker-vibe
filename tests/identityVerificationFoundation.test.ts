import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {
  IDENTITY_MAX_RESUBMISSIONS,
  ONBOARDING_DEADLINE_DAYS,
  ONBOARDING_DEADLINE_MS,
  buildOnboardingDeadlineInfo,
  canResubmitIdentityVerification,
  computeOnboardingDeadlineIso,
  isRegistrationFeePaid,
  requiresDocumentBackImage,
  type AuthUser,
  type IdentityDocument,
  type IdentityDocumentKind,
  type IdentityDocumentType,
  type IdentitySubmissionHistoryEntry,
  type IdentityVerification,
  type IdentityVerificationStatus
} from '../src/shared/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-identity-foundation-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

function assertThrowsDb(fn: () => void, message: string): void {
  assert.throws(
    fn,
    (err: unknown) => {
      assert.ok(err instanceof Error, `${message} (expected Error)`);
      return true;
    },
    message
  );
}

function hmacHex(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function runTests() {
  try {
    // 1. Shared constants, types, and pure helper invariants
    assert.equal(IDENTITY_MAX_RESUBMISSIONS, null);
    assert.equal(ONBOARDING_DEADLINE_DAYS, 30);
    assert.equal(ONBOARDING_DEADLINE_MS, 30 * 24 * 60 * 60 * 1000);

    assert.equal(requiresDocumentBackImage('NATIONAL_ID'), true);
    assert.equal(requiresDocumentBackImage('DRIVERS_LICENSE'), true);
    assert.equal(requiresDocumentBackImage('PASSPORT'), false);

    // Resubmission helper rules: APPROVED can never be resubmitted; no upper attempt cap
    assert.equal(canResubmitIdentityVerification('APPROVED', 0), false);
    assert.equal(canResubmitIdentityVerification('APPROVED', 2), false);
    assert.equal(canResubmitIdentityVerification('NOT_STARTED', 0), false);
    assert.equal(canResubmitIdentityVerification('PENDING_REVIEW', 0), false);
    for (let count = 0; count <= 10; count++) {
      assert.equal(canResubmitIdentityVerification('REJECTED', count), true);
      assert.equal(canResubmitIdentityVerification('RESUBMISSION_REQUIRED', count), true);
    }
    assert.equal(canResubmitIdentityVerification('REJECTED', -1), false);

    // 30-day deadline calculation & DEMO safety
    const paidAtIso = '2026-12-01T12:00:00.000Z';
    const expectedDeadlineIso = '2026-12-31T12:00:00.000Z';
    assert.equal(computeOnboardingDeadlineIso(paidAtIso), expectedDeadlineIso);
    assert.throws(() => computeOnboardingDeadlineIso('not-a-date'));

    // DEMO_COMPLETED / DEMO must NEVER start the 30-day clock or be treated as PAID
    assert.equal(isRegistrationFeePaid('DEMO_COMPLETED', 'DEMO'), false);
    const demoDeadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'DEMO_COMPLETED',
      registrationFeeMode: 'DEMO',
      registrationFeePaidAt: paidAtIso,
      onboardingDeadlineAt: expectedDeadlineIso,
      now: new Date('2026-12-10T12:00:00.000Z')
    });
    assert.equal(demoDeadline.isActive, false);
    assert.equal(demoDeadline.isExpired, false);
    assert.equal(demoDeadline.registrationFeePaidAt, null);
    assert.equal(demoDeadline.onboardingDeadlineAt, null);
    assert.equal(demoDeadline.daysRemaining, null);

    // UNPAID / NONE also never starts the clock
    const unpaidDeadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'UNPAID',
      registrationFeeMode: 'NONE',
      registrationFeePaidAt: paidAtIso,
      onboardingDeadlineAt: expectedDeadlineIso
    });
    assert.equal(unpaidDeadline.isActive, false);
    assert.equal(unpaidDeadline.registrationFeePaidAt, null);
    assert.equal(unpaidDeadline.onboardingDeadlineAt, null);

    // PAID / LIVE without paidAt timestamp stays inactive
    const missingPaidAt = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      registrationFeePaidAt: null
    });
    assert.equal(missingPaidAt.isActive, false);
    assert.equal(missingPaidAt.onboardingDeadlineAt, null);

    // PAID / LIVE before deadline
    const activeDeadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      registrationFeePaidAt: paidAtIso,
      now: new Date('2026-12-11T12:00:00.000Z')
    });
    assert.equal(activeDeadline.registrationFeePaidAt, paidAtIso);
    assert.equal(activeDeadline.onboardingDeadlineAt, expectedDeadlineIso);
    assert.equal(activeDeadline.isActive, true);
    assert.equal(activeDeadline.isExpired, false);
    assert.equal(activeDeadline.daysRemaining, 20);

    // PAID / LIVE after deadline expires
    const expiredDeadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      registrationFeePaidAt: paidAtIso,
      now: new Date('2027-01-05T12:00:00.000Z')
    });
    assert.equal(expiredDeadline.isActive, true);
    assert.equal(expiredDeadline.isExpired, true);
    assert.equal(expiredDeadline.daysRemaining, 0);

    // PAID / LIVE with completed onboarding stops the clock
    const completedDeadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      registrationFeePaidAt: paidAtIso,
      onboardingCompletedAt: '2026-12-15T12:00:00.000Z',
      now: new Date('2027-02-01T12:00:00.000Z')
    });
    assert.equal(completedDeadline.isActive, false);
    assert.equal(completedDeadline.isExpired, false);
    assert.equal(completedDeadline.daysRemaining, null);
    assert.equal(completedDeadline.onboardingCompletedAt, '2026-12-15T12:00:00.000Z');

    // Public-safe IdentityVerification sample intentionally omits documentNumberHash
    const sampleVerif: IdentityVerification = {
      id: 'iv-sample',
      userId: 'u-sample',
      status: 'PENDING_REVIEW',
      documentType: 'NATIONAL_ID',
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1995-04-12',
      documentCountry: 'PK',
      documentNumberLast4: '1234',
      resubmissionCount: 0,
      maxResubmissions: IDENTITY_MAX_RESUBMISSIONS,
      reviewReason: null,
      reviewedBy: null,
      reviewedAt: null,
      submittedAt: paidAtIso,
      createdAt: paidAtIso,
      updatedAt: paidAtIso
    };
    assert.equal('documentNumberHash' in sampleVerif, false);

    const sampleDoc: IdentityDocument = {
      id: 'id-doc-sample',
      verificationId: sampleVerif.id,
      userId: sampleVerif.userId,
      kind: 'DOCUMENT_FRONT',
      storageKey: 'identity/u-sample/front-0123456789abcdef',
      mimeType: 'image/jpeg',
      byteSize: 204800,
      sha256Checksum: sha256Hex('front-bytes'),
      encrypted: true,
      createdAt: paidAtIso
    };
    assert.equal(sampleDoc.kind, 'DOCUMENT_FRONT');

    const sampleHistory: IdentitySubmissionHistoryEntry = {
      id: 'ih-sample',
      verificationId: sampleVerif.id,
      userId: sampleVerif.userId,
      submissionNumber: 0,
      documentType: 'NATIONAL_ID',
      documentNumberLast4: '1234',
      status: 'PENDING_REVIEW',
      reviewReason: null,
      reviewedBy: null,
      reviewedAt: null,
      submittedAt: paidAtIso,
      createdAt: paidAtIso
    };
    assert.equal(sampleHistory.submissionNumber, 0);

    const sampleUser: AuthUser = {
      id: 'u-sample',
      email: 'worker@example.com',
      fullName: 'Amina Tariq',
      role: 'USER',
      country: 'PK',
      emailVerified: true,
      identityVerificationStatus: 'NOT_STARTED',
      registrationFeePaidAt: null,
      onboardingDeadlineAt: null,
      onboardingCompletedAt: null
    };
    assert.equal(sampleUser.identityVerificationStatus, 'NOT_STARTED');

    // 2. Fresh database schema created via getDb()
    const dbMod = await import('../src/server/db.ts');
    const db = await dbMod.getDb();

    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'Tests must execute on an isolated temporary SQLite database'
    );

    const userCols = dbMod.queryAll<{ name: string; dflt_value: string | null }>(
      db,
      `PRAGMA table_info(users)`
    );
    const userColMap = new Map(userCols.map((c) => [c.name, c.dflt_value]));
    assert.equal(userColMap.get('identity_verification_status'), "'NOT_STARTED'");
    assert.ok(userColMap.has('registration_fee_paid_at'));
    assert.ok(userColMap.has('onboarding_deadline_at'));
    assert.ok(userColMap.has('onboarding_completed_at'));

    const expectedTables = [
      'identity_verifications',
      'identity_documents',
      'identity_document_registry',
      'identity_verification_history'
    ];
    const tableNames = new Set(
      dbMod
        .queryAll<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table'`)
        .map((r) => r.name)
    );
    for (const t of expectedTables) {
      assert.ok(tableNames.has(t), `Missing table ${t}`);
    }

    const expectedIndexes = [
      'idx_users_identity_status',
      'idx_identity_verifications_status',
      'idx_identity_verifications_doc_hash_unique',
      'idx_identity_documents_verification',
      'idx_identity_documents_user',
      'idx_identity_registry_owner',
      'idx_identity_history_verification'
    ];
    const indexNames = new Set(
      dbMod
        .queryAll<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'index'`)
        .map((r) => r.name)
    );
    for (const idx of expectedIndexes) {
      assert.ok(indexNames.has(idx), `Missing index ${idx}`);
    }

    const expectedTriggers = [
      'trg_identity_verif_approved_lock',
      'trg_users_identity_status_approved_lock',
      'trg_identity_verif_resubmission_limit',
      'trg_users_retain_identity_hash',
      'trg_users_onboarding_deadline_insert',
      'trg_users_onboarding_deadline_update'
    ];
    const triggerNames = new Set(
      dbMod
        .queryAll<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'trigger'`)
        .map((r) => r.name)
    );
    for (const trg of expectedTriggers) {
      assert.ok(triggerNames.has(trg), `Missing trigger ${trg}`);
    }

    const now = '2026-12-24T02:00:00.000Z';
    const hashSecret = 'test-only-hmac-key';
    const cnicHash1 = hmacHex(hashSecret, 'PK:NATIONAL_ID:4210112345671');
    const cnicHash2 = hmacHex(hashSecret, 'PK:NATIONAL_ID:4210198765432');

    // Insert test Workers (and keep Company/Admin unaffected)
    const insertUser = (
      id: string,
      role: string,
      feeStatus: string = 'UNPAID',
      feeMode: string = 'NONE',
      feePaidAt: string | null = null,
      deadlineAt: string | null = null
    ) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'PK', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING', ?, ?, ?, ?, ?, ?)`,
        [id, `${id}@example.com`, id, role, feeStatus, feeMode, feePaidAt, deadlineAt, now, now]
      );
    };

    insertUser('id-worker-1', 'USER', 'UNPAID', 'NONE');
    insertUser('id-worker-2', 'USER', 'DEMO_COMPLETED', 'DEMO');
    insertUser('id-worker-paid', 'USER', 'PAID', 'LIVE', paidAtIso, expectedDeadlineIso);
    insertUser('id-admin-1', 'ADMIN', 'UNPAID', 'NONE');

    // 3. 30-day deadline triggers block UNPAID/NONE and DEMO_COMPLETED/DEMO
    assertThrowsDb(
      () => insertUser('bad-unpaid-deadline', 'USER', 'UNPAID', 'NONE', paidAtIso, null),
      'INSERT UNPAID/NONE with registration_fee_paid_at must be rejected'
    );
    assertThrowsDb(
      () => insertUser('bad-demo-deadline', 'USER', 'DEMO_COMPLETED', 'DEMO', paidAtIso, expectedDeadlineIso),
      'INSERT DEMO_COMPLETED/DEMO with onboarding_deadline_at must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_paid_at = ? WHERE id = 'id-worker-2'`,
          [paidAtIso]
        ),
      'UPDATE DEMO_COMPLETED/DEMO with registration_fee_paid_at must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET onboarding_deadline_at = ? WHERE id = 'id-worker-2'`,
          [expectedDeadlineIso]
        ),
      'UPDATE DEMO_COMPLETED/DEMO with onboarding_deadline_at must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_status = 'DEMO_COMPLETED', registration_fee_mode = 'DEMO' WHERE id = 'id-worker-paid'`
        ),
      'Downgrading PAID/LIVE with deadline timestamps to DEMO_COMPLETED/DEMO must be rejected'
    );

    // 4. Valid/invalid identity statuses on users
    const validStatuses: IdentityVerificationStatus[] = [
      'NOT_STARTED',
      'PENDING_REVIEW',
      'APPROVED',
      'REJECTED',
      'RESUBMISSION_REQUIRED'
    ];
    for (const s of validStatuses) {
      db.run(`UPDATE users SET identity_verification_status = ? WHERE id = 'id-worker-1'`, [s]);
      if (s === 'APPROVED') {
        // After testing APPROVED, lock must prevent changing away
        break;
      }
    }
    assertThrowsDb(
      () =>
        db.run(`UPDATE users SET identity_verification_status = 'INVALID' WHERE id = 'id-worker-2'`),
      'Invalid users.identity_verification_status must be rejected'
    );
    // id-worker-1 is now APPROVED: verify lock on users table (even for downgrade to PENDING_REVIEW/REJECTED/NOT_STARTED/RESUBMISSION_REQUIRED)
    for (const nextStatus of ['NOT_STARTED', 'PENDING_REVIEW', 'REJECTED', 'RESUBMISSION_REQUIRED']) {
      assertThrowsDb(
        () =>
          db.run(`UPDATE users SET identity_verification_status = ? WHERE id = 'id-worker-1'`, [
            nextStatus
          ]),
        `users.identity_verification_status APPROVED cannot be reset to ${nextStatus}`
      );
    }

    // 5. identity_verifications constraints
    const validDocTypes: IdentityDocumentType[] = ['NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE'];
    for (const docType of validDocTypes) {
      const uid = `doc-type-${docType.toLowerCase()}`;
      insertUser(uid, 'USER');
      db.run(
        `INSERT INTO identity_verifications (
          id, user_id, status, document_type, legal_full_name, date_of_birth,
          document_country, document_number_hash, document_number_last4,
          created_at, updated_at
        ) VALUES (?, ?, 'NOT_STARTED', ?, 'Test Person', '1994-06-15', 'PK', ?, '4321', ?, ?)`,
        [`iv-${uid}`, uid, docType, hmacHex(hashSecret, uid), now, now]
      );
    }

    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            created_at, updated_at
          ) VALUES ('iv-bad-doc', 'id-worker-2', 'NOT_STARTED', 'STUDENT_ID', 'Test Person', '1994-06-15', 'PK', ?, '4321', ?, ?)`,
          [hmacHex(hashSecret, 'bad-doc'), now, now]
        ),
      'Invalid document_type must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            created_at, updated_at
          ) VALUES ('iv-bad-status', 'id-worker-2', 'UNKNOWN', 'NATIONAL_ID', 'Test Person', '1994-06-15', 'PK', ?, '4321', ?, ?)`,
          [hmacHex(hashSecret, 'bad-status'), now, now]
        ),
      'Invalid identity_verifications.status must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            created_at, updated_at
          ) VALUES ('iv-bad-hash', 'id-worker-2', 'NOT_STARTED', 'NATIONAL_ID', 'Test Person', '1994-06-15', 'PK', 'not-a-64-hex-hash', '4321', ?, ?)`,
          [now, now]
        ),
      'Non-hex/short document_number_hash must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            created_at, updated_at
          ) VALUES ('iv-bad-dob', 'id-worker-2', 'NOT_STARTED', 'NATIONAL_ID', 'Test Person', '15-06-1994', 'PK', ?, '4321', ?, ?)`,
          [hmacHex(hashSecret, 'bad-dob'), now, now]
        ),
      'Invalid date_of_birth format must be rejected'
    );

    // 6. Primary verification lifecycle, resubmission counter, history, and APPROVED lock
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, submitted_at, created_at, updated_at
      ) VALUES ('iv-main', 'id-worker-paid', 'PENDING_REVIEW', 'NATIONAL_ID', 'Ali Raza', '1992-08-20', 'PK', ?, '5671', 0, 5, ?, ?, ?)`,
      [cnicHash1, paidAtIso, paidAtIso, paidAtIso]
    );
    db.run(
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg-1', ?, 'NATIONAL_ID', 'PK', 'id-worker-paid', 'ACTIVE', ?, ?)`,
      [cnicHash1, paidAtIso, paidAtIso]
    );

    // Duplicate HMAC uniqueness on both identity_verifications and identity_document_registry
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verifications (
            id, user_id, status, document_type, legal_full_name, date_of_birth,
            document_country, document_number_hash, document_number_last4,
            created_at, updated_at
          ) VALUES ('iv-dup', 'id-worker-2', 'PENDING_REVIEW', 'NATIONAL_ID', 'Other User', '1990-01-01', 'PK', ?, '5671', ?, ?)`,
          [cnicHash1, now, now]
        ),
      'Duplicate document_number_hash in identity_verifications must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_document_registry (
            id, document_number_hash, document_type, document_country,
            owner_user_id, status, first_registered_at, last_seen_at
          ) VALUES ('reg-dup', ?, 'NATIONAL_ID', 'PK', 'id-worker-2', 'ACTIVE', ?, ?)`,
          [cnicHash1, now, now]
        ),
      'Duplicate document_number_hash in identity_document_registry must be rejected'
    );

    // identity_documents constraints (including DOCUMENT_DATA_PAGE alongside front, back, selfie)
    const validKinds: IdentityDocumentKind[] = [
      'DOCUMENT_FRONT',
      'DOCUMENT_BACK',
      'DOCUMENT_DATA_PAGE',
      'SELFIE'
    ];
    for (let i = 0; i < validKinds.length; i++) {
      const kind = validKinds[i];
      db.run(
        `INSERT INTO identity_documents (
          id, verification_id, user_id, kind, storage_key, mime_type,
          byte_size, sha256_checksum, encrypted, created_at
        ) VALUES (?, 'iv-main', 'id-worker-paid', ?, ?, ?, ?, ?, 1, ?)`,
        [
          `doc-${i}`,
          kind,
          `identity/id-worker-paid/${kind.toLowerCase()}-abcdef012345`,
          i % 3 === 0 ? 'image/jpeg' : i % 3 === 1 ? 'image/png' : 'image/webp',
          102400 + i,
          sha256Hex(`doc-${i}`),
          now
        ]
      );
    }

    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-fk', 'nonexistent-verif', 'id-worker-paid', 'SELFIE', 'identity/bad-fk-0123456789abcdef', 'image/jpeg', 1024, ?, 1, ?)`,
          [sha256Hex('bad-fk'), now]
        ),
      'identity_documents with nonexistent verification_id must fail FK check'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-kind', 'iv-main', 'id-worker-paid', 'PASSPORT_SCAN', 'identity/bad-kind-0123456789abcdef', 'image/jpeg', 1024, ?, 1, ?)`,
          [sha256Hex('bad-kind'), now]
        ),
      'Invalid identity_documents.kind must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-mime', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/bad-mime-0123456789abcdef', 'application/pdf', 1024, ?, 1, ?)`,
          [sha256Hex('bad-mime'), now]
        ),
      'Non-image mime_type application/pdf must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-svg', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/bad-svg-0123456789abcdef', 'image/svg+xml', 1024, ?, 1, ?)`,
          [sha256Hex('bad-svg'), now]
        ),
      'SVG mime_type image/svg+xml must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-size', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/bad-size-0123456789abcdef', 'image/jpeg', 0, ?, 1, ?)`,
          [sha256Hex('bad-size'), now]
        ),
      'Zero byte_size must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-short-key', 'iv-main', 'id-worker-paid', 'SELFIE', 'short-key', 'image/jpeg', 1024, ?, 1, ?)`,
          [sha256Hex('short-key'), now]
        ),
      'storage_key shorter than 16 characters must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-sha', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/bad-sha-0123456789abcdef', 'image/jpeg', 1024, 'abc', 1, ?)`,
          [now]
        ),
      'Invalid sha256_checksum must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-bad-enc', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/bad-enc-0123456789abcdef', 'image/jpeg', 1024, ?, 2, ?)`,
          [sha256Hex('bad-enc'), now]
        ),
      'encrypted outside (0, 1) must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('doc-dup-key', 'iv-main', 'id-worker-paid', 'SELFIE', 'identity/id-worker-paid/document_front-abcdef012345', 'image/jpeg', 1024, ?, 1, ?)`,
          [sha256Hex('dup-key'), now]
        ),
      'Duplicate storage_key must be rejected'
    );

    // Resubmission history (0 = initial + 1..7 resubmissions allowed; count must remain monotonic)
    for (let num = 0; num <= 7; num++) {
      db.run(
        `INSERT INTO identity_verification_history (
          id, verification_id, user_id, submission_number, document_type,
          document_number_last4, status, submitted_at, created_at
        ) VALUES (?, 'iv-main', 'id-worker-paid', ?, 'NATIONAL_ID', '5671', ?, ?, ?)`,
        [`hist-${num}`, num, num === 7 ? 'APPROVED' : 'RESUBMISSION_REQUIRED', now, now]
      );
      if (num > 0) {
        db.run(
          `UPDATE identity_verifications SET resubmission_count = ? WHERE id = 'iv-main'`,
          [num]
        );
      }
    }

    assert.equal(
      dbMod.queryOne<{ resubmission_count: number }>(
        db,
        `SELECT resubmission_count FROM identity_verifications WHERE id = 'iv-main'`
      )?.resubmission_count,
      7
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE identity_verifications SET resubmission_count = 6 WHERE id = 'iv-main'`
        ),
      'Decrementing resubmission_count must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verification_history (
            id, verification_id, user_id, submission_number, document_type,
            document_number_last4, status, submitted_at, created_at
          ) VALUES ('hist-dup', 'iv-main', 'id-worker-paid', 5, 'NATIONAL_ID', '5671', 'PENDING_REVIEW', ?, ?)`,
          [now, now]
        ),
      'Duplicate (verification_id, submission_number) must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_verification_history (
            id, verification_id, user_id, submission_number, document_type,
            document_number_last4, status, submitted_at, created_at
          ) VALUES ('hist-neg', 'iv-main', 'id-worker-paid', -1, 'NATIONAL_ID', '5671', 'RESUBMISSION_REQUIRED', ?, ?)`,
          [now, now]
        ),
      'Negative submission_number must be rejected'
    );

    // Approve identity_verifications + users, then confirm APPROVED is preserved even after deadline expiration
    db.run(
      `UPDATE identity_verifications SET status = 'APPROVED', reviewed_by = 'id-admin-1', reviewed_at = ? WHERE id = 'iv-main'`,
      [now]
    );
    db.run(
      `UPDATE users SET identity_verification_status = 'APPROVED' WHERE id = 'id-worker-paid'`
    );

    const expiredInfo = buildOnboardingDeadlineInfo({
      registrationFeeStatus: 'PAID',
      registrationFeeMode: 'LIVE',
      registrationFeePaidAt: paidAtIso,
      onboardingDeadlineAt: expectedDeadlineIso,
      now: new Date('2027-02-01T00:00:00.000Z')
    });
    assert.equal(expiredInfo.isExpired, true);

    for (const badStatus of ['NOT_STARTED', 'PENDING_REVIEW', 'REJECTED', 'RESUBMISSION_REQUIRED']) {
      assertThrowsDb(
        () =>
          db.run(`UPDATE identity_verifications SET status = ? WHERE id = 'iv-main'`, [badStatus]),
        `APPROVED identity_verifications cannot be changed to ${badStatus} even after deadline expiry`
      );
      assertThrowsDb(
        () =>
          db.run(
            `UPDATE users SET identity_verification_status = ? WHERE id = 'id-worker-paid'`,
            [badStatus]
          ),
        `APPROVED users.identity_verification_status cannot be changed to ${badStatus} even after deadline expiry`
      );
    }

    // 7. Account deletion cascades verification/docs/history but RETAINS identity_document_registry HMAC hash
    db.run(`DELETE FROM users WHERE id = 'id-worker-paid'`);

    assert.equal(
      dbMod.queryOne<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM identity_verifications WHERE user_id = 'id-worker-paid'`
      )?.c,
      0,
      'identity_verifications must cascade on user deletion'
    );
    assert.equal(
      dbMod.queryOne<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM identity_documents WHERE user_id = 'id-worker-paid'`
      )?.c,
      0,
      'identity_documents must cascade on user deletion'
    );
    assert.equal(
      dbMod.queryOne<{ c: number }>(
        db,
        `SELECT COUNT(*) AS c FROM identity_verification_history WHERE user_id = 'id-worker-paid'`
      )?.c,
      0,
      'identity_verification_history must cascade on user deletion'
    );

    const retained = dbMod.queryOne<{
      owner_user_id: string | null;
      status: string;
      document_number_hash: string;
    }>(
      db,
      `SELECT owner_user_id, status, document_number_hash FROM identity_document_registry WHERE document_number_hash = ?`,
      [cnicHash1]
    );
    assert.ok(retained, 'Registry HMAC row must survive Worker account deletion');
    assert.equal(retained.owner_user_id, null);
    assert.equal(retained.status, 'RETAINED_AFTER_DELETION');

    // Re-registering the same HMAC hash after deletion is blocked
    assertThrowsDb(
      () =>
        db.run(
          `INSERT INTO identity_document_registry (
            id, document_number_hash, document_type, document_country,
            owner_user_id, status, first_registered_at, last_seen_at
          ) VALUES ('reg-reregister', ?, 'NATIONAL_ID', 'PK', 'id-worker-2', 'ACTIVE', ?, ?)`,
          [cnicHash1, now, now]
        ),
      'Retained HMAC hash must block duplicate re-registration after account deletion'
    );

    // Distinct HMAC hash succeeds
    db.run(
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('reg-distinct', ?, 'NATIONAL_ID', 'PK', 'id-worker-2', 'ACTIVE', ?, ?)`,
      [cnicHash2, now, now]
    );

    // 8. Idempotent migration & preservation of pre-Phase-5 database
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        path.resolve(origCwd, 'node_modules', 'sql.js', 'dist', file)
    });

    const emptyDb = new SQL.Database();
    assert.equal(dbMod.ensureIdentityVerificationSchema(emptyDb), false);
    emptyDb.close();

    const prePhase5Db = new SQL.Database();
    prePhase5Db.run(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        country TEXT NOT NULL DEFAULT 'Global',
        email_verified INTEGER NOT NULL DEFAULT 0,
        phone_verified INTEGER NOT NULL DEFAULT 0,
        is_legacy_account INTEGER NOT NULL DEFAULT 0,
        onboarding_status TEXT NOT NULL DEFAULT 'EMAIL_VERIFICATION_PENDING',
        registration_fee_status TEXT NOT NULL DEFAULT 'UNPAID',
        registration_fee_mode TEXT NOT NULL DEFAULT 'NONE',
        registration_fee_amount_cents INTEGER NOT NULL DEFAULT 100,
        registration_fee_currency TEXT NOT NULL DEFAULT 'USD',
        registration_fee_updated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const seedRows = [
      ['legacy-w', 'USER', 1, 1, 0, 'LEGACY_PHONE_PENDING', 'UNPAID', 'NONE'],
      ['demo-w', 'USER', 0, 1, 1, 'VERIFIED_PENDING_ONBOARDING', 'DEMO_COMPLETED', 'DEMO'],
      ['comp-1', 'COMPANY', 1, 1, 0, 'NOT_APPLICABLE', 'UNPAID', 'NONE'],
      ['admin-1', 'ADMIN', 1, 1, 0, 'NOT_APPLICABLE', 'UNPAID', 'NONE'],
      ['super-1', 'SUPER_ADMIN', 1, 1, 0, 'NOT_APPLICABLE', 'UNPAID', 'NONE']
    ] as const;

    for (const [id, role, isLegacy, emailV, phoneV, onboarding, feeStatus, feeMode] of seedRows) {
      prePhase5Db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'Global', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, `${id}@example.com`, id, role, emailV, phoneV, isLegacy, onboarding, feeStatus, feeMode, now, now]
      );
    }

    assert.equal(dbMod.ensureIdentityVerificationSchema(prePhase5Db), true, 'First migration run must report changes');
    assert.equal(dbMod.ensureIdentityVerificationSchema(prePhase5Db), false, 'Second migration run must be a no-op');

    const migratedRows = dbMod.queryAll<{
      id: string;
      role: string;
      is_legacy_account: number;
      email_verified: number;
      phone_verified: number;
      onboarding_status: string;
      registration_fee_status: string;
      registration_fee_mode: string;
      identity_verification_status: string;
      registration_fee_paid_at: string | null;
      onboarding_deadline_at: string | null;
      onboarding_completed_at: string | null;
    }>(
      prePhase5Db,
      `SELECT
        id, role, is_legacy_account, email_verified, phone_verified,
        onboarding_status, registration_fee_status, registration_fee_mode,
        identity_verification_status, registration_fee_paid_at,
        onboarding_deadline_at, onboarding_completed_at
       FROM users ORDER BY id`
    );

    assert.equal(migratedRows.length, seedRows.length);
    for (const row of migratedRows) {
      const expected = seedRows.find((s) => s[0] === row.id);
      assert.ok(expected);
      assert.equal(row.role, expected[1]);
      assert.equal(row.is_legacy_account, expected[2]);
      assert.equal(row.email_verified, expected[3]);
      assert.equal(row.phone_verified, expected[4]);
      assert.equal(row.onboarding_status, expected[5]);
      assert.equal(row.registration_fee_status, expected[6]);
      assert.equal(row.registration_fee_mode, expected[7]);
      assert.equal(row.identity_verification_status, 'NOT_STARTED');
      assert.equal(row.registration_fee_paid_at, null);
      assert.equal(row.onboarding_deadline_at, null);
      assert.equal(row.onboarding_completed_at, null);
    }

    // Triggers also enforce invariants on migrated DB
    assertThrowsDb(
      () =>
        prePhase5Db.run(
          `UPDATE users SET registration_fee_paid_at = ? WHERE id = 'demo-w'`,
          [paidAtIso]
        ),
      'Migrated DB must reject registration_fee_paid_at on DEMO_COMPLETED worker'
    );

    prePhase5Db.close();

    // 9. Safe migration of existing identity_documents table with old 3-value CHECK constraint
    const preCorrectionDb = new SQL.Database();
    preCorrectionDb.run('PRAGMA foreign_keys = ON');
    preCorrectionDb.run(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        country TEXT NOT NULL DEFAULT 'Global',
        email_verified INTEGER NOT NULL DEFAULT 0,
        phone_verified INTEGER NOT NULL DEFAULT 0,
        is_legacy_account INTEGER NOT NULL DEFAULT 0,
        onboarding_status TEXT NOT NULL DEFAULT 'EMAIL_VERIFICATION_PENDING',
        registration_fee_status TEXT NOT NULL DEFAULT 'UNPAID',
        registration_fee_mode TEXT NOT NULL DEFAULT 'NONE',
        registration_fee_amount_cents INTEGER NOT NULL DEFAULT 100,
        registration_fee_currency TEXT NOT NULL DEFAULT 'USD',
        registration_fee_updated_at TEXT,
        identity_verification_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
        registration_fee_paid_at TEXT,
        onboarding_deadline_at TEXT,
        onboarding_completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    preCorrectionDb.run(
      `INSERT INTO users (id, email, password_hash, full_name, role, created_at, updated_at)
       VALUES ('u-mig', 'u-mig@example.com', 'hash', 'Migrated Worker', 'USER', ?, ?)`,
      [now, now]
    );
    // Run once to create identity_verifications and other tables, then replace identity_documents with old constraint
    dbMod.ensureIdentityVerificationSchema(preCorrectionDb);
    preCorrectionDb.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        created_at, updated_at
      ) VALUES ('iv-mig', 'u-mig', 'PENDING_REVIEW', 'PASSPORT', 'Migrated Worker', '1993-02-14', 'PK', ?, '9876', ?, ?)`,
      [hmacHex(hashSecret, 'u-mig-passport'), now, now]
    );
    preCorrectionDb.run('DROP TABLE identity_documents');
    preCorrectionDb.run(`
      CREATE TABLE identity_documents (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE')),
        storage_key TEXT NOT NULL UNIQUE CHECK (length(trim(storage_key)) >= 16),
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        sha256_checksum TEXT NOT NULL
          CHECK (length(sha256_checksum) = 64 AND sha256_checksum NOT GLOB '*[^0-9a-fA-F]*'),
        encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
        created_at TEXT NOT NULL
      );
    `);

    const existingDocs = [
      ['mig-front', 'DOCUMENT_FRONT', 'identity/u-mig/front-0123456789abcdef', 'image/jpeg', 11111, sha256Hex('mig-front'), 1],
      ['mig-back', 'DOCUMENT_BACK', 'identity/u-mig/back-0123456789abcdef0', 'image/png', 22222, sha256Hex('mig-back'), 1],
      ['mig-selfie', 'SELFIE', 'identity/u-mig/selfie-0123456789abcdef', 'image/webp', 33333, sha256Hex('mig-selfie'), 0]
    ] as const;

    for (const [id, kind, key, mime, size, sha, enc] of existingDocs) {
      preCorrectionDb.run(
        `INSERT INTO identity_documents (
          id, verification_id, user_id, kind, storage_key, mime_type,
          byte_size, sha256_checksum, encrypted, created_at
        ) VALUES (?, 'iv-mig', 'u-mig', ?, ?, ?, ?, ?, ?, ?)`,
        [id, kind, key, mime, size, sha, enc, now]
      );
    }

    // Confirm old constraint rejects DOCUMENT_DATA_PAGE before migration
    assertThrowsDb(
      () =>
        preCorrectionDb.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('mig-data-before', 'iv-mig', 'u-mig', 'DOCUMENT_DATA_PAGE', 'identity/u-mig/data-before-01234567', 'image/jpeg', 44444, ?, 1, ?)`,
          [sha256Hex('mig-data-before'), now]
        ),
      'Pre-correction CHECK constraint should reject DOCUMENT_DATA_PAGE'
    );

    assert.equal(dbMod.ensureIdentityVerificationSchema(preCorrectionDb), true, 'Schema correction migration must report changes');
    assert.equal(dbMod.ensureIdentityVerificationSchema(preCorrectionDb), false, 'Second run of schema correction migration must be a no-op');

    // Existing rows must be preserved intact
    const preservedDocs = dbMod.queryAll<{
      id: string;
      verification_id: string;
      user_id: string;
      kind: string;
      storage_key: string;
      mime_type: string;
      byte_size: number;
      sha256_checksum: string;
      encrypted: number;
      created_at: string;
    }>(preCorrectionDb, `SELECT * FROM identity_documents ORDER BY id`);
    assert.equal(preservedDocs.length, existingDocs.length);
    for (const [id, kind, key, mime, size, sha, enc] of existingDocs) {
      const row = preservedDocs.find((d) => d.id === id);
      assert.ok(row, `Existing row ${id} must be preserved`);
      assert.equal(row.verification_id, 'iv-mig');
      assert.equal(row.user_id, 'u-mig');
      assert.equal(row.kind, kind);
      assert.equal(row.storage_key, key);
      assert.equal(row.mime_type, mime);
      assert.equal(row.byte_size, size);
      assert.equal(row.sha256_checksum, sha);
      assert.equal(row.encrypted, enc);
      assert.equal(row.created_at, now);
    }

    // Both indexes must exist after rebuild
    const migratedDocIndexes = new Set(
      dbMod
        .queryAll<{ name: string }>(
          preCorrectionDb,
          `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'identity_documents'`
        )
        .map((r) => r.name)
    );
    assert.ok(migratedDocIndexes.has('idx_identity_documents_verification'));
    assert.ok(migratedDocIndexes.has('idx_identity_documents_user'));

    // DOCUMENT_DATA_PAGE is now accepted on the migrated table
    preCorrectionDb.run(
      `INSERT INTO identity_documents (
        id, verification_id, user_id, kind, storage_key, mime_type,
        byte_size, sha256_checksum, encrypted, created_at
      ) VALUES ('mig-data-after', 'iv-mig', 'u-mig', 'DOCUMENT_DATA_PAGE', 'identity/u-mig/data-after-012345678', 'image/jpeg', 44444, ?, 1, ?)`,
      [sha256Hex('mig-data-after'), now]
    );
    assert.equal(
      dbMod.queryOne<{ c: number }>(preCorrectionDb, `SELECT COUNT(*) AS c FROM identity_documents`)?.c,
      4
    );

    // Invalid kinds remain rejected on the migrated table
    assertThrowsDb(
      () =>
        preCorrectionDb.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES ('mig-bad-kind', 'iv-mig', 'u-mig', 'PASSPORT_SCAN', 'identity/u-mig/bad-kind-0123456789a', 'image/jpeg', 1024, ?, 1, ?)`,
          [sha256Hex('mig-bad-kind'), now]
        ),
      'Migrated table must still reject invalid document kinds'
    );

    preCorrectionDb.close();

    // 10. Safe migration of legacy 5-attempt-cap tables & trigger without losing child rows
    const legacyCapDb = new SQL.Database();
    legacyCapDb.run('PRAGMA foreign_keys = ON');
    legacyCapDb.run(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'USER',
        country TEXT NOT NULL DEFAULT 'Global',
        email_verified INTEGER NOT NULL DEFAULT 0,
        phone_verified INTEGER NOT NULL DEFAULT 0,
        is_legacy_account INTEGER NOT NULL DEFAULT 0,
        onboarding_status TEXT NOT NULL DEFAULT 'EMAIL_VERIFICATION_PENDING',
        registration_fee_status TEXT NOT NULL DEFAULT 'UNPAID',
        registration_fee_mode TEXT NOT NULL DEFAULT 'NONE',
        registration_fee_amount_cents INTEGER NOT NULL DEFAULT 100,
        registration_fee_currency TEXT NOT NULL DEFAULT 'USD',
        registration_fee_updated_at TEXT,
        identity_verification_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
        registration_fee_paid_at TEXT,
        onboarding_deadline_at TEXT,
        onboarding_completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO users (id, email, password_hash, full_name, role, created_at, updated_at)
      VALUES ('u-cap', 'u-cap@example.com', 'hash', 'Cap Worker', 'USER', '${now}', '${now}');

      CREATE TABLE identity_verifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'NOT_STARTED'
          CHECK (status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')),
        document_type TEXT NOT NULL CHECK (document_type IN ('NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE')),
        legal_full_name TEXT NOT NULL CHECK (length(trim(legal_full_name)) >= 2),
        date_of_birth TEXT NOT NULL CHECK (date_of_birth GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        document_country TEXT NOT NULL CHECK (length(trim(document_country)) >= 2),
        document_number_hash TEXT NOT NULL CHECK (length(document_number_hash) = 64 AND document_number_hash NOT GLOB '*[^0-9a-fA-F]*'),
        document_number_last4 TEXT NOT NULL CHECK (length(document_number_last4) BETWEEN 1 AND 4),
        resubmission_count INTEGER NOT NULL DEFAULT 0 CHECK (resubmission_count >= 0 AND resubmission_count <= 5),
        max_resubmissions INTEGER NOT NULL DEFAULT 5 CHECK (max_resubmissions = 5),
        review_reason TEXT,
        reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        submitted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE identity_documents (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('DOCUMENT_FRONT', 'DOCUMENT_BACK', 'DOCUMENT_DATA_PAGE', 'SELFIE')),
        storage_key TEXT NOT NULL UNIQUE CHECK (length(trim(storage_key)) >= 16),
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        sha256_checksum TEXT NOT NULL CHECK (length(sha256_checksum) = 64 AND sha256_checksum NOT GLOB '*[^0-9a-fA-F]*'),
        encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE TABLE identity_verification_history (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0 AND submission_number <= 5),
        document_type TEXT NOT NULL CHECK (document_type IN ('NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE')),
        document_number_last4 TEXT NOT NULL CHECK (length(document_number_last4) BETWEEN 1 AND 4),
        status TEXT NOT NULL CHECK (status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')),
        review_reason TEXT,
        reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        submitted_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (verification_id, submission_number)
      );
      CREATE TABLE identity_verification_checks (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0 AND submission_number <= 5),
        check_name TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('PASS', 'FAIL', 'INCONCLUSIVE', 'PROVIDER_NOT_CONFIGURED')),
        severity TEXT NOT NULL CHECK (severity IN ('BLOCKING', 'ADVISORY')),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE identity_verification_ocr_diagnostics (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0 AND submission_number <= 5),
        diagnostics_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (verification_id, submission_number)
      );
      CREATE TRIGGER trg_identity_verif_resubmission_limit
      BEFORE UPDATE OF resubmission_count ON identity_verifications
      FOR EACH ROW
      WHEN NEW.resubmission_count < OLD.resubmission_count
        OR NEW.resubmission_count > NEW.max_resubmissions
      BEGIN
        SELECT RAISE(ABORT, 'Invalid identity resubmission count transition');
      END;
    `);
    legacyCapDb.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, created_at, updated_at
      ) VALUES ('iv-cap', 'u-cap', 'RESUBMISSION_REQUIRED', 'NATIONAL_ID', 'Cap Worker', '1993-02-14', 'PK', ?, '9876', 5, 5, ?, ?)`,
      [hmacHex(hashSecret, 'u-cap-cnic'), now, now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_documents (
        id, verification_id, user_id, kind, storage_key, mime_type,
        byte_size, sha256_checksum, encrypted, created_at
      ) VALUES ('doc-cap-1', 'iv-cap', 'u-cap', 'DOCUMENT_FRONT', 'identity/u-cap/front-0123456789ab', 'image/jpeg', 12345, ?, 1, ?)`,
      [sha256Hex('doc-cap-1'), now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_verification_history (
        id, verification_id, user_id, submission_number, document_type,
        document_number_last4, status, submitted_at, created_at
      ) VALUES ('hist-cap-5', 'iv-cap', 'u-cap', 5, 'NATIONAL_ID', '9876', 'RESUBMISSION_REQUIRED', ?, ?)`,
      [now, now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_verification_checks (
        id, verification_id, user_id, submission_number, check_name, outcome, severity, reason, created_at
      ) VALUES ('chk-cap-5', 'iv-cap', 'u-cap', 5, 'LOCAL_OCR_EXTRACTION', 'INCONCLUSIVE', 'ADVISORY', 'test', ?)`,
      [now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_verification_ocr_diagnostics (
        id, verification_id, user_id, submission_number, diagnostics_json, created_at
      ) VALUES ('diag-cap-5', 'iv-cap', 'u-cap', 5, '{}', ?)`,
      [now]
    );

    assert.equal(dbMod.ensureIdentityVerificationSchema(legacyCapDb), true);
    assert.equal(dbMod.ensureIdentityVerificationSchema(legacyCapDb), false, 'Second migration pass must be idempotent');

    // All existing child rows preserved after rebuilding parent and child tables
    assert.equal(dbMod.queryOne<{ c: number }>(legacyCapDb, `SELECT COUNT(*) AS c FROM identity_documents`)?.c, 1);
    assert.equal(dbMod.queryOne<{ c: number }>(legacyCapDb, `SELECT COUNT(*) AS c FROM identity_verification_history`)?.c, 1);
    assert.equal(dbMod.queryOne<{ c: number }>(legacyCapDb, `SELECT COUNT(*) AS c FROM identity_verification_checks`)?.c, 1);
    assert.equal(dbMod.queryOne<{ c: number }>(legacyCapDb, `SELECT COUNT(*) AS c FROM identity_verification_ocr_diagnostics`)?.c, 1);

    // Count > 5 and submission_number > 5 now succeed on migrated DB
    legacyCapDb.run(`UPDATE identity_verifications SET resubmission_count = 6 WHERE id = 'iv-cap'`);
    legacyCapDb.run(
      `INSERT INTO identity_verification_history (
        id, verification_id, user_id, submission_number, document_type,
        document_number_last4, status, submitted_at, created_at
      ) VALUES ('hist-cap-6', 'iv-cap', 'u-cap', 6, 'NATIONAL_ID', '9876', 'RESUBMISSION_REQUIRED', ?, ?)`,
      [now, now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_verification_checks (
        id, verification_id, user_id, submission_number, check_name, outcome, severity, reason, created_at
      ) VALUES ('chk-cap-6', 'iv-cap', 'u-cap', 6, 'LOCAL_OCR_EXTRACTION', 'INCONCLUSIVE', 'ADVISORY', 'test', ?)`,
      [now]
    );
    legacyCapDb.run(
      `INSERT INTO identity_verification_ocr_diagnostics (
        id, verification_id, user_id, submission_number, diagnostics_json, created_at
      ) VALUES ('diag-cap-6', 'iv-cap', 'u-cap', 6, '{}', ?)`,
      [now]
    );

    // Decrementing remains blocked by updated trigger
    assertThrowsDb(
      () => legacyCapDb.run(`UPDATE identity_verifications SET resubmission_count = 5 WHERE id = 'iv-cap'`),
      'Migrated DB must still reject decrementing resubmission_count'
    );
    legacyCapDb.close();

    console.log('PASS: identityVerificationFoundation tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
