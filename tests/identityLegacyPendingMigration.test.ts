import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import type { LocalOcrExtractor } from '../src/server/identityVerification.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-legacy-pending-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_JWT_SECRET = 'test-legacy-pending-jwt-secret-key-2026-ok';
const TEST_HMAC_SECRET = 'test-legacy-pending-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

async function makePatternImage(
  format: 'jpeg' | 'png' | 'webp',
  width = 400,
  height = 300,
  seed = 0
): Promise<Buffer> {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const checker = ((Math.floor((x + seed) / 20) + Math.floor(y / 20)) % 2) * 120;
      raw[idx] = (x * 255) / width;
      raw[idx + 1] = (y * 255) / height;
      raw[idx + 2] = 40 + checker;
    }
  }
  const base = sharp(raw, { raw: { width, height, channels } });
  if (format === 'jpeg') return base.jpeg({ quality: 88 }).toBuffer();
  if (format === 'png') return base.png().toBuffer();
  return base.webp({ quality: 88 }).toBuffer();
}

function makeToken(userId: string, role = 'USER'): string {
  return jwt.sign({ sub: userId, role }, TEST_JWT_SECRET, { expiresIn: '1h' });
}

function buildMultipart(params: {
  fields?: Record<string, string>;
  files?: Array<{ fieldName: string; fileName: string; contentType: string; content: Buffer }>;
}): { body: Buffer; contentType: string } {
  const boundary = `----wvLegacyBoundary${crypto.randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(params.fields ?? {})) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`
      )
    );
  }
  for (const f of params.files ?? []) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.fieldName}"; filename="${f.fileName}"\r\nContent-Type: ${f.contentType}\r\n\r\n`
      )
    );
    parts.push(f.content);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

