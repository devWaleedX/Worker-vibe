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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-identity-dev-access-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_JWT_SECRET = 'test-identity-dev-access-jwt-secret-key-2026-secure';
const TEST_HMAC_SECRET = 'test-identity-dev-access-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = TEST_JWT_SECRET;
process.env.NODE_ENV = 'test';

async function makePatternImage(
  format: 'jpeg' | 'png' | 'webp',
  width = 420,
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

function buildMultipart(params: {
  fields?: Record<string, string>;
  files?: Array<{ fieldName: string; fileName: string; contentType: string; content: Buffer }>;
}): { body: Buffer; contentType: string } {
  const boundary = `----wvDevAccessBoundary${crypto.randomBytes(8).toString('hex')}`;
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

async function runTests() {
  const servers: http.Server[] = [];

  try {
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');
    const sharedTypesMod = await import('../src/shared/types.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');
    const db = await dbMod.getDb();

    const storageDir = path.join(tmpDir, 'private_storage', 'identity');
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      baseDir: storageDir,
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });

    const stubOcr: LocalOcrExtractor = {
      engineName: 'LOCAL_STUB',
      async extract() {
        return {
          status: 'EXTRACTED',
          engine: 'LOCAL_STUB',
          fields: {
            legalFullName: 'Muhammad Ali',
            documentNumber: '35202-1234567-1',
            dateOfBirth: '1995-04-12',
            documentCountry: 'PK',
            confidence: 0.88
          }
        };
      }
    };

    const fixedNow = () => new Date('2026-12-26T10:00:00.000Z');

    const startRouter = async (env: Record<string, string | undefined>) => {
      const app = express();
      app.use(express.json({ limit: '2mb' }));
      app.use(cookieParser());
      app.use(
        '/api',
        apiMod.createApiRouter({
          identityVerificationDeps: {
            storage,
            hmacSecret: TEST_HMAC_SECRET,
            ocrExtractor: stubOcr,
            env,
            now: fixedNow
          }
        })
      );
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      return (server.address() as { port: number }).port;
    };

    const devPort = await startRouter({ NODE_ENV: 'development' });
    const prodPort = await startRouter({ NODE_ENV: 'production' });
    const stagingPort = await startRouter({ NODE_ENV: 'staging' });
    const testEnvPort = await startRouter({ NODE_ENV: 'test' });
    const emptyEnvPort = await startRouter({});

    const nowIso = '2026-12-26T10:00:00.000Z';
    const paidAtIso = '2026-12-20T10:00:00.000Z';
    const deadlineIso = '2027-01-19T10:00:00.000Z';

    const seedUser = (
      id: string,
      role: string,
      opts: {
        emailV?: number;
        phoneV?: number;
        legacy?: number;
        suspended?: number;
        deletedAt?: string | null;
        feeStatus?: string;
        feeMode?: string;
        paidAt?: string | null;
        deadlineAt?: string | null;
      } = {}
    ) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, is_suspended, deleted_at,
          onboarding_status, registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'PK', ?, ?, ?, ?, ?, 'VERIFIED_PENDING_ONBOARDING', ?, ?, ?, ?, ?, ?)`,
        [
          id,
          `${id}@example.com`,
          id,
          role,
          opts.emailV ?? 1,
          opts.phoneV ?? 1,
          opts.legacy ?? 0,
          opts.suspended ?? 0,
          opts.deletedAt ?? null,
          opts.feeStatus ?? 'UNPAID',
          opts.feeMode ?? 'NONE',
          opts.paidAt ?? null,
          opts.deadlineAt ?? null,
          nowIso,
          nowIso
        ]
      );
    };

    seedUser('dev-demo-worker', 'USER', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    assert.throws(
      () => seedUser('dev-demo-mismatch', 'USER', { feeStatus: 'DEMO_COMPLETED', feeMode: 'NONE' }),
      /Invalid registration fee status\/mode combination/i
    );
    seedUser('dev-unpaid-worker', 'USER', { feeStatus: 'UNPAID', feeMode: 'NONE' });
    seedUser('prod-paid-worker', 'USER', {
      feeStatus: 'PAID',
      feeMode: 'LIVE',
      paidAt: paidAtIso,
      deadlineAt: deadlineIso
    });
    seedUser('demo-no-email', 'USER', { emailV: 0, feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-no-phone', 'USER', { phoneV: 0, feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-legacy', 'USER', { legacy: 1, feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-suspended', 'USER', { suspended: 1, feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-deleted', 'USER', {
      deletedAt: '2026-12-25T00:00:00.000Z',
      feeStatus: 'DEMO_COMPLETED',
      feeMode: 'DEMO'
    });
    seedUser('demo-company', 'COMPANY', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-admin', 'ADMIN', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    seedUser('demo-super', 'SUPER_ADMIN', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });

    const jpegFront = await makePatternImage('jpeg', 420, 300, 1);
    const pngBack = await makePatternImage('png', 420, 300, 15);
    const webpSelfie = await makePatternImage('webp', 400, 400, 30);

    // 1. Helper unit checks
    assert.equal(idvMod.isDevIdentityTestingAllowed({ NODE_ENV: 'development' }), true);
    assert.equal(idvMod.isDevIdentityTestingAllowed({ NODE_ENV: 'production' }), false);
    assert.equal(idvMod.isDevIdentityTestingAllowed({ NODE_ENV: 'staging' }), false);
    assert.equal(idvMod.isDevIdentityTestingAllowed({ NODE_ENV: 'test' }), false);
    assert.equal(idvMod.isDevIdentityTestingAllowed({ NODE_ENV: '' }), false);
    assert.equal(idvMod.isDevIdentityTestingAllowed({}), false);
    assert.equal(sharedTypesMod.isRegistrationFeePaid('DEMO_COMPLETED', 'DEMO'), false);

    // 2. Local development + DEMO_COMPLETED/DEMO full workflow works & stays marked DEMO
    const demoTok = makeToken('dev-demo-worker', 'USER');

    const devStatus = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: demoTok
    });
    assert.equal(devStatus.status, 200, `Expected 200, got ${devStatus.status}: ${JSON.stringify(devStatus.json)}`);
    assert.equal(devStatus.json?.devTestingAccess, true);
    const deadlineObj = devStatus.json?.deadline as Record<string, unknown> | undefined;
    assert.equal(deadlineObj?.registrationFeePaidAt, null);
    assert.equal(deadlineObj?.onboardingDeadlineAt, null);
    assert.equal(deadlineObj?.isActive, false);

    const devHistory = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/history',
      token: demoTok
    });
    assert.equal(devHistory.status, 200);

    const devReqs = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/requirements?documentType=NATIONAL_ID',
      token: demoTok
    });
    assert.equal(devReqs.status, 200);

    const devDraft = await httpRequest(devPort, {
      method: 'POST',
      path: '/api/auth/identity/draft',
      token: demoTok,
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Muhammad Ali',
        dateOfBirth: '1995-04-12',
        documentCountry: 'PK',
        documentNumber: '35202-1234567-1'
      }
    });
    assert.ok(devDraft.status === 200 || devDraft.status === 201, `Unexpected draft status ${devDraft.status}`);

    // Upload security still active in dev testing mode (SVG rejected)
    const svgUpload = buildMultipart({
      fields: { kind: 'DOCUMENT_FRONT', documentType: 'NATIONAL_ID' },
      files: [
        {
          fieldName: 'file',
          fileName: 'exploit.svg',
          contentType: 'image/svg+xml',
          content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
        }
      ]
    });
    const svgRes = await httpRequest(devPort, {
      method: 'POST',
      path: '/api/auth/identity/documents',
      token: demoTok,
      headers: { 'Content-Type': svgUpload.contentType },
      rawBody: svgUpload.body
    });
    assert.equal(svgRes.status, 400, 'SVG uploads must still be rejected in development testing mode');

    // Valid uploads succeed and are stored encrypted
    const uploadDoc = async (kind: string, fileName: string, contentType: string, content: Buffer) => {
      const mp = buildMultipart({
        fields: { kind, documentType: 'NATIONAL_ID' },
        files: [{ fieldName: 'file', fileName, contentType, content }]
      });
      return httpRequest(devPort, {
        method: 'POST',
        path: '/api/auth/identity/documents',
        token: demoTok,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body
      });
    };

    const frontRes = await uploadDoc('DOCUMENT_FRONT', 'front.jpg', 'image/jpeg', jpegFront);
    assert.equal(frontRes.status, 201, `Front upload failed: ${JSON.stringify(frontRes.json)}`);
    const frontDocId = (frontRes.json?.document as Record<string, unknown>)?.id as string;
    assert.match(frontDocId, /^idoc_[0-9a-f]{24}$/i);

    const storedFiles = listAllFilesRecursive(storageDir);
    assert.ok(storedFiles.length >= 1, 'Encrypted document file must exist on disk');
    const diskBytes = fs.readFileSync(storedFiles[0]);
    assert.equal(diskBytes.equals(jpegFront), false, 'Stored file must be encrypted, not raw image bytes');

    // Own document content retrieval & deletion still work
    const readRes = await httpRequest(devPort, {
      method: 'GET',
      path: `/api/auth/identity/documents/${frontDocId}/content`,
      token: demoTok
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.headers['x-content-type-options'], 'nosniff');

    const delRes = await httpRequest(devPort, {
      method: 'DELETE',
      path: `/api/auth/identity/documents/${frontDocId}`,
      token: demoTok
    });
    assert.equal(delRes.status, 200);

    // Re-upload complete set and submit
    assert.equal((await uploadDoc('DOCUMENT_FRONT', 'front.jpg', 'image/jpeg', jpegFront)).status, 201);
    assert.equal((await uploadDoc('DOCUMENT_BACK', 'back.png', 'image/png', pngBack)).status, 201);
    assert.equal((await uploadDoc('SELFIE', 'selfie.webp', 'image/webp', webpSelfie)).status, 201);

    const submitRes = await httpRequest(devPort, {
      method: 'POST',
      path: '/api/auth/identity/submit',
      token: demoTok,
      json: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Muhammad Ali',
        dateOfBirth: '1995-04-12',
        documentCountry: 'PK',
        documentNumber: '35202-1234567-1'
      }
    });
    assert.equal(submitRes.status, 200, `Submit failed: ${JSON.stringify(submitRes.json)}`);
    assert.notEqual(
      submitRes.json?.status,
      'APPROVED',
      'Identity submission must never auto-approve'
    );
    assert.ok(
      submitRes.json?.status === 'PENDING_REVIEW' ||
        submitRes.json?.status === 'RESUBMISSION_REQUIRED',
      `Unexpected submission status: ${String(submitRes.json?.status)}`
    );

    // DB registration fee status must remain DEMO_COMPLETED / DEMO (never mutated to PAID)
    const feeRowRes = db.exec(
      `SELECT registration_fee_status, registration_fee_mode, registration_fee_paid_at
       FROM users WHERE id = 'dev-demo-worker'`
    );
    assert.deepEqual(feeRowRes[0].values[0], ['DEMO_COMPLETED', 'DEMO', null]);

    // DEMO_COMPLETED must remain blocked from regular applicant dashboard overview even in development
    const overviewRes = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/applicant/overview',
      token: demoTok
    });
    assert.equal(overviewRes.status, 403, 'Applicant overview must stay blocked for DEMO_COMPLETED in dev');

    // 3. UNPAID + NONE stays denied even in development
    const unpaidRes = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: makeToken('dev-unpaid-worker', 'USER')
    });
    assert.equal(unpaidRes.status, 403, 'dev-unpaid-worker must be denied in dev');
    assert.equal(unpaidRes.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');

    // 4. Non-development environments (production, staging, test, unset) deny DEMO_COMPLETED/DEMO on ALL endpoints
    for (const [label, port] of [
      ['production', prodPort],
      ['staging', stagingPort],
      ['test', testEnvPort],
      ['unset', emptyEnvPort]
    ] as const) {
      const checks: Array<{ method: string; path: string; json?: unknown }> = [
        { method: 'GET', path: '/api/auth/identity/status' },
        { method: 'GET', path: '/api/auth/identity/history' },
        { method: 'GET', path: '/api/auth/identity/requirements' },
        { method: 'POST', path: '/api/auth/identity/draft', json: { documentType: 'NATIONAL_ID' } },
        { method: 'POST', path: '/api/auth/identity/submit', json: {} }
      ];
      for (const c of checks) {
        const res = await httpRequest(port, {
          method: c.method,
          path: c.path,
          token: demoTok,
          json: c.json,
          headers: {
            'X-Dev-Testing': 'true',
            'X-Node-Env': 'development'
          }
        });
        assert.equal(res.status, 403, `${label} must deny ${c.method} ${c.path} for DEMO_COMPLETED`);
        assert.equal(res.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');
      }

      // Spoofed query params must not bypass production
      const spoofRes = await httpRequest(port, {
        method: 'GET',
        path: '/api/auth/identity/status?dev=true&env=development&devTestingAccess=true',
        token: demoTok
      });
      assert.equal(spoofRes.status, 403);
      assert.equal(spoofRes.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');

      // Upload endpoint denied in non-dev
      const mp = buildMultipart({
        fields: { kind: 'DOCUMENT_FRONT', documentType: 'NATIONAL_ID' },
        files: [{ fieldName: 'file', fileName: 'front.jpg', contentType: 'image/jpeg', content: jpegFront }]
      });
      const upRes = await httpRequest(port, {
        method: 'POST',
        path: '/api/auth/identity/documents',
        token: demoTok,
        headers: { 'Content-Type': mp.contentType },
        rawBody: mp.body
      });
      assert.equal(upRes.status, 403, `${label} must deny upload for DEMO_COMPLETED`);
      assert.equal(upRes.json?.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');
    }

    // 5. Production + genuine PAID/LIVE succeeds with devTestingAccess absent/false
    const paidTok = makeToken('prod-paid-worker', 'USER');
    const prodPaidRes = await httpRequest(prodPort, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: paidTok
    });
    assert.equal(prodPaidRes.status, 200);
    assert.equal(Boolean(prodPaidRes.json?.devTestingAccess), false);

    // 6. Unverified email/phone, legacy, suspended, deleted, and non-Worker roles stay denied in development
    const emailElig = idvMod.checkIdentityVerificationEligibility(db, 'demo-no-email', {
      env: { NODE_ENV: 'development' }
    });
    assert.equal(emailElig.ok, false);
    if (!emailElig.ok) {
      assert.equal(emailElig.code, 'EMAIL_VERIFICATION_REQUIRED');
    }

    const phoneElig = idvMod.checkIdentityVerificationEligibility(db, 'demo-no-phone', {
      env: { NODE_ENV: 'development' }
    });
    assert.equal(phoneElig.ok, false);
    if (!phoneElig.ok) {
      assert.equal(phoneElig.code, 'PHONE_VERIFICATION_REQUIRED');
    }

    const noEmailHttp = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: makeToken('demo-no-email', 'USER')
    });
    assert.ok(noEmailHttp.status === 401 || noEmailHttp.status === 403);

    const noPhoneHttp = await httpRequest(devPort, {
      method: 'GET',
      path: '/api/auth/identity/status',
      token: makeToken('demo-no-phone', 'USER')
    });
    assert.equal(noPhoneHttp.status, 403);
    assert.equal(noPhoneHttp.json?.code, 'PHONE_VERIFICATION_REQUIRED');

    for (const [id, role, expectedCode] of [
      ['demo-legacy', 'USER', 'IDENTITY_LEGACY_EXEMPT'],
      ['demo-suspended', 'USER', 'AUTH_REQUIRED'],
      ['demo-deleted', 'USER', 'AUTH_REQUIRED'],
      ['demo-company', 'COMPANY', 'WORKER_ONLY'],
      ['demo-admin', 'ADMIN', 'WORKER_ONLY'],
      ['demo-super', 'SUPER_ADMIN', 'WORKER_ONLY']
    ] as const) {
      const httpRes = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/auth/identity/status',
        token: makeToken(id, role)
      });
      assert.ok(
        httpRes.status === 401 || httpRes.status === 403,
        `${id} (${role}) must be denied in dev, got ${httpRes.status}`
      );

      const directElig = idvMod.checkIdentityVerificationEligibility(db, id, {
        env: { NODE_ENV: 'development' }
      });
      assert.equal(directElig.ok, false, `${id} direct eligibility must be denied in dev`);
      if (!directElig.ok) {
        assert.equal(directElig.code, expectedCode, `${id} expected ${expectedCode}, got ${directElig.code}`);
      }
    }

    // 7. Static guard verification on frontend IdentityVerificationPage.tsx
    const pageSrc = fs.readFileSync(
      path.join(origCwd, 'src', 'auth', 'IdentityVerificationPage.tsx'),
      'utf8'
    );
    assert.match(pageSrc, /import\.meta\.env\.DEV\s*&&\s*access\.denialCode\s*===\s*'DEMO_FEE_NOT_PAID'/);
    assert.match(pageSrc, /statusData\?\.devTestingAccess/);
    assert.match(pageSrc, /not genuinely paid/i);
    assert.match(pageSrc, /DEMO_COMPLETED/);

    // 8. Post-demo confirmation redirect & devIdentityTestingAllowed contract
    const prevDemoModeEnv = process.env.REGISTRATION_FEE_DEMO_MODE;
    process.env.REGISTRATION_FEE_DEMO_MODE = 'true';
    try {
      const regFeeUtilsMod = await import('../src/auth/registrationFeeUtils.ts');
      const authCtxMod = await import('../src/context/AuthContext.tsx');
      const { ApiError } = await import('../src/lib/api.ts');

      seedUser('dev-demo-confirm-worker', 'USER', { feeStatus: 'UNPAID', feeMode: 'NONE' });
      seedUser('prod-demo-confirm-worker', 'USER', { feeStatus: 'UNPAID', feeMode: 'NONE' });

      const devConfirmTok = makeToken('dev-demo-confirm-worker', 'USER');
      const prodConfirmTok = makeToken('prod-demo-confirm-worker', 'USER');

      // 8a. Dev + verified email & phone + UNPAID -> demo-confirm sets DEMO_COMPLETED/DEMO and signals devIdentityTestingAllowed
      const devPreStatus = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/auth/registration-fee/status',
        token: devConfirmTok
      });
      assert.equal(devPreStatus.status, 200);
      assert.equal(devPreStatus.json?.isPaid, false);
      assert.equal(devPreStatus.json?.devIdentityTestingAllowed, true);

      const devConfirmRes = await httpRequest(devPort, {
        method: 'POST',
        path: '/api/auth/registration-fee/demo-confirm',
        token: devConfirmTok,
        json: {}
      });
      assert.equal(devConfirmRes.status, 200, `Dev demo-confirm failed: ${JSON.stringify(devConfirmRes.json)}`);
      assert.equal(devConfirmRes.json?.status, 'DEMO_COMPLETED');
      assert.equal(devConfirmRes.json?.mode, 'DEMO');
      assert.equal(devConfirmRes.json?.isPaid, false);
      assert.equal(devConfirmRes.json?.realPaymentProcessed, false);
      assert.equal(devConfirmRes.json?.devIdentityTestingAllowed, true);

      // DB must remain DEMO_COMPLETED / DEMO with null paid_at and null deadline
      const devDbRow = db.exec(
        `SELECT registration_fee_status, registration_fee_mode, registration_fee_paid_at, onboarding_deadline_at
         FROM users WHERE id = 'dev-demo-confirm-worker'`
      );
      assert.deepEqual(devDbRow[0].values[0], ['DEMO_COMPLETED', 'DEMO', null, null]);

      // Repeat confirm returns 409 ALREADY_DEMO_COMPLETED with devIdentityTestingAllowed: true
      const devRepeatRes = await httpRequest(devPort, {
        method: 'POST',
        path: '/api/auth/registration-fee/demo-confirm',
        token: devConfirmTok,
        json: {}
      });
      assert.equal(devRepeatRes.status, 409);
      assert.equal(devRepeatRes.json?.code, 'ALREADY_DEMO_COMPLETED');
      assert.equal(devRepeatRes.json?.isPaid, false);
      assert.equal(devRepeatRes.json?.devIdentityTestingAllowed, true);

      // GET /auth/me confirms devIdentityTestingAllowed: true for verified DEMO_COMPLETED Worker in dev
      const devMeRes = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/auth/me',
        token: devConfirmTok
      });
      assert.equal(devMeRes.status, 200);
      const devMeUser = devMeRes.json?.user as Record<string, unknown>;
      assert.equal(devMeUser?.registrationFeeStatus, 'DEMO_COMPLETED');
      assert.equal(devMeUser?.registrationFeeMode, 'DEMO');
      assert.equal(devMeUser?.devIdentityTestingAllowed, true);

      // Frontend redirect helpers route to /identity-verification ONLY when backend confirms dev access
      const devDemoUser = {
        id: 'dev-demo-confirm-worker',
        email: 'dev@example.com',
        fullName: 'Dev Worker',
        role: 'USER' as const,
        country: 'PK',
        emailVerified: true,
        phoneVerified: true,
        isLegacyAccount: false,
        registrationFeeStatus: 'DEMO_COMPLETED' as const,
        registrationFeeMode: 'DEMO' as const,
        devIdentityTestingAllowed: true
      };
      assert.equal(
        regFeeUtilsMod.getPostDemoConfirmationRedirect({
          devIdentityTestingAllowed: true,
          user: devDemoUser
        }),
        '/identity-verification'
      );
      assert.equal(authCtxMod.isWorkerDemoOnboardingPending(devDemoUser), true);
      assert.equal(authCtxMod.getDefaultDashboardPath(devDemoUser), '/identity-verification');

      // executeDemoFeeConfirmationFlow propagates devIdentityTestingAllowed for CONFIRMED & ALREADY_DEMO_COMPLETED
      const confirmedFlow = await regFeeUtilsMod.executeDemoFeeConfirmationFlow({
        getStatus: async () => ({
          status: 'UNPAID',
          mode: 'NONE',
          amountCents: 100,
          currency: 'USD',
          updatedAt: null,
          isPaid: false,
          isExempt: false,
          demoModeEnabled: true,
          devIdentityTestingAllowed: true
        }),
        confirmDemo: async () => ({
          success: true,
          demoMode: true,
          realPaymentProcessed: false,
          isPaid: false,
          status: 'DEMO_COMPLETED',
          mode: 'DEMO',
          amountCents: 100,
          currency: 'USD',
          updatedAt: '2026-12-26T10:00:00.000Z',
          message: 'Demo completed.',
          devIdentityTestingAllowed: true
        })
      });
      assert.equal(confirmedFlow.outcome, 'CONFIRMED');
      if (confirmedFlow.outcome === 'CONFIRMED') {
        assert.equal(confirmedFlow.status.devIdentityTestingAllowed, true);
        assert.equal(confirmedFlow.status.isPaid, false);
      }

      const alreadyFlow = await regFeeUtilsMod.executeDemoFeeConfirmationFlow({
        getStatus: async () => ({
          status: 'UNPAID',
          mode: 'NONE',
          amountCents: 100,
          currency: 'USD',
          updatedAt: null,
          isPaid: false,
          isExempt: false,
          demoModeEnabled: true
        }),
        confirmDemo: async () => {
          throw new ApiError('Already completed', 409, {
            code: 'ALREADY_DEMO_COMPLETED',
            devIdentityTestingAllowed: true
          });
        }
      });
      assert.equal(alreadyFlow.outcome, 'ALREADY_DEMO_COMPLETED');
      assert.equal(alreadyFlow.status.devIdentityTestingAllowed, true);

      // 8b. Production + DEMO_COMPLETED never exposes devIdentityTestingAllowed & stays restricted
      const prodConfirmRes = await httpRequest(prodPort, {
        method: 'POST',
        path: '/api/auth/registration-fee/demo-confirm',
        token: prodConfirmTok,
        json: {}
      });
      assert.equal(prodConfirmRes.status, 200);
      assert.equal(prodConfirmRes.json?.status, 'DEMO_COMPLETED');
      assert.equal(prodConfirmRes.json?.isPaid, false);
      assert.equal(Boolean(prodConfirmRes.json?.devIdentityTestingAllowed), false);

      const prodMeRes = await httpRequest(prodPort, {
        method: 'GET',
        path: '/api/auth/me',
        token: prodConfirmTok
      });
      assert.equal(prodMeRes.status, 200);
      const prodMeUser = prodMeRes.json?.user as Record<string, unknown>;
      assert.equal(Boolean(prodMeUser?.devIdentityTestingAllowed), false);

      const prodFeeStatus = await httpRequest(prodPort, {
        method: 'GET',
        path: '/api/auth/registration-fee/status',
        token: prodConfirmTok
      });
      assert.equal(prodFeeStatus.status, 200);
      assert.equal(Boolean(prodFeeStatus.json?.devIdentityTestingAllowed), false);

      const prodDemoUser = { ...devDemoUser, devIdentityTestingAllowed: undefined };
      assert.equal(regFeeUtilsMod.getPostDemoConfirmationRedirect(), null);
      assert.equal(
        regFeeUtilsMod.getPostDemoConfirmationRedirect({
          devIdentityTestingAllowed: false,
          user: prodDemoUser
        }),
        null
      );
      assert.equal(authCtxMod.isWorkerDemoOnboardingPending(prodDemoUser), true);
      assert.equal(authCtxMod.getDefaultDashboardPath(prodDemoUser), '/dashboard');

      // 8c. UNPAID accounts remain restricted even if devIdentityTestingAllowed is true
      const unpaidUser = {
        ...devDemoUser,
        registrationFeeStatus: 'UNPAID' as const,
        registrationFeeMode: 'NONE' as const
      };
      assert.equal(authCtxMod.getDefaultDashboardPath(unpaidUser), '/registration-fee');

      // 8d. Unverified email or phone cannot get redirect or backend flag
      for (const unverified of [
        { ...devDemoUser, emailVerified: false },
        { ...devDemoUser, phoneVerified: false },
        { ...devDemoUser, isLegacyAccount: true }
      ]) {
        assert.equal(
          regFeeUtilsMod.getPostDemoConfirmationRedirect({
            devIdentityTestingAllowed: true,
            user: unverified
          }),
          null
        );
      }
      assert.equal(
        authCtxMod.getDefaultDashboardPath({ ...devDemoUser, emailVerified: false }),
        '/verify-email'
      );
      assert.equal(
        authCtxMod.getDefaultDashboardPath({ ...devDemoUser, phoneVerified: false }),
        '/verify-phone'
      );

      const noPhoneMe = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/auth/me',
        token: makeToken('demo-no-phone', 'USER')
      });
      assert.equal(noPhoneMe.status, 200);
      assert.equal(Boolean((noPhoneMe.json?.user as Record<string, unknown>)?.devIdentityTestingAllowed), false);

      const noPhoneFeeStatus = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/auth/registration-fee/status',
        token: makeToken('demo-no-phone', 'USER')
      });
      assert.equal(noPhoneFeeStatus.status, 200);
      assert.equal(Boolean(noPhoneFeeStatus.json?.devIdentityTestingAllowed), false);

      // 8e. Dashboard remains restricted via backend overview endpoint even for dev DEMO_COMPLETED
      const devOverviewAfterConfirm = await httpRequest(devPort, {
        method: 'GET',
        path: '/api/applicant/overview',
        token: devConfirmTok
      });
      assert.equal(devOverviewAfterConfirm.status, 403);
      assert.equal(devOverviewAfterConfirm.json?.code, 'ONBOARDING_REQUIRED');
      assert.equal(devOverviewAfterConfirm.json?.isPaid, false);

      // 8f. Static check on RegistrationFeePage & DashboardLayout
      const regFeePageSrc = fs.readFileSync(
        path.join(origCwd, 'src', 'auth', 'RegistrationFeePage.tsx'),
        'utf8'
      );
      assert.match(regFeePageSrc, /getPostDemoConfirmationRedirect\(/);
      assert.match(regFeePageSrc, /devIdentityTestingAllowed/);
      const dashboardLayoutSrc = fs.readFileSync(
        path.join(origCwd, 'src', 'dashboard', 'DashboardLayout.tsx'),
        'utf8'
      );
      assert.match(dashboardLayoutSrc, /Dashboard Access Restricted/);
      assert.match(dashboardLayoutSrc, /user\.devIdentityTestingAllowed === true/);
    } finally {
      if (prevDemoModeEnv === undefined) {
        delete process.env.REGISTRATION_FEE_DEMO_MODE;
      } else {
        process.env.REGISTRATION_FEE_DEMO_MODE = prevDemoModeEnv;
      }
    }

    console.log('ALL identityDevTestingAccess tests passed!');
  } finally {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('identityDevTestingAccess test failed:', err);
  process.exit(1);
});
