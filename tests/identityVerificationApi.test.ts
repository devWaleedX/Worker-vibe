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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-identity-api-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_JWT_SECRET = 'test-identity-api-jwt-secret-key-2026-secure';
const TEST_HMAC_SECRET = 'test-identity-document-hmac-secret-minimum-32-chars-ok';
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

function makeToken(userId: string, role: string): string {
  return jwt.sign({ sub: userId, role }, TEST_JWT_SECRET, { expiresIn: '1h' });
}

function listAllFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listAllFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function buildMultipart(params: {
  fields?: Record<string, string>;
  files?: Array<{ fieldName: string; fileName: string; contentType: string; content: Buffer }>;
}): { body: Buffer; contentType: string } {
  const boundary = `----wvTestBoundary${crypto.randomBytes(8).toString('hex')}`;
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
): Promise<{ status: number; headers: http.IncomingHttpHeaders; raw: Buffer; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let body: Buffer | undefined = options.rawBody;
  if (options.json !== undefined) {
    body = Buffer.from(JSON.stringify(options.json));
    headers['Content-Type'] = 'application/json';
  }
  if (body) {
    headers['Content-Length'] = String(body.byteLength);
  }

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
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, json: parsed });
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
  let ocrServer: http.Server | null = null;

  try {
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');
    const { LocalEncryptedIdentityStorage, IDENTITY_MAX_FILE_SIZE_BYTES } = storageMod;
    const {
      DUPLICATE_CNIC_ERROR_MESSAGE,
      evaluateIdentityDecision,
      runAutomatedIdentityChecks,
      hashDocumentNumber
    } = idvMod;
    const apiMod = await import('../src/server/apiRoutes.ts');
    const db = await dbMod.getDb();

    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'API tests must execute on an isolated temporary SQLite database'
    );

    const storageDir = path.join(tmpDir, 'private_storage', 'identity');
    const storage = new LocalEncryptedIdentityStorage({
      baseDir: storageDir,
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
    app.use(
      '/api',
      apiMod.createApiRouter({
        identityVerificationDeps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          ocrExtractor: idvMod.unavailableLocalOcrExtractor,
          now: () => new Date('2026-12-24T03:00:00.000Z')
        }
      })
    );

    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const now = '2026-12-24T03:00:00.000Z';
    const paidAt = '2026-12-20T03:00:00.000Z';
    const deadlineAt = '2027-01-19T03:00:00.000Z';

    const seedUser = (
      id: string,
      role: string,
      opts: {
        emailV?: number;
        phoneV?: number;
        legacy?: number;
        feeStatus?: string;
        feeMode?: string;
        paidAt?: string | null;
        deadlineAt?: string | null;
      } = {}
    ) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'PK', ?, ?, ?, 'VERIFIED_PENDING_ONBOARDING', ?, ?, ?, ?, ?, ?)`,
        [
          id,
          `${id}@example.com`,
          id,
          role,
          opts.emailV ?? 1,
          opts.phoneV ?? 1,
          opts.legacy ?? 0,
          opts.feeStatus ?? 'UNPAID',
          opts.feeMode ?? 'NONE',
          opts.paidAt ?? null,
          opts.deadlineAt ?? null,
          now,
          now
        ]
      );
    };

    seedUser('w-paid-1', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-paid-2', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-passport', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-resub', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-approved', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-unpaid', 'USER', { feeStatus: 'UNPAID', feeMode: 'NONE' });
    seedUser('w-demo', 'USER', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('w-no-phone', 'USER', { phoneV: 0, feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-no-email', 'USER', { emailV: 0, feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    seedUser('w-legacy', 'USER', { legacy: 1, feeStatus: 'UNPAID', feeMode: 'NONE' });
    seedUser('u-company', 'COMPANY', { legacy: 1 });
    seedUser('u-admin', 'ADMIN', { legacy: 1 });
    seedUser('u-super', 'SUPER_ADMIN', { legacy: 1 });

    const tok = (id: string, role = 'USER') => makeToken(id, role);
    const jpegFront = await makePatternImage('jpeg', 420, 300, 1);
    const pngBack = await makePatternImage('png', 420, 300, 15);
    const webpSelfie = await makePatternImage('webp', 400, 400, 30);

    // 1. Unauthenticated access rejected
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status' })).status, 401);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/auth/identity/history' })).status, 401);
    assert.equal((await httpRequest(port, { method: 'GET', path: '/api/auth/identity/requirements' })).status, 401);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/auth/identity/draft', json: {} })).status, 401);
    assert.equal((await httpRequest(port, { method: 'POST', path: '/api/auth/identity/submit', json: {} })).status, 401);

    // 2. Non-Worker roles (Company, Admin, Super Admin) isolated & rejected (403)
    for (const [id, role] of [
      ['u-company', 'COMPANY'],
      ['u-admin', 'ADMIN'],
      ['u-super', 'SUPER_ADMIN']
    ] as const) {
      const r = await httpRequest(port, {
        method: 'GET',
        path: '/api/auth/identity/status',
        token: tok(id, role)
      });
      assert.equal(r.status, 403, `${role} must be rejected from identity status`);
    }

    // 3. Eligibility checks: unpaid, DEMO_COMPLETED, unverified phone/email, legacy
    assert.equal(
      (await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status', token: tok('w-no-email') })).status,
      401
    );
    const noPhone = await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status', token: tok('w-no-phone') });
    assert.equal(noPhone.status, 403);
    assert.equal(noPhone.json?.code, 'PHONE_VERIFICATION_REQUIRED');

    const legacyRes = await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status', token: tok('w-legacy') });
    assert.equal(legacyRes.status, 403);
    assert.equal(legacyRes.json?.code, 'IDENTITY_LEGACY_EXEMPT');

    const unpaidRes = await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status', token: tok('w-unpaid') });
    assert.equal(unpaidRes.status, 403);
    assert.equal(unpaidRes.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');

    const demoRes = await httpRequest(port, { method: 'GET', path: '/api/auth/identity/status', token: tok('w-demo') });
    assert.equal(demoRes.status, 403, 'DEMO_COMPLETED must NEVER qualify for identity verification');
    assert.equal(demoRes.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');
    assert.match(String(demoRes.json?.error), /demo/i);

    // 4. Cross-origin CSRF protection
    const crossOrigin = await httpRequest(port, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: tok('w-paid-1'),
      headers: { Origin: 'https://attacker.example', Host: `127.0.0.1:${port}` }
    });
    assert.equal(crossOrigin.status, 403);

    // 5. Status & requirements for eligible PAID/LIVE Worker
    const status0 = await httpRequest(port, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: tok('w-paid-1')
    });
    assert.equal(status0.status, 200);
    assert.equal(status0.headers['cache-control'], 'no-store');
    assert.equal(status0.json?.status, 'NOT_STARTED');
    assert.equal((status0.json?.paidProviders as Record<string, string>)?.faceMatch, 'PROVIDER_NOT_CONFIGURED');
    assert.equal((status0.json?.paidProviders as Record<string, string>)?.duplicateFaceDetection, 'PROVIDER_NOT_CONFIGURED');
    assert.equal((status0.json?.paidProviders as Record<string, string>)?.livenessDetection, 'PROVIDER_NOT_CONFIGURED');
    assert.equal((status0.json?.paidProviders as Record<string, string>)?.documentAuthenticity, 'PROVIDER_NOT_CONFIGURED');
    assert.equal((status0.json?.resubmission as Record<string, unknown>)?.remainingAttempts, null);
    assert.equal((status0.json?.resubmission as Record<string, unknown>)?.maxResubmissions, null);

    const reqPassport = await httpRequest(port, {
      method: 'GET',
      path: '/api/auth/identity/requirements?documentType=PASSPORT',
      token: tok('w-paid-1')
    });
    assert.equal(reqPassport.status, 200);
    assert.deepEqual(
      ((reqPassport.json?.requiredDocuments as Array<{ requiredKinds: string[] }>)[0]).requiredKinds,
      ['DOCUMENT_DATA_PAGE', 'SELFIE']
    );

    // 6. Draft creation rejects forbidden client fields
    const badDraft = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: tok('w-paid-1'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1',
        status: 'APPROVED'
      }
    });
    assert.equal(badDraft.status, 400);
    assert.equal(badDraft.json?.code, 'UNEXPECTED_FIELD');

    // Valid draft created (stores only HMAC hash + last4, never plaintext)
    const draft1 = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: tok('w-paid-1'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1'
      }
    });
    assert.equal(draft1.status, 201);
    const draftStr = JSON.stringify(draft1.json);
    assert.equal(draftStr.includes('4210112345671'), false, 'Plaintext CNIC must never appear');
    assert.equal(draftStr.includes('42101-1234567-1'), false, 'Formatted CNIC must never appear');
    assert.equal(draftStr.includes('documentNumberHash'), false, 'HMAC hash must never be exposed');
    assert.equal((draft1.json?.verification as Record<string, string>)?.documentNumberLast4, '5671');

    // Verify DB itself contains NO plaintext CNIC
    const rawDbRow = dbMod.queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM identity_verifications WHERE user_id = 'w-paid-1'`
    );
    assert.ok(rawDbRow);
    assert.equal(JSON.stringify(rawDbRow).includes('42101'), false, 'SQLite must never hold plaintext CNIC prefix');

    // 7. Upload validation: reject forbidden storageKey, SVG, oversized file, disallowed kind
    const mpForbiddenKey = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT', storageKey: 'idv_00000000000000000000000000000000' },
      files: [{ fieldName: 'file', fileName: 'front.jpg', contentType: 'image/jpeg', content: jpegFront }]
    });
    const rForbidden = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpForbiddenKey.contentType },
      rawBody: mpForbiddenKey.body
    });
    assert.equal(rForbidden.status, 400);
    assert.equal(rForbidden.json?.code, 'UNEXPECTED_FIELD');

    const mpSvg = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT' },
      files: [
        {
          fieldName: 'file',
          fileName: 'front.jpg',
          contentType: 'image/jpeg',
          content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
        }
      ]
    });
    const rSvg = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpSvg.contentType },
      rawBody: mpSvg.body
    });
    assert.equal(rSvg.status, 400);
    assert.equal(rSvg.json?.code, 'UNSUPPORTED_FORMAT');

    const mpBig = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT' },
      files: [
        {
          fieldName: 'file',
          fileName: 'huge.jpg',
          contentType: 'image/jpeg',
          content: Buffer.alloc(IDENTITY_MAX_FILE_SIZE_BYTES + 100, 0xaa)
        }
      ]
    });
    const rBig = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpBig.contentType },
      rawBody: mpBig.body
    });
    assert.equal(rBig.status, 413);

    const mpBadKind = buildMultipart({
      fields: { kind: 'DOCUMENT_DATA_PAGE' },
      files: [{ fieldName: 'file', fileName: 'data.jpg', contentType: 'image/jpeg', content: jpegFront }]
    });
    const rBadKind = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpBadKind.contentType },
      rawBody: mpBadKind.body
    });
    assert.equal(rBadKind.status, 400);
    assert.equal(rBadKind.json?.code, 'DOCUMENT_KIND_NOT_ALLOWED');

    // Valid uploads: DOCUMENT_FRONT + duplicate rejection + replace=true
    const mpFront = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT', documentType: 'NATIONAL_ID' },
      files: [{ fieldName: 'file', fileName: 'cnic-front.jpg', contentType: 'image/jpeg', content: jpegFront }]
    });
    const rFront = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpFront.contentType },
      rawBody: mpFront.body
    });
    assert.equal(rFront.status, 201);
    const frontDocId = String((rFront.json?.document as Record<string, unknown>).id);
    assert.equal(JSON.stringify(rFront.json).includes('storageKey'), false);
    assert.equal(JSON.stringify(rFront.json).includes(storageDir), false);

    // Duplicate kind without replace
    const rDupKind = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: tok('w-paid-1'),
      headers: { 'Content-Type': mpFront.contentType },
      rawBody: mpFront.body
    });
    assert.equal(rDupKind.status, 409);
    assert.equal(rDupKind.json?.code, 'DUPLICATE_DOCUMENT_KIND');

    // Cross-Worker access denied on another Worker's document
    assert.equal(
      (await httpRequest(port, {
        method: 'GET',
        path: `/api/auth/identity/documents/${frontDocId}/content`,
        token: tok('w-paid-2')
      })).status,
      403
    );
    assert.equal(
      (await httpRequest(port, {
        method: 'DELETE',
        path: `/api/auth/identity/documents/${frontDocId}`,
        token: tok('w-paid-2')
      })).status,
      403
    );

    // Owner read succeeds with no-store & nosniff & exact decrypted bytes
    const ownRead = await httpRequest(port, {
      method: 'GET',
      path: `/api/auth/identity/documents/${frontDocId}/content`,
      token: tok('w-paid-1')
    });
    assert.equal(ownRead.status, 200);
    assert.equal(ownRead.headers['cache-control'], 'no-store');
    assert.equal(ownRead.headers['x-content-type-options'], 'nosniff');
    assert.ok(ownRead.raw.equals(jpegFront));

    // Missing required documents on submit (still missing BACK and SELFIE)
    const missingSubmit = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: tok('w-paid-1'),
      json: {}
    });
    assert.equal(missingSubmit.status, 400);
    assert.equal(missingSubmit.json?.code, 'MISSING_REQUIRED_DOCUMENTS');

    // Upload BACK and SELFIE, then replace FRONT (verifies old encrypted file removed)
    const mpBack = buildMultipart({
      fields: { kind: 'DOCUMENT_BACK' },
      files: [{ fieldName: 'file', fileName: 'cnic-back.png', contentType: 'image/png', content: pngBack }]
    });
    assert.equal(
      (await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/documents',
        token: tok('w-paid-1'),
        headers: { 'Content-Type': mpBack.contentType },
        rawBody: mpBack.body
      })).status,
      201
    );
    const mpSelfie = buildMultipart({
      fields: { kind: 'SELFIE' },
      files: [{ fieldName: 'file', fileName: 'selfie.webp', contentType: 'image/webp', content: webpSelfie }]
    });
    assert.equal(
      (await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/documents',
        token: tok('w-paid-1'),
        headers: { 'Content-Type': mpSelfie.contentType },
        rawBody: mpSelfie.body
      })).status,
      201
    );

    const filesBeforeReplace = listAllFilesRecursive(storageDir).length;
    assert.equal(filesBeforeReplace, 3);
    const mpReplace = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT', replace: 'true' },
      files: [{ fieldName: 'file', fileName: 'cnic-front-v2.jpg', contentType: 'image/jpeg', content: jpegFront }]
    });
    assert.equal(
      (await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/documents',
        token: tok('w-paid-1'),
        headers: { 'Content-Type': mpReplace.contentType },
        rawBody: mpReplace.body
      })).status,
      201
    );
    assert.equal(listAllFilesRecursive(storageDir).length, 3, 'Replaced file must be cleaned up');

    // 8. Submit complete NATIONAL_ID package with unavailable OCR -> RESUBMISSION_REQUIRED (never PENDING_REVIEW)
    const submit1 = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: tok('w-paid-1'),
      json: {}
    });
    assert.equal(submit1.status, 200);
    assert.equal(submit1.json?.status, 'RESUBMISSION_REQUIRED');
    assert.equal(submit1.json?.submissionNumber, 0);
    assert.equal(JSON.stringify(submit1.json).includes('storageKey'), false);
    assert.equal(JSON.stringify(submit1.json).includes('documentNumberHash'), false);
    assert.equal(/manual\s+(admin\s+)?review/i.test(JSON.stringify(submit1.json)), false);

    // 9. Duplicate CNIC detection with DIFFERENT formatting (no hyphens) -> exact approved message
    const dupDraft = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: tok('w-paid-2'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Duplicate Attempt',
        dateOfBirth: '1992-01-01',
        documentCountry: 'PK',
        documentNumber: '4210112345671'
      }
    });
    assert.equal(dupDraft.status, 409);
    assert.equal(dupDraft.json?.code, 'DUPLICATE_CNIC');
    assert.equal(dupDraft.json?.error, DUPLICATE_CNIC_ERROR_MESSAGE);

    // Also test direct multipart submit with duplicate CNIC leaves ZERO orphan encrypted files
    const filesBeforeDupSubmit = listAllFilesRecursive(storageDir).length;
    const mpDupSubmit = buildMultipart({
      fields: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Duplicate Attempt',
        dateOfBirth: '1992-01-01',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1'
      },
      files: [
        { fieldName: 'DOCUMENT_FRONT', fileName: 'f.jpg', contentType: 'image/jpeg', content: jpegFront },
        { fieldName: 'DOCUMENT_BACK', fileName: 'b.png', contentType: 'image/png', content: pngBack },
        { fieldName: 'SELFIE', fileName: 's.webp', contentType: 'image/webp', content: webpSelfie }
      ]
    });
    const rDupSubmit = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: tok('w-paid-2'),
      headers: { 'Content-Type': mpDupSubmit.contentType },
      rawBody: mpDupSubmit.body
    });
    assert.equal(rDupSubmit.status, 409);
    assert.equal(rDupSubmit.json?.error, DUPLICATE_CNIC_ERROR_MESSAGE);
    assert.equal(listAllFilesRecursive(storageDir).length, filesBeforeDupSubmit);

    // 10. Duplicate CNIC MUST persist AFTER account deletion
    db.run(`DELETE FROM users WHERE id = 'w-paid-1'`);
    const dupAfterDelete = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: tok('w-paid-2'),
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'After Deletion Attempt',
        dateOfBirth: '1992-01-01',
        documentCountry: 'PK',
        documentNumber: '4210112345671'
      }
    });
    assert.equal(dupAfterDelete.status, 409);
    assert.equal(dupAfterDelete.json?.code, 'DUPLICATE_CNIC');
    assert.equal(dupAfterDelete.json?.error, DUPLICATE_CNIC_ERROR_MESSAGE);

    // 11. Direct multipart PASSPORT submission with DOCUMENT_DATA_PAGE + SELFIE (no back)
    const mpPassport = buildMultipart({
      fields: {
        documentType: 'PASSPORT',
        legalFullName: 'Bilal Ahmed',
        dateOfBirth: '1990-07-04',
        documentCountry: 'PK',
        documentNumber: 'AB1234567'
      },
      files: [
        { fieldName: 'DOCUMENT_DATA_PAGE', fileName: 'passport.jpg', contentType: 'image/jpeg', content: jpegFront },
        { fieldName: 'SELFIE', fileName: 'selfie.webp', contentType: 'image/webp', content: webpSelfie }
      ]
    });
    const rPassport = await httpRequest(port, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: tok('w-passport'),
      headers: { 'Content-Type': mpPassport.contentType },
      rawBody: mpPassport.body
    });
    assert.equal(rPassport.status, 200);
    assert.equal(rPassport.json?.status, 'RESUBMISSION_REQUIRED');
    assert.equal((rPassport.json?.documents as unknown[]).length, 2);

    // 12. APPROVED status protection
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, submitted_at, created_at, updated_at
      ) VALUES ('iv-appr', 'w-approved', 'APPROVED', 'PASSPORT', 'Approved User', '1991-02-02', 'PK', ?, '8888', 0, 5, ?, ?, ?)`,
      [crypto.createHash('sha256').update('approved-doc').digest('hex'), now, now, now]
    );
    db.run(`UPDATE users SET identity_verification_status = 'APPROVED' WHERE id = 'w-approved'`);

    assert.equal(
      (await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/draft',
        token: tok('w-approved'),
        json: {
          documentType: 'PASSPORT',
          legalFullName: 'Approved User',
          dateOfBirth: '1991-02-02',
          documentCountry: 'PK',
          documentNumber: 'ZZ9998888'
        }
      })).status,
      409
    );
    assert.equal(
      (await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/submit',
        token: tok('w-approved'),
        json: {}
      })).status,
      409
    );

    // 13. Option A Automatic Decision Engine assertions:
    // 13a. Missing required local checks -> RESUBMISSION_REQUIRED (never PENDING_REVIEW or APPROVED)
    const decisionIncomplete = evaluateIdentityDecision({
      checks: [
        { check: 'DOCUMENT_TYPE_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'IMAGE_QUALITY_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'LOCAL_OCR_EXTRACTION', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'FACE_MATCH', outcome: 'PROVIDER_NOT_CONFIGURED', severity: 'ADVISORY', reason: 'off' }
      ],
      nextResubmissionCount: 0
    });
    assert.equal(decisionIncomplete.decision, 'RESUBMISSION_REQUIRED');
    assert.equal(/manual\s+(admin\s+)?review/i.test(decisionIncomplete.reason), false);

    // 13b. All 9 required local checks PASS + 4 paid checks PROVIDER_NOT_CONFIGURED -> APPROVED with honest disclosure
    const decisionApproved = evaluateIdentityDecision({
      checks: [
        { check: 'DOCUMENT_TYPE_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'REQUIRED_IMAGES_PRESENT', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'IMAGE_QUALITY_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'DUPLICATE_CNIC_REGISTRY_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'EXISTING_ACCOUNT_DUPLICATE_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'LOCAL_OCR_EXTRACTION', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'DOCUMENT_EXPIRY_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'EXTRACTED_DETAILS_COMPARISON', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'DOCUMENT_IMAGE_PAIRING_CHECK', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'FACE_MATCH', outcome: 'PROVIDER_NOT_CONFIGURED', severity: 'ADVISORY', reason: 'off' },
        { check: 'DUPLICATE_FACE_DETECTION', outcome: 'PROVIDER_NOT_CONFIGURED', severity: 'ADVISORY', reason: 'off' },
        { check: 'LIVENESS_DETECTION', outcome: 'PROVIDER_NOT_CONFIGURED', severity: 'ADVISORY', reason: 'off' },
        { check: 'DOCUMENT_AUTHENTICITY', outcome: 'PROVIDER_NOT_CONFIGURED', severity: 'ADVISORY', reason: 'off' }
      ],
      nextResubmissionCount: 0
    });
    assert.equal(decisionApproved.decision, 'APPROVED');
    assert.match(decisionApproved.reason, /authenticity/i);
    assert.match(decisionApproved.reason, /face matching/i);
    assert.match(decisionApproved.reason, /liveness/i);

    // 13c. Same last-4 digits but DIFFERENT full document number -> FAIL -> RESUBMISSION_REQUIRED
    const sameLast4Hash = hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'PASSPORT', 'AA1234455');
    const sameLast4Checks = await runAutomatedIdentityChecks({
      db,
      userId: 'unit-same-last4',
      documentType: 'PASSPORT',
      legalFullName: 'Exact Match Name',
      dateOfBirth: '1993-06-10',
      documentCountry: 'PK',
      documentNumberHash: sameLast4Hash,
      documentNumberLast4: '4455',
      hmacSecret: TEST_HMAC_SECRET,
      documents: [
        { kind: 'DOCUMENT_DATA_PAGE', mimeType: 'image/jpeg', buffer: jpegFront },
        { kind: 'SELFIE', mimeType: 'image/webp', buffer: webpSelfie }
      ],
      deps: {
        now: () => new Date('2026-12-24T03:00:00.000Z'),
        ocrExtractor: {
          engineName: 'test-last4-ocr',
          async extract() {
            return {
              status: 'EXTRACTED',
              engine: 'test-last4-ocr',
              fields: {
                legalFullName: 'Exact Match Name',
                dateOfBirth: '1993-06-10',
                documentNumber: 'ZZ9994455',
                documentCountry: 'PK',
                expiryDate: '2032-01-01'
              }
            };
          }
        }
      }
    });
    assert.equal(
      sameLast4Checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON')?.outcome,
      'FAIL'
    );
    assert.equal(
      evaluateIdentityDecision({ checks: sameLast4Checks, nextResubmissionCount: 0 }).decision,
      'RESUBMISSION_REQUIRED'
    );

    // 13d. Missing expiry date -> INCONCLUSIVE -> RESUBMISSION_REQUIRED
    const noExpiryChecks = await runAutomatedIdentityChecks({
      db,
      userId: 'unit-no-expiry',
      documentType: 'PASSPORT',
      legalFullName: 'Exact Match Name',
      dateOfBirth: '1993-06-10',
      documentCountry: 'PK',
      documentNumberHash: sameLast4Hash,
      documentNumberLast4: '4455',
      hmacSecret: TEST_HMAC_SECRET,
      documents: [
        { kind: 'DOCUMENT_DATA_PAGE', mimeType: 'image/jpeg', buffer: jpegFront },
        { kind: 'SELFIE', mimeType: 'image/webp', buffer: webpSelfie }
      ],
      deps: {
        now: () => new Date('2026-12-24T03:00:00.000Z'),
        ocrExtractor: {
          engineName: 'test-no-expiry-ocr',
          async extract() {
            return {
              status: 'EXTRACTED',
              engine: 'test-no-expiry-ocr',
              fields: {
                legalFullName: 'Exact Match Name',
                dateOfBirth: '1993-06-10',
                documentNumber: 'AA1234455',
                documentCountry: 'PK'
              }
            };
          }
        }
      }
    });
    assert.equal(
      noExpiryChecks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
      'INCONCLUSIVE'
    );
    assert.equal(
      evaluateIdentityDecision({ checks: noExpiryChecks, nextResubmissionCount: 0 }).decision,
      'RESUBMISSION_REQUIRED'
    );

    // 13e. Issuing country mismatch -> EXTRACTED_DETAILS_COMPARISON=FAIL -> RESUBMISSION_REQUIRED
    const wrongCountryChecks = await runAutomatedIdentityChecks({
      db,
      userId: 'unit-wrong-country',
      documentType: 'PASSPORT',
      legalFullName: 'Exact Match Name',
      dateOfBirth: '1993-06-10',
      documentCountry: 'PK',
      documentNumberHash: sameLast4Hash,
      documentNumberLast4: '4455',
      hmacSecret: TEST_HMAC_SECRET,
      documents: [
        { kind: 'DOCUMENT_DATA_PAGE', mimeType: 'image/jpeg', buffer: jpegFront },
        { kind: 'SELFIE', mimeType: 'image/webp', buffer: webpSelfie }
      ],
      deps: {
        now: () => new Date('2026-12-24T03:00:00.000Z'),
        ocrExtractor: {
          engineName: 'test-country-ocr',
          async extract() {
            return {
              status: 'EXTRACTED',
              engine: 'test-country-ocr',
              fields: {
                legalFullName: 'Exact Match Name',
                dateOfBirth: '1993-06-10',
                documentNumber: 'AA1234455',
                documentCountry: 'US',
                expiryDate: '2032-01-01'
              }
            };
          }
        }
      }
    });
    assert.equal(
      wrongCountryChecks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON')?.outcome,
      'FAIL'
    );
    assert.equal(
      evaluateIdentityDecision({ checks: wrongCountryChecks, nextResubmissionCount: 0 }).decision,
      'RESUBMISSION_REQUIRED'
    );

    // 14. OCR expiry & resubmission limit (0 initial + 5 resubmissions -> 6th rejected)
    let ocrMode: 'EXPIRED' | 'VALID' = 'EXPIRED';
    const testOcr: LocalOcrExtractor = {
      engineName: 'test-local-ocr',
      async extract() {
        return {
          status: 'EXTRACTED',
          engine: 'test-local-ocr',
          fields: {
            legalFullName: 'Resub Worker',
            dateOfBirth: '1993-06-10',
            documentNumber: ocrMode === 'EXPIRED' ? '9988776655' : '1122334455',
            expiryDate: ocrMode === 'EXPIRED' ? '2020-01-01' : '2032-01-01'
          }
        };
      }
    };

    const ocrApp = express();
    ocrApp.use(express.json({ limit: '2mb' }));
    ocrApp.use(cookieParser());
    ocrApp.use(
      '/api',
      apiMod.createApiRouter({
        identityVerificationDeps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          ocrExtractor: testOcr,
          now: () => new Date('2026-12-24T03:00:00.000Z')
        }
      })
    );
    ocrServer = http.createServer(ocrApp);
    await new Promise<void>((resolve) => ocrServer!.listen(0, '127.0.0.1', resolve));
    const ocrPort = (ocrServer.address() as { port: number }).port;

    const sendResub = async () => {
      const mp = buildMultipart({
        fields: {
          documentType: 'PASSPORT',
          legalFullName: 'Resub Worker',
          dateOfBirth: '1993-06-10',
          documentCountry: 'PK',
          documentNumber: '9988776655'
        },
        files: [
          { fieldName: 'DOCUMENT_DATA_PAGE', fileName: 'p.jpg', contentType: 'image/jpeg', content: jpegFront },
          { fieldName: 'SELFIE', fileName: 's.webp', contentType: 'image/webp', content: webpSelfie }
        ]
      });
      return httpRequest(ocrPort, {
        method: 'POST',
        path: '/api/auth/identity/submit',
        token: tok('w-resub'),
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body
      });
    };

    // First submission (0): expired -> RESUBMISSION_REQUIRED
    const s0 = await sendResub();
    assert.equal(s0.status, 200);
    assert.equal(s0.json?.status, 'RESUBMISSION_REQUIRED');
    assert.equal(s0.json?.submissionNumber, 0);
    assert.match(String(s0.json?.decisionReason), /expired/i);

    // Resubmissions 1..7 all succeed and stay RESUBMISSION_REQUIRED (5-attempt cap removed)
    for (let n = 1; n <= 7; n++) {
      const sn = await sendResub();
      assert.equal(sn.status, 200, `Resubmission ${n} must succeed`);
      assert.equal(sn.json?.submissionNumber, n);
      assert.equal(sn.json?.status, 'RESUBMISSION_REQUIRED');
      assert.equal((sn.json?.resubmission as Record<string, unknown>)?.resubmissionCount, n);
      assert.equal((sn.json?.resubmission as Record<string, unknown>)?.remainingAttempts, null);
      assert.equal((sn.json?.resubmission as Record<string, unknown>)?.maxResubmissions, null);
    }

    // History returns all 8 entries (0..7)
    const histRes = await httpRequest(ocrPort, {
      method: 'GET',
      path: '/api/auth/identity/history',
      token: tok('w-resub')
    });
    assert.equal(histRes.status, 200);
    assert.equal((histRes.json?.history as unknown[]).length, 8);
    assert.equal((histRes.json?.resubmission as Record<string, unknown>).resubmissionCount, 7);
    assert.equal((histRes.json?.resubmission as Record<string, unknown>).remainingAttempts, null);
    assert.equal((histRes.json?.resubmission as Record<string, unknown>).maxResubmissions, null);

    // Matching OCR + future expiry on a fresh Worker -> APPROVED (Option A), paid checks stay PROVIDER_NOT_CONFIGURED
    seedUser('w-ocr-ok', 'USER', { feeStatus: 'PAID', feeMode: 'LIVE', paidAt, deadlineAt });
    ocrMode = 'VALID';
    const mpOcrOk = buildMultipart({
      fields: {
        documentType: 'PASSPORT',
        legalFullName: 'Resub Worker',
        dateOfBirth: '1993-06-10',
        documentCountry: 'PK',
        documentNumber: '1122334455'
      },
      files: [
        { fieldName: 'DOCUMENT_DATA_PAGE', fileName: 'p.jpg', contentType: 'image/jpeg', content: jpegFront },
        { fieldName: 'SELFIE', fileName: 's.webp', contentType: 'image/webp', content: webpSelfie }
      ]
    });
    const rOcrOk = await httpRequest(ocrPort, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: tok('w-ocr-ok'),
      headers: { 'Content-Type': mpOcrOk.contentType },
      rawBody: mpOcrOk.body
    });
    assert.equal(rOcrOk.status, 200);
    assert.equal(rOcrOk.json?.status, 'APPROVED', 'All passing local checks must approve under Option A');
    const ocrOkChecks = (rOcrOk.json?.checks as Array<{ check: string; outcome: string }>) ?? [];
    for (const providerCheck of ['FACE_MATCH', 'DUPLICATE_FACE_DETECTION', 'LIVENESS_DETECTION', 'DOCUMENT_AUTHENTICITY']) {
      assert.equal(
        ocrOkChecks.find((c) => c.check === providerCheck)?.outcome,
        'PROVIDER_NOT_CONFIGURED',
        `${providerCheck} must remain truthfully PROVIDER_NOT_CONFIGURED`
      );
    }
    assert.match(String(rOcrOk.json?.decisionReason), /authenticity/i);
    assert.equal(/manual\s+(admin\s+)?review/i.test(JSON.stringify(rOcrOk.json)), false);

    // 15. Rate limit enforcement on POST /api/auth/identity/submit (10/min per Worker)
    let hitRateLimit = false;
    for (let i = 0; i < 12; i++) {
      const rl = await httpRequest(ocrPort, {
        method: 'POST',
        path: '/api/auth/identity/submit',
        token: tok('w-ocr-ok'),
        json: {}
      });
      if (rl.status === 429) {
        hitRateLimit = true;
        break;
      }
    }
    assert.equal(hitRateLimit, true, 'Submit endpoint must enforce per-minute rate limit (429)');

    console.log('PASS: identityVerificationApi tests');
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (ocrServer) await new Promise<void>((resolve) => ocrServer!.close(() => resolve()));
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