async function httpRequest(
  port: number,
  options: {
    method: string;
    path: string;
    token?: string;
    headers?: Record<string, string>;
    json?: unknown;
    rawBody?: Buffer;
  }
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: Buffer | undefined = options.rawBody;
  if (options.json !== undefined) {
    body = Buffer.from(JSON.stringify(options.json));
    headers['Content-Type'] = 'application/json';
  }
  if (body) headers['Content-Length'] = String(body.byteLength);

  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, method: options.method, path: options.path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let parsed: Record<string, unknown> | null = null;
          if (String(res.headers['content-type'] || '').includes('application/json')) {
            try {
              parsed = JSON.parse(raw.toString('utf8'));
            } catch {
              parsed = null;
            }
          }
          resolve({ status: res.statusCode ?? 0, json: parsed });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runTests() {
  let server: http.Server | null = null;
  try {
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');

    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });

    const fixedNow = new Date('2026-12-26T12:00:00.000Z');
    const earlierIso = '2026-12-20T09:00:00.000Z';
    const paidAtIso = '2026-12-20T08:00:00.000Z';
    const deadlineAtIso = '2027-01-19T08:00:00.000Z';

    const seedPaidWorker = (id: string, idvStatus = 'PENDING_REVIEW') => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          identity_verification_status, created_at, updated_at
        ) VALUES (?, ?, 'hash', 'Worker Name', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, ?, ?, ?)`,
        [id, `${id}@example.test`, paidAtIso, deadlineAtIso, idvStatus, earlierIso, earlierIso]
      );
    };

    const insertDocs = async (verifId: string, userId: string, front: Buffer, back: Buffer, selfie: Buffer) => {
      const items = [
        { kind: 'DOCUMENT_FRONT', mime: 'image/jpeg', buf: front },
        { kind: 'DOCUMENT_BACK', mime: 'image/png', buf: back },
        { kind: 'SELFIE', mime: 'image/webp', buf: selfie }
      ] as const;
      const keys: string[] = [];
      for (const item of items) {
        const stored = await storage.putEncrypted({ plaintext: item.buf, now: fixedNow });
        keys.push(stored.storageKey);
        db.run(
          `INSERT INTO identity_documents (
            id, verification_id, user_id, kind, storage_key, mime_type,
            byte_size, sha256_checksum, encrypted, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          [
            `idoc_${crypto.randomBytes(6).toString('hex')}`,
            verifId,
            userId,
            item.kind,
            stored.storageKey,
            item.mime,
            stored.byteSize,
            stored.sha256Checksum,
            earlierIso
          ]
        );
      }
      return keys;
    };

    const insertRegistry = (hash: string, userId: string) => {
      db.run(
        `INSERT INTO identity_document_registry (
          id, document_number_hash, document_type, document_country,
          owner_user_id, status, first_registered_at, last_seen_at
        ) VALUES (?, ?, 'NATIONAL_ID', 'PK', ?, 'ACTIVE', ?, ?)`,
        [`idreg_${crypto.randomBytes(6).toString('hex')}`, hash, userId, earlierIso, earlierIso]
      );
    };

    const insertCheck = (
      verifId: string,
      userId: string,
      submissionNumber: number,
      checkName: string,
      outcome: string,
      severity: string,
      reason: string
    ) => {
      db.run(
        `INSERT INTO identity_verification_checks (
          id, verification_id, user_id, submission_number,
          check_name, outcome, severity, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `idchk_${crypto.randomBytes(6).toString('hex')}`,
          verifId,
          userId,
          submissionNumber,
          checkName,
          outcome,
          severity,
          reason,
          earlierIso
        ]
      );
    };

    const frontImg = await makePatternImage('jpeg', 420, 300, 1);
    const backImg = await makePatternImage('png', 420, 300, 9);
    const selfieImg = await makePatternImage('webp', 400, 400, 21);

    // Case 1: Legacy PENDING_REVIEW with INCONCLUSIVE OCR/expiry + manual Admin review wording
    const hash1 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '4210112345671');
    seedPaidWorker('legacy-inc-user', 'PENDING_REVIEW');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-inc', 'legacy-inc-user', 'PENDING_REVIEW', 'NATIONAL_ID', 'Ayesha Khan', '1994-05-12', 'PK', ?, '5671', 0, 5, ?, ?, ?, ?)`,
      [
        hash1,
        'Your identity documents were received and passed initial checks. Because automated authenticity and biometric verification are not configured, your submission is pending manual Admin review.',
        earlierIso,
        earlierIso,
        earlierIso
      ]
    );
    await insertDocs('idver-inc', 'legacy-inc-user', frontImg, backImg, selfieImg);
    insertRegistry(hash1, 'legacy-inc-user');
    db.run(
      `INSERT INTO identity_verification_history (
        id, verification_id, user_id, submission_number, document_type,
        document_number_last4, status, review_reason, submitted_at, created_at
      ) VALUES ('idhist-inc-0', 'idver-inc', 'legacy-inc-user', 0, 'NATIONAL_ID', '5671', 'PENDING_REVIEW', 'Pending manual Admin review.', ?, ?)`,
      [earlierIso, earlierIso]
    );
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'DOCUMENT_TYPE_VALIDATION', 'PASS', 'BLOCKING', 'ok');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'REQUIRED_IMAGES_PRESENT', 'PASS', 'BLOCKING', 'ok');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'IMAGE_QUALITY_VALIDATION', 'PASS', 'BLOCKING', 'ok');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'DUPLICATE_CNIC_REGISTRY_CHECK', 'PASS', 'BLOCKING', 'ok');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'EXISTING_ACCOUNT_DUPLICATE_CHECK', 'PASS', 'BLOCKING', 'ok');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'LOCAL_OCR_EXTRACTION', 'INCONCLUSIVE', 'ADVISORY', 'Local OCR could not read name; manual review is required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'DOCUMENT_EXPIRY_CHECK', 'INCONCLUSIVE', 'ADVISORY', 'Document expiry date could not be reliably extracted; manual review required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'EXTRACTED_DETAILS_COMPARISON', 'INCONCLUSIVE', 'ADVISORY', 'Detail comparison unavailable without local OCR extraction; manual review required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'FACE_MATCH', 'PROVIDER_NOT_CONFIGURED', 'ADVISORY', 'External paid verification provider is not configured. Manual Admin review is required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'DUPLICATE_FACE_DETECTION', 'PROVIDER_NOT_CONFIGURED', 'ADVISORY', 'External paid verification provider is not configured. Manual Admin review is required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'LIVENESS_DETECTION', 'PROVIDER_NOT_CONFIGURED', 'ADVISORY', 'External paid verification provider is not configured. Manual Admin review is required.');
    insertCheck('idver-inc', 'legacy-inc-user', 0, 'DOCUMENT_AUTHENTICITY', 'PROVIDER_NOT_CONFIGURED', 'ADVISORY', 'External paid verification provider is not configured. Manual Admin review is required.');

    // Case 2: Legacy PENDING_REVIEW with stale ALL-PASS required local checks -> MUST NOT auto-approve!
    const hash2 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '3520299988872');
    seedPaidWorker('legacy-stale-pass', 'PENDING_REVIEW');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-pass', 'legacy-stale-pass', 'PENDING_REVIEW', 'NATIONAL_ID', 'Bilal Tariq', '1991-01-01', 'PK', ?, '8872', 0, 5, 'Pending manual Admin review.', ?, ?, ?)`,
      [hash2, earlierIso, earlierIso, earlierIso]
    );
    insertRegistry(hash2, 'legacy-stale-pass');
    for (const checkName of idvMod.REQUIRED_LOCAL_IDENTITY_CHECKS) {
      insertCheck('idver-pass', 'legacy-stale-pass', 0, checkName, 'PASS', 'BLOCKING', 'stale pass');
    }
    for (const checkName of idvMod.PAID_PROVIDER_CHECK_NAMES) {
      insertCheck('idver-pass', 'legacy-stale-pass', 0, checkName, 'PROVIDER_NOT_CONFIGURED', 'ADVISORY', 'External paid verification provider is not configured. Manual Admin review is required.');
    }

    // Case 3: Legacy PENDING_REVIEW with expired check at resubmission_count = 5 -> RESUBMISSION_REQUIRED (cap removed)
    const hash3 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '6110144455563');
    seedPaidWorker('legacy-exhausted', 'PENDING_REVIEW');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-exh', 'legacy-exhausted', 'PENDING_REVIEW', 'NATIONAL_ID', 'Omar Saeed', '1990-02-02', 'PK', ?, '5563', 5, 5, 'Pending manual Admin review.', ?, ?, ?)`,
      [hash3, earlierIso, earlierIso, earlierIso]
    );
    insertCheck('idver-exh', 'legacy-exhausted', 5, 'DOCUMENT_EXPIRY_CHECK', 'FAIL', 'BLOCKING', 'The submitted identity document expired on 2021-01-01.');

    // Case 4: Legacy PENDING_REVIEW with ZERO checks -> RESUBMISSION_REQUIRED
    const hash4 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '4220177788894');
    seedPaidWorker('legacy-empty-checks', 'PENDING_REVIEW');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-empty', 'legacy-empty-checks', 'PENDING_REVIEW', 'NATIONAL_ID', 'Sara Malik', '1995-03-03', 'PK', ?, '8894', 0, 5, 'Pending manual Admin review.', ?, ?, ?)`,
      [hash4, earlierIso, earlierIso, earlierIso]
    );

    // Case 5: Already APPROVED record -> untouched
    const hash5 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '3740511122235');
    seedPaidWorker('already-approved', 'APPROVED');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-app', 'already-approved', 'APPROVED', 'NATIONAL_ID', 'Zain Raza', '1992-04-04', 'PK', ?, '2235', 0, 5, 'Approved locally.', ?, ?, ?)`,
      [hash5, earlierIso, earlierIso, earlierIso]
    );

    // Case 6: Stale users.identity_verification_status='PENDING_REVIEW' while verification is already RESUBMISSION_REQUIRED
    const hash6 = idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '3740511122299');
    seedPaidWorker('stale-user-col', 'PENDING_REVIEW');
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-stale-u', 'stale-user-col', 'RESUBMISSION_REQUIRED', 'NATIONAL_ID', 'Nida Ali', '1993-08-08', 'PK', ?, '2299', 1, 5, 'Please resubmit.', ?, ?, ?)`,
      [hash6, earlierIso, earlierIso, earlierIso]
    );

    // Case 7: Another worker for duplicate CNIC check
    seedPaidWorker('other-worker', 'NOT_STARTED');

    // Run HTTP server with passing OCR for resubmission test
    const passingOcr: LocalOcrExtractor = {
      engineName: 'test-passing-ocr',
      async extract() {
        const fields = {
          legalFullName: 'Ayesha Khan',
          dateOfBirth: '1994-05-12',
          documentNumber: '42101-1234567-1',
          documentCountry: 'PK',
          expiryDate: '2032-05-12',
          confidence: 0.92
        };
        return {
          status: 'EXTRACTED',
          engine: 'test-passing-ocr',
          fields,
          sides: {
            primary: {
              side: 'front',
              status: 'EXTRACTED',
              result: {
                fields,
                provenance: {},
                mrzStatus: 'NOT_FOUND',
                detectedMrzFormat: null,
                isUnreadable: false
              }
            },
            back: {
              side: 'back',
              status: 'EXTRACTED',
              result: {
                fields: {
                  legalFullName: null,
                  dateOfBirth: null,
                  documentNumber: '42101-1234567-1',
                  expiryDate: null,
                  documentCountry: 'PK',
                  confidence: 0.9
                },
                provenance: {},
                mrzStatus: 'NOT_FOUND',
                detectedMrzFormat: null,
                isUnreadable: false
              }
            }
          }
        };
      }
    };

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
    app.use(
      '/api',
      apiMod.createApiRouter({
        identityVerificationDeps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          ocrExtractor: passingOcr,
          now: () => fixedNow
        }
      })
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    // 1. Lazy resolution on GET /api/auth/identity/status for legacy-inc-user
    const statusRes = await httpRequest(port, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: makeToken('legacy-inc-user')
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json?.status, 'RESUBMISSION_REQUIRED');
    const resub = statusRes.json?.resubmission as Record<string, unknown>;
    assert.equal(resub.canResubmit, true);
    assert.equal(resub.resubmissionCount, 0, 'Migration must NOT consume a resubmission attempt');
    assert.equal(resub.remainingAttempts, null);
    assert.equal((statusRes.json?.documents as unknown[]).length, 3, 'Uploaded documents must be preserved');
    assert.equal((statusRes.json?.history as unknown[]).length, 1, 'Historical submission must be preserved');
    const hist0 = (statusRes.json?.history as Array<Record<string, unknown>>)[0];
    assert.equal(hist0.status, 'PENDING_REVIEW', 'Historical row stays identifiable as historical');

    // Active verification reason & latestChecks contain zero manual Admin review wording
    const verifPub = statusRes.json?.verification as Record<string, unknown>;
    assert.equal(/manual\s+(admin\s+)?review/i.test(String(verifPub.reviewReason ?? '')), false);
    const latestChecks = statusRes.json?.latestChecks as Array<{ check: string; outcome: string; reason: string }>;
    for (const chk of latestChecks) {
      assert.equal(/manual\s+(admin\s+)?review/i.test(chk.reason), false, `Check ${chk.check} still mentions manual review: ${chk.reason}`);
    }
    assert.equal(latestChecks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION')?.outcome, 'INCONCLUSIVE');
    assert.equal(latestChecks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome, 'INCONCLUSIVE');
    assert.equal(latestChecks.find((c) => c.check === 'FACE_MATCH')?.outcome, 'PROVIDER_NOT_CONFIGURED');

    // users.identity_verification_status is synced
    assert.equal(
      dbMod.queryOne<{ identity_verification_status: string }>(
        db,
        `SELECT identity_verification_status FROM users WHERE id = 'legacy-inc-user'`
      )?.identity_verification_status,
      'RESUBMISSION_REQUIRED'
    );

    // 2. Duplicate CNIC registry hash preserved
    const dupRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: makeToken('other-worker'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Dup User',
        dateOfBirth: '1990-01-01',
        documentCountry: 'PK',
        documentNumber: '4210112345671'
      }
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json?.code, 'DUPLICATE_CNIC');

    // 3. Batch migration resolves remaining legacy PENDING_REVIEW rows & is idempotent
    const batch1 = idvMod.migrateLegacyPendingReviewSubmissions(db, fixedNow);
    assert.equal(batch1.migratedCount, 3, 'Expected stale-pass, exhausted, and empty-checks to migrate');

    const stalePassRow = dbMod.queryOne<{ status: string; resubmission_count: number; review_reason: string }>(
      db,
      `SELECT status, resubmission_count, review_reason FROM identity_verifications WHERE id = 'idver-pass'`
    );
    assert.equal(stalePassRow?.status, 'RESUBMISSION_REQUIRED', 'Stale all-PASS legacy submission MUST NOT auto-approve');
    assert.equal(stalePassRow?.resubmission_count, 0);
    assert.equal(/manual\s+(admin\s+)?review/i.test(String(stalePassRow?.review_reason ?? '')), false);

    const exhaustedRow = dbMod.queryOne<{ status: string; resubmission_count: number }>(
      db,
      `SELECT status, resubmission_count FROM identity_verifications WHERE id = 'idver-exh'`
    );
    assert.equal(exhaustedRow?.status, 'RESUBMISSION_REQUIRED');
    assert.equal(exhaustedRow?.resubmission_count, 5);

    const emptyRow = dbMod.queryOne<{ status: string; resubmission_count: number }>(
      db,
      `SELECT status, resubmission_count FROM identity_verifications WHERE id = 'idver-empty'`
    );
    assert.equal(emptyRow?.status, 'RESUBMISSION_REQUIRED');
    assert.equal(emptyRow?.resubmission_count, 0);

    const approvedRow = dbMod.queryOne<{ status: string }>(
      db,
      `SELECT status FROM identity_verifications WHERE id = 'idver-app'`
    );
    assert.equal(approvedRow?.status, 'APPROVED', 'APPROVED rows must never be downgraded');

    // Zero PENDING_REVIEW rows remain in identity_verifications
    const remainingPending = dbMod.queryAll(
      db,
      `SELECT id FROM identity_verifications WHERE status = 'PENDING_REVIEW'`
    );
    assert.equal(remainingPending.length, 0);

    // Idempotency: second run does nothing
    const batch2 = idvMod.migrateLegacyPendingReviewSubmissions(db, new Date('2026-12-27T00:00:00.000Z'));
    assert.equal(batch2.migratedCount, 0);
    assert.equal(batch2.results.length, 0);

    // 4. Stale users.identity_verification_status synced via resolveLegacyPendingReviewForUser
    idvMod.resolveLegacyPendingReviewForUser(db, 'stale-user-col', fixedNow);
    assert.equal(
      dbMod.queryOne<{ identity_verification_status: string }>(
        db,
        `SELECT identity_verification_status FROM users WHERE id = 'stale-user-col'`
      )?.identity_verification_status,
      'RESUBMISSION_REQUIRED'
    );

    // 5. Migrated Worker can edit details, replace documents, and resubmit under automatic engine
    const draftRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: makeToken('legacy-inc-user'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-05-12',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1'
      }
    });
    assert.equal(draftRes.status, 200);

    const replaceMp = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT', replace: 'true' },
      files: [{ fieldName: 'file', fileName: 'front-new.jpg', contentType: 'image/jpeg', content: frontImg }]
    });
    const replaceRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: makeToken('legacy-inc-user'),
      headers: { 'Content-Type': replaceMp.contentType },
      rawBody: replaceMp.body
    });
    assert.equal(replaceRes.status, 201);

    const resubmitRes = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: makeToken('legacy-inc-user'),
      json: {}
    });
    assert.equal(resubmitRes.status, 200);
    assert.equal(resubmitRes.json?.status, 'APPROVED');
    assert.equal(resubmitRes.json?.submissionNumber, 1);
    const afterResub = resubmitRes.json?.resubmission as Record<string, unknown>;
    assert.equal(afterResub.resubmissionCount, 1);
    assert.equal(afterResub.remainingAttempts, null);

    const checksAfter = resubmitRes.json?.checks as Array<{ check: string; outcome: string }>;
    for (const p of idvMod.PAID_PROVIDER_CHECK_NAMES) {
      assert.equal(checksAfter.find((c) => c.check === p)?.outcome, 'PROVIDER_NOT_CONFIGURED');
    }

    console.log('PASS: identityLegacyPendingMigration tests');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
