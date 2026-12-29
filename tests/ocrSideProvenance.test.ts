import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-ocr-p6b-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-ocr-p6b-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-ocr-p6b-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function makeSyntheticTextImage(lines: string[]): Promise<Buffer> {
  const width = 1280;
  const lineHeight = 72;
  const height = Math.max(420, 120 + lines.length * lineHeight);
  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="64" y="${108 + idx * lineHeight}" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="bold" fill="#000000">${escapeXml(line)}</text>`
    )
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${textEls}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function makeNoiseImage(): Promise<Buffer> {
  const width = 400;
  const height = 260;
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73 + 17) % 256;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function makeSelfiePlaceholder(): Promise<Buffer> {
  const width = 420;
  const height = 300;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const checker = ((Math.floor(x / 24) + Math.floor(y / 24)) % 2) * 110;
      raw[idx] = (x * 255) / width;
      raw[idx + 1] = (y * 255) / height;
      raw[idx + 2] = 45 + checker;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function mrzCheckDigit(field: string): string {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    let val = 0;
    if (ch >= '0' && ch <= '9') val = ch.charCodeAt(0) - 48;
    else if (ch >= 'A' && ch <= 'Z') val = ch.charCodeAt(0) - 55;
    sum += val * weights[i % 3];
  }
  return String(sum % 10);
}

function buildTd3Lines(): [string, string] {
  const l1 = 'P<PAK' + 'TARIQ<<AMINA'.padEnd(39, '<');
  const docNum = 'AB1234567';
  const docCd = mrzCheckDigit(docNum);
  const nat = 'PAK';
  const dob = '940315';
  const dobCd = mrzCheckDigit(dob);
  const sex = 'F';
  const exp = '320315';
  const expCd = mrzCheckDigit(exp);
  const opt = '<<<<<<<<<<<<<<';
  const optCd = mrzCheckDigit(opt);
  const compPayload = docNum + docCd + dob + dobCd + exp + expCd + opt + optCd;
  const compCd = mrzCheckDigit(compPayload);
  const l2 = `${docNum}${docCd}${nat}${dob}${dobCd}${sex}${exp}${expCd}${opt}${optCd}${compCd}`;
  assert.equal(l1.length, 44);
  assert.equal(l2.length, 44);
  return [l1, l2];
}

async function runTests() {
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;
  const intercept = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };
  console.log = intercept;
  console.info = intercept;
  console.warn = intercept;
  console.error = intercept;

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('External network fetch forbidden during local OCR');
  }) as typeof fetch;

  try {
    const ocrMod = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const extractor = ocrMod.createLocalTesseractOcrExtractor();

    // =========================================================================
    // 1. Unit tests for parseIdentityOcrText provenance accuracy
    // =========================================================================
    const cnicParse = ocrMod.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: [
        'PAKISTAN',
        'Name: Amina Tariq',
        'Identity Number: 42101-7654321-2',
        'Date of Birth: 15.03.1994',
        'Date of Expiry: 15.03.2032'
      ].join('\n'),
      confidencePercent: 92,
      side: 'front'
    });
    assert.equal(cnicParse.provenance.legalFullName?.side, 'front');
    assert.equal(cnicParse.provenance.legalFullName?.source, 'labeled_text');
    assert.equal(cnicParse.provenance.legalFullName?.confidence, 0.92);
    assert.equal(cnicParse.provenance.documentNumber?.side, 'front');
    assert.equal(cnicParse.provenance.documentNumber?.source, 'country_pattern');
    assert.equal(cnicParse.provenance.documentNumber?.checkDigitValidated, undefined);
    assert.equal(cnicParse.provenance.dateOfBirth?.side, 'front');
    assert.equal(cnicParse.provenance.dateOfBirth?.source, 'labeled_text');
    assert.equal(cnicParse.provenance.expiryDate?.side, 'front');
    assert.equal(cnicParse.provenance.documentCountry?.side, 'front');
    assert.equal(cnicParse.provenance.documentCountry?.source, 'country_pattern');

    // Non-finite confidence MUST produce null provenance confidence (never invented!)
    const nanConfParse = ocrMod.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: 'Name: Test Person\nIdentity Number: 42101-1234567-1',
      confidencePercent: Number.NaN,
      minFieldConfidence: 0
    });
    assert.equal(nanConfParse.provenance.legalFullName?.confidence, null);
    assert.equal(nanConfParse.provenance.documentNumber?.confidence, null);

    // Valid TD3 MRZ marks checkDigitValidated=true ONLY on check-digit-covered fields
    const [td3L1, td3L2] = buildTd3Lines();
    const mrzParse = ocrMod.parseIdentityOcrText({
      documentType: 'PASSPORT',
      rawText: [td3L1, td3L2].join('\n'),
      confidencePercent: 85,
      side: 'data_page'
    });
    assert.equal(mrzParse.mrzStatus, 'VALID');
    assert.equal(mrzParse.provenance.documentNumber?.source, 'mrz_td3');
    assert.equal(mrzParse.provenance.documentNumber?.side, 'data_page');
    assert.equal(mrzParse.provenance.documentNumber?.checkDigitValidated, true);
    assert.equal(mrzParse.provenance.dateOfBirth?.checkDigitValidated, true);
    assert.equal(mrzParse.provenance.expiryDate?.checkDigitValidated, true);
    assert.equal(mrzParse.provenance.legalFullName?.source, 'mrz_td3');
    assert.equal(mrzParse.provenance.legalFullName?.checkDigitValidated, undefined);
    assert.equal(mrzParse.provenance.nationality?.source, 'mrz_td3');
    assert.equal(mrzParse.provenance.nationality?.checkDigitValidated, undefined);
    assert.equal(mrzParse.provenance.sex?.source, 'mrz_td3');

    // =========================================================================
    // 2. Front contains ALL 5 core fields -> back is STILL scanned independently!
    // =========================================================================
    const fullFrontImg = await makeSyntheticTextImage([
      'PAKISTAN',
      'Name: Amina Tariq',
      'Identity Number: 42101-7654321-2',
      'Date of Birth: 15.03.1994',
      'Date of Expiry: 15.03.2032'
    ]);
    const backDifferentImg = await makeSyntheticTextImage([
      'PAKISTAN',
      'Name: Omar Farooq',
      'Identity Number: 35202-1122334-5',
      'Date of Expiry: 04.07.2033'
    ]);

    const bothRes = await extractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: fullFrontImg,
      backImage: backDifferentImg
    });
    assert.equal(bothRes.status, 'EXTRACTED');
    if (bothRes.status === 'EXTRACTED') {
      assert.ok(bothRes.sides?.primary, 'Primary side result must be retained');
      assert.ok(bothRes.sides?.back, 'Back side MUST be scanned even when front has all 5 fields');
      assert.equal(bothRes.sides.primary.side, 'front');
      assert.equal(bothRes.sides.primary.status, 'EXTRACTED');
      assert.equal(bothRes.sides.back.side, 'back');
      assert.equal(bothRes.sides.back.status, 'EXTRACTED');

      // Separate independent values preserved without silent loss
      assert.equal(bothRes.sides.primary.result?.fields.documentNumber, '42101-7654321-2');
      assert.equal(bothRes.sides.back.result?.fields.documentNumber, '35202-1122334-5');
      assert.equal(bothRes.sides.primary.result?.provenance?.documentNumber?.side, 'front');
      assert.equal(bothRes.sides.back.result?.provenance?.documentNumber?.side, 'back');
      assert.equal(bothRes.sides.primary.result?.fields.legalFullName, 'Amina Tariq');
      assert.equal(bothRes.sides.back.result?.fields.legalFullName, 'Omar Farooq');

      // Aggregate provenance accurately points to the side supplying each aggregate field
      assert.equal(bothRes.provenance?.documentNumber?.side, 'front');
      assert.equal(bothRes.provenance?.expiryDate?.side, 'front');
    }

    // =========================================================================
    // 3. Field filled from back retains side: 'back' provenance
    // =========================================================================
    const frontMissingExpiry = await makeSyntheticTextImage([
      'PAKISTAN',
      'Name: Omar Farooq',
      'Identity Number: 35202-1122334-5',
      'Date of Birth: 04.07.1991'
    ]);
    const backWithExpiry = await makeSyntheticTextImage([
      'PAKISTAN',
      'Date of Expiry: 04.07.2033'
    ]);
    const mergedRes = await extractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: frontMissingExpiry,
      backImage: backWithExpiry
    });
    assert.equal(mergedRes.status, 'EXTRACTED');
    if (mergedRes.status === 'EXTRACTED') {
      assert.equal(mergedRes.fields.expiryDate, '2033-07-04');
      assert.equal(mergedRes.provenance?.documentNumber?.side, 'front');
      assert.equal(mergedRes.provenance?.expiryDate?.side, 'back');
      assert.equal(mergedRes.sides?.primary.result?.fields.expiryDate, null);
      assert.equal(mergedRes.sides?.back?.result?.fields.expiryDate, '2033-07-04');
    }

    // =========================================================================
    // 4. Required back image unreadable / corrupt / oversized MUST NOT be ignored
    // =========================================================================
    const noiseImg = await makeNoiseImage();
    const unreadableBackRes = await extractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: fullFrontImg,
      backImage: noiseImg
    });
    assert.equal(unreadableBackRes.status, 'UNREADABLE');
    assert.equal(unreadableBackRes.sides?.primary.status, 'EXTRACTED');
    assert.equal(unreadableBackRes.sides?.back?.status, 'UNREADABLE');
    assert.match(unreadableBackRes.reason, /back/i);

    const corruptBackRes = await extractor.extract({
      documentType: 'DRIVERS_LICENSE',
      documentCountry: 'PK',
      frontOrDataPage: fullFrontImg,
      backImage: Buffer.from('not-a-valid-image-payload')
    });
    assert.equal(corruptBackRes.status, 'UNREADABLE');
    assert.equal(corruptBackRes.sides?.back?.status, 'UNREADABLE');

    const oversizedBackRes = await extractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: fullFrontImg,
      backImage: Buffer.alloc(ocrMod.LOCAL_OCR_MAX_INPUT_BYTES + 1, 0x01)
    });
    assert.equal(oversizedBackRes.status, 'UNREADABLE');
    assert.equal(oversizedBackRes.sides?.back?.status, 'UNREADABLE');

    // =========================================================================
    // 5. Optional PASSPORT back page failure does NOT invalidate data page
    //    AND English-only restriction remains enforced even with language override
    // =========================================================================
    const passportDataImg = await makeSyntheticTextImage([
      'PASSPORT',
      'PAKISTAN',
      'Name: Amina Tariq',
      'Passport No: AB1234567',
      'Date of Birth: 15.03.1994',
      'Date of Expiry: 15.03.2032'
    ]);
    const passportExtractorWithOverride = ocrMod.createLocalTesseractOcrExtractor({
      language: 'urd'
    });
    const passportOptBackFail = await passportExtractorWithOverride.extract({
      documentType: 'PASSPORT',
      documentCountry: 'PK',
      frontOrDataPage: passportDataImg,
      backImage: noiseImg
    });
    assert.equal(passportOptBackFail.status, 'EXTRACTED');
    if (passportOptBackFail.status === 'EXTRACTED') {
      assert.equal(passportOptBackFail.sides?.primary.side, 'data_page');
      assert.equal(passportOptBackFail.sides?.primary.status, 'EXTRACTED');
      assert.equal(passportOptBackFail.sides?.back?.side, 'back');
      assert.equal(passportOptBackFail.sides?.back?.status, 'UNREADABLE');
      assert.equal(passportOptBackFail.fields.documentNumber, 'AB1234567');
      assert.equal(passportOptBackFail.provenance?.documentNumber?.side, 'data_page');
    }

    // =========================================================================
    // 6. End-to-end integration: DB, API payload privacy, & optional passport back note
    // =========================================================================
    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const selfieImg = await makeSelfiePlaceholder();
    const fixedNow = new Date('2026-12-29T01:25:00.000Z');
    const paidAt = '2026-12-20T12:00:00.000Z';
    const deadlineAt = '2027-01-19T12:00:00.000Z';

    const seedWorker = (id: string) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          identity_verification_status, created_at, updated_at
        ) VALUES (?, ?, 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, 'NOT_STARTED', ?, ?)`,
        [id, `${id}@example.test`, paidAt, deadlineAt, paidAt, paidAt]
      );
    };

    // 6a. Required back image failing OCR MUST NOT approve NATIONAL_ID
    seedWorker('w-p6b-back-fail');
    const failBackSubmit = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-p6b-back-fail',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-7654321-2'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: fullFrontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: noiseImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: extractor, now: () => fixedNow }
    });
    assert.equal(failBackSubmit.ok, true);
    if (failBackSubmit.ok) {
      assert.equal(failBackSubmit.data.status, 'RESUBMISSION_REQUIRED');
      const ocrCheck = failBackSubmit.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
      assert.equal(ocrCheck?.outcome, 'FAIL');
      assert.match(ocrCheck?.reason ?? '', /back/i);
    }

    // 6b. Required back image timeout (FAILED) explicitly surfaced as INCONCLUSIVE
    seedWorker('w-p6b-back-timeout');
    const timeoutSpy = {
      engineName: 'spy-back-timeout',
      async extract() {
        return {
          status: 'FAILED' as const,
          reason: 'Local OCR timed out while processing the back document image. Please try resubmitting clearer images.',
          sides: {
            primary: { side: 'front' as const, status: 'EXTRACTED' as const, result: null },
            back: {
              side: 'back' as const,
              status: 'FAILED' as const,
              result: null,
              reason: 'Local OCR timed out while processing the back document image.'
            }
          }
        };
      }
    };
    const timeoutSubmit = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-p6b-back-timeout',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-8654321-2'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: fullFrontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backDifferentImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: timeoutSpy, now: () => fixedNow }
    });
    assert.equal(timeoutSubmit.ok, true);
    if (timeoutSubmit.ok) {
      assert.equal(timeoutSubmit.data.status, 'RESUBMISSION_REQUIRED');
      const ocrCheck = timeoutSubmit.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
      assert.equal(ocrCheck?.outcome, 'INCONCLUSIVE');
      assert.match(ocrCheck?.reason ?? '', /timed out.*back/i);
    }

    // 6c. Optional passport back failure noted truthfully without invalidating data page
    seedWorker('w-p6b-passport-opt');
    const passportSubmit = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-p6b-passport-opt',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: 'AB1234567'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'p.png', declaredMimeType: 'image/png', buffer: passportDataImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: noiseImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: extractor, now: () => fixedNow }
    });
    assert.equal(passportSubmit.ok, true);
    if (passportSubmit.ok) {
      const ocrCheck = passportSubmit.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
      assert.equal(ocrCheck?.outcome, 'PASS');
      assert.match(ocrCheck?.reason ?? '', /optional passport back image could not be read/i);
      assert.match(ocrCheck?.reason ?? '', /not treated as a match/i);
    }

    // 6d. Duplicate-image rejection (Phase 6A) remains intact
    seedWorker('w-p6b-dup');
    const dupSubmit = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-p6b-dup',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-9654321-2'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: fullFrontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: Buffer.from(fullFrontImg) },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: extractor, now: () => fixedNow }
    });
    assert.equal(dupSubmit.ok, true);
    if (dupSubmit.ok) {
      assert.equal(dupSubmit.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(
        dupSubmit.data.checks.find((c) => c.check === 'IMAGE_QUALITY_VALIDATION')?.outcome,
        'FAIL'
      );
    }

    // 6e. Zero sensitive plaintext, raw OCR text, or internal provenance/sides leaks
    assert.equal(fetchCalls, 0);
    const dbChecksJson = JSON.stringify(
      dbMod.queryAll(db, `SELECT check_name, outcome, severity, reason FROM identity_verification_checks`)
    );
    const allResponses = [failBackSubmit, timeoutSubmit, passportSubmit, dupSubmit];
    const responsesJson = JSON.stringify(allResponses);
    const responseChecksJson = JSON.stringify(
      allResponses.map((r) => (r.ok ? r.data.checks : []))
    );
    const logsJson = capturedLogs.join('\n');

    // Internal provenance/sides must never be exposed in API responses
    assert.equal(responsesJson.includes('"provenance"'), false, 'API response leaked provenance');
    assert.equal(responsesJson.includes('"sides"'), false, 'API response leaked sides');

    // Document numbers & unsubmitted back-side values must never appear anywhere
    for (const sensitive of [
      '42101-7654321-2',
      '4210176543212',
      '42101-8654321-2',
      '42101-9654321-2',
      '35202-1122334-5',
      'AB1234567',
      'Omar Farooq'
    ]) {
      assert.equal(dbChecksJson.includes(sensitive), false, `DB leaked ${sensitive}`);
      assert.equal(responsesJson.includes(sensitive), false, `API response leaked ${sensitive}`);
      assert.equal(logsJson.includes(sensitive), false, `Logs leaked ${sensitive}`);
    }

    // Submitted name & DOB must never appear in check reasons, DB checks, or logs
    for (const pii of ['Amina Tariq', '1994-03-15']) {
      assert.equal(dbChecksJson.includes(pii), false, `DB checks leaked ${pii}`);
      assert.equal(responseChecksJson.includes(pii), false, `Check reasons leaked ${pii}`);
      assert.equal(logsJson.includes(pii), false, `Logs leaked ${pii}`);
    }

    origLog('PASS: ocrSideProvenance tests');
  } finally {
    console.log = origLog;
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
    globalThis.fetch = originalFetch;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
