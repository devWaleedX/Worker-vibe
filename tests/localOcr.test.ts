import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-local-ocr-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_HMAC_SECRET = 'test-local-ocr-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates a crisp, high-contrast synthetic document image purely in memory
 * using sharp's SVG renderer. Never uses real identity documents.
 */
async function makeSyntheticTextImage(
  lines: string[],
  opts: { format?: 'png' | 'jpeg'; width?: number; height?: number; fontSize?: number; fontFamily?: string } = {}
): Promise<Buffer> {
  const width = opts.width ?? 1400;
  const height = opts.height ?? Math.max(420, 120 + lines.length * 64);
  const fontSize = opts.fontSize ?? 36;
  const fontFamily = opts.fontFamily ?? 'DejaVu Sans Mono, JetBrains Mono, Liberation Mono, monospace';
  const format = opts.format ?? 'png';

  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="56" y="${96 + idx * 62}" font-family="${escapeXml(fontFamily)}" font-size="${fontSize}" font-weight="700" fill="#111111">${escapeXml(line)}</text>`
    )
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="${width - 40}" height="${height - 40}" fill="none" stroke="#222222" stroke-width="4"/>
  ${textEls}
</svg>`;

  const img = sharp(Buffer.from(svg));
  return format === 'jpeg' ? img.jpeg({ quality: 95 }).toBuffer() : img.png().toBuffer();
}

async function makeNoiseImage(width = 600, height = 380): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73) % 256;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 70 }).toBuffer();
}

async function makeValidSelfie(): Promise<Buffer> {
  const width = 400;
  const height = 400;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const stripe = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) * 110;
      raw[idx] = Math.round((x * 200) / width) + 20;
      raw[idx + 1] = Math.round((y * 200) / height) + 20;
      raw[idx + 2] = 40 + stripe;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

function mrzCheckDigit(field: string): string {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    const v =
      ch >= '0' && ch <= '9'
        ? ch.charCodeAt(0) - 48
        : ch >= 'A' && ch <= 'Z'
          ? ch.charCodeAt(0) - 55
          : 0;
    sum += v * weights[i % 3];
  }
  return String(sum % 10);
}

function buildTd3MrzLines(params: {
  country: string;
  surname: string;
  given: string;
  passportNumber: string;
  dobYyMmDd: string;
  expiryYyMmDd: string;
}): [string, string] {
  const country = params.country.toUpperCase().padEnd(3, '<').slice(0, 3);
  const namePart = `${params.surname.toUpperCase()}<<${params.given.toUpperCase().replace(/\s+/g, '<')}`;
  const line1 = (`P<${country}${namePart}`).padEnd(44, '<').slice(0, 44);
  const docField = params.passportNumber.toUpperCase().padEnd(9, '<').slice(0, 9);
  const dobCheck = mrzCheckDigit(params.dobYyMmDd);
  const expCheck = mrzCheckDigit(params.expiryYyMmDd);
  const docCheck = mrzCheckDigit(docField);
  const optionalData = '<'.repeat(14);
  const optionalCheck = mrzCheckDigit(optionalData);
  const docAndCheck = `${docField}${docCheck}`;
  const dobAndCheck = `${params.dobYyMmDd}${dobCheck}`;
  const expAndCheck = `${params.expiryYyMmDd}${expCheck}`;
  const optAndCheck = `${optionalData}${optionalCheck}`;
  const compositeCheck = mrzCheckDigit(`${docAndCheck}${dobAndCheck}${expAndCheck}${optAndCheck}`);
  const line2 = `${docAndCheck}${country}${dobAndCheck}M${expAndCheck}${optAndCheck}${compositeCheck}`;
  return [line1, line2];
}

async function runTests() {
  try {
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');
    const ocrMod = await import('../src/server/localOcr.ts');

    const db = await dbMod.getDb();
    const storageDir = path.join(tmpDir, 'private_storage', 'identity');
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      baseDir: storageDir,
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });

    const fixedNow = new Date('2026-12-26T08:00:00.000Z');
    const paidAt = '2026-12-20T08:00:00.000Z';
    const deadlineAt = '2027-01-19T08:00:00.000Z';

    const seedPaidWorker = (id: string) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, 'USER', 'PK', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING',
                  'PAID', 'LIVE', ?, ?, ?, ?)`,
        [id, `${id}@example.test`, id, paidAt, deadlineAt, paidAt, paidAt]
      );
    };

    // 1. Local asset resolution checks (strictly local, zero CDN URLs)
    const defaultAssets = ocrMod.resolveLocalOcrAssets();
    assert.equal(defaultAssets.available, true, `Expected local English OCR assets to be available: ${defaultAssets.reason}`);
    assert.equal(defaultAssets.language, 'eng');
    assert.ok(defaultAssets.workerPath && fs.existsSync(defaultAssets.workerPath));
    assert.ok(defaultAssets.coreDir && fs.existsSync(defaultAssets.coreDir));
    assert.ok(defaultAssets.langPath && fs.existsSync(defaultAssets.langPath));

    // Reject remote URL overrides
    const remoteLangAssets = ocrMod.resolveLocalOcrAssets({
      langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0'
    });
    assert.equal(remoteLangAssets.available, false);
    assert.match(String(remoteLangAssets.reason), /forbidden|local/i);

    const fileUrlAssets = ocrMod.resolveLocalOcrAssets({
      langPath: 'file:///tmp/eng'
    });
    assert.equal(fileUrlAssets.available, false);

    // Missing language data directory & unsupported Urdu language (evaluated separately, not enabled)
    const emptyLangDir = path.join(tmpDir, 'empty-lang');
    fs.mkdirSync(emptyLangDir, { recursive: true });
    const missingLangAssets = ocrMod.resolveLocalOcrAssets({ langPath: emptyLangDir });
    assert.equal(missingLangAssets.available, false);
    assert.match(String(missingLangAssets.reason), /missing/i);

    const urduAssets = ocrMod.resolveLocalOcrAssets({ language: 'urd', verifyGzipStream: true });
    assert.equal(urduAssets.available, true, 'Verified local Urdu pack should be available');
    const unverifiedAraAssets = ocrMod.resolveLocalOcrAssets({ language: 'ara' });
    assert.equal(unverifiedAraAssets.available, false, 'Arabic must not be enabled without verified local language data');

    // Remote workerPath/coreDir must also be rejected cleanly by shared runtime validator
    const remoteWorkerAssets = ocrMod.resolveLocalOcrAssets({
      workerPath: 'https://cdn.example.com/worker.js'
    });
    assert.equal(remoteWorkerAssets.available, false);
    assert.match(String(remoteWorkerAssets.reason), /local filesystem/i);

    const remoteCoreAssets = ocrMod.resolveLocalOcrAssets({
      coreDir: 'file:///tmp/core'
    });
    assert.equal(remoteCoreAssets.available, false);
    assert.match(String(remoteCoreAssets.reason), /local filesystem/i);

    // extract() must fail closed to UNAVAILABLE for invalid runtime assets and unverified explicit language
    const dummyImg = Buffer.from([1, 2, 3]);
    const badWorkerExtractor = ocrMod.createLocalTesseractOcrExtractor({
      workerPath: 'https://cdn.example.com/worker.js'
    });
    const badWorkerRes = await badWorkerExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: dummyImg
    });
    assert.equal(badWorkerRes.status, 'UNAVAILABLE');

    const badCoreExtractor = ocrMod.createLocalTesseractOcrExtractor({
      coreDir: emptyLangDir
    });
    const badCoreRes = await badCoreExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: dummyImg
    });
    assert.equal(badCoreRes.status, 'UNAVAILABLE');

    const explicitUnverifiedExtractor = ocrMod.createLocalTesseractOcrExtractor({
      language: 'ara'
    });
    const explicitUnverifiedRes = await explicitUnverifiedExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: dummyImg
    });
    assert.equal(explicitUnverifiedRes.status, 'UNAVAILABLE');

    // PASSPORT must ignore explicit non-English language override and stay strictly English-only
    const passportOverrideExtractor = ocrMod.createLocalTesseractOcrExtractor({
      language: 'ara'
    });
    const passportOverrideRes = await passportOverrideExtractor.extract({
      documentType: 'PASSPORT',
      documentCountry: 'PK',
      frontOrDataPage: dummyImg
    });
    // Should pass asset/language checks (English) and fail honestly on invalid image buffer
    assert.equal(passportOverrideRes.status, 'UNREADABLE');

    // 2. Unit tests for parser & date/country normalization
    assert.equal(ocrMod.parseOcrDateToIso('15.03.1994', 'dob'), '1994-03-15');
    assert.equal(ocrMod.parseOcrDateToIso('01 JAN 2032', 'expiry'), '2032-01-01');
    assert.equal(ocrMod.parseOcrDateToIso('2030-11-20', 'expiry'), '2030-11-20');
    assert.equal(ocrMod.parseOcrDateToIso('30.02.2025', 'expiry'), null);
    assert.equal(ocrMod.normalizeCountryCodeOrName('Islamic Republic of Pakistan'), 'PK');
    assert.equal(ocrMod.normalizeCountryCodeOrName('PAK'), 'PK');

    // Missing fields are NEVER invented
    const partialParse = ocrMod.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: 'PAKISTAN\nName: Tariq Mahmood\n',
      confidencePercent: 88
    });
    assert.equal(partialParse.isUnreadable, false);
    assert.equal(partialParse.fields.legalFullName, 'Tariq Mahmood');
    assert.equal(partialParse.fields.documentNumber, null);
    assert.equal(partialParse.fields.dateOfBirth, null);
    assert.equal(partialParse.fields.expiryDate, null);
    assert.equal(partialParse.fields.documentCountry, 'PK');

    // Low confidence text is NOT treated as verified fields
    const lowConfParse = ocrMod.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: 'Name: Uncertain Guess\nIdentity Number: 42101-1234567-1',
      confidencePercent: 20
    });
    assert.equal(lowConfParse.isUnreadable, true);
    assert.equal(lowConfParse.fields.legalFullName, null);
    assert.equal(lowConfParse.fields.documentNumber, null);

    // 3. Guard globalThis.fetch to prove ZERO external network calls happen during real OCR
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('External fetch must NEVER be called during local OCR');
    }) as typeof fetch;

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

    try {
      const extractor = ocrMod.createLocalTesseractOcrExtractor({
        maxConcurrency: 2,
        jobTimeoutMs: 25_000
      });

      // 3a. Synthetic National ID / CNIC front (all 5 fields)
      const cnicFront = await makeSyntheticTextImage([
        'PAKISTAN',
        'NATIONAL IDENTITY CARD',
        'Name: Amina Tariq',
        'Father Name: Tariq Mahmood',
        'Identity Number: 42101-7654321-2',
        'Date of Birth: 15.03.1994',
        'Date of Expiry: 15.03.2032'
      ]);
      const cnicRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: cnicFront
      });
      assert.equal(cnicRes.status, 'EXTRACTED', `CNIC OCR failed: ${JSON.stringify(cnicRes)}`);
      if (cnicRes.status === 'EXTRACTED') {
        assert.equal(cnicRes.engine, ocrMod.LOCAL_OCR_ENGINE_NAME);
        assert.equal(cnicRes.fields.legalFullName, 'Amina Tariq');
        assert.equal(cnicRes.fields.documentNumber, '42101-7654321-2');
        assert.equal(cnicRes.fields.dateOfBirth, '1994-03-15');
        assert.equal(cnicRes.fields.expiryDate, '2032-03-15');
        assert.equal(cnicRes.fields.documentCountry, 'PK');
        assert.equal('rawText' in cnicRes, false, 'rawText must never be returned');
      }

      // 3b. Synthetic Passport data page with ICAO TD3 MRZ
      const [mrz1, mrz2] = buildTd3MrzLines({
        country: 'PAK',
        surname: 'KHAN',
        given: 'ZAIN',
        passportNumber: 'AB1234567',
        dobYyMmDd: '920820',
        expiryYyMmDd: '310819'
      });
      const passportImg = await makeSyntheticTextImage(
        [
          'PASSPORT',
          'Country: Pakistan',
          'Surname: KHAN',
          'Given Names: ZAIN',
          'Passport No: AB1234567',
          'Date of Birth: 20 AUG 1992',
          'Date of Expiry: 19 AUG 2031',
          mrz1,
          mrz2
        ],
        { width: 1600, fontSize: 30 }
      );
      const passportRes = await extractor.extract({
        documentType: 'PASSPORT',
        frontOrDataPage: passportImg
      });
      assert.equal(passportRes.status, 'EXTRACTED');
      if (passportRes.status === 'EXTRACTED') {
        assert.equal(passportRes.fields.documentNumber, 'AB1234567');
        assert.equal(passportRes.fields.dateOfBirth, '1992-08-20');
        assert.equal(passportRes.fields.expiryDate, '2031-08-19');
        assert.equal(passportRes.fields.documentCountry, 'PK');
        assert.match(String(passportRes.fields.legalFullName), /ZAIN.*KHAN/i);
      }

      // 3c. Synthetic Driver's License front image
      const dlImg = await makeSyntheticTextImage([
        'DRIVING LICENSE',
        'Country: PAKISTAN',
        'Name: Sana Malik',
        'License No: DL-998877',
        'DOB: 12-06-1995',
        'Valid Thru: 12-06-2030'
      ]);
      const dlRes = await extractor.extract({
        documentType: 'DRIVERS_LICENSE',
        frontOrDataPage: dlImg
      });
      assert.equal(dlRes.status, 'EXTRACTED');
      if (dlRes.status === 'EXTRACTED') {
        assert.equal(dlRes.fields.legalFullName, 'Sana Malik');
        assert.equal(dlRes.fields.documentNumber, 'DL-998877');
        assert.equal(dlRes.fields.dateOfBirth, '1995-06-12');
        assert.equal(dlRes.fields.expiryDate, '2030-06-12');
        assert.equal(dlRes.fields.documentCountry, 'PK');
      }

      // 3d. Back-image expiry extraction fallback
      const cnicFrontNoExpiry = await makeSyntheticTextImage([
        'PAKISTAN',
        'Name: Omar Farooq',
        'Identity Number: 35202-1122334-5',
        'Date of Birth: 04.07.1991'
      ]);
      const cnicBackExpiry = await makeSyntheticTextImage([
        'ISLAMIC REPUBLIC OF PAKISTAN',
        'Date of Expiry: 04.07.2033'
      ]);
      const combinedRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: cnicFrontNoExpiry,
        backImage: cnicBackExpiry
      });
      assert.equal(combinedRes.status, 'EXTRACTED');
      if (combinedRes.status === 'EXTRACTED') {
        assert.equal(combinedRes.fields.documentNumber, '35202-1122334-5');
        assert.equal(combinedRes.fields.expiryDate, '2033-07-04');
      }

      // 3e. Unreadable / invalid / oversized images
      const corruptRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: Buffer.from('not-a-valid-image-payload')
      });
      assert.equal(corruptRes.status, 'UNREADABLE');

      const noiseImg = await makeNoiseImage();
      const noiseRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: noiseImg
      });
      assert.equal(noiseRes.status, 'UNREADABLE', `Noise image should be UNREADABLE, got ${JSON.stringify(noiseRes)}`);

      const oversizedRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: Buffer.alloc(ocrMod.LOCAL_OCR_MAX_INPUT_BYTES + 1, 0x01)
      });
      assert.equal(oversizedRes.status, 'UNREADABLE');

      // 3f. Unavailable engine when language data missing
      const missingExtractor = ocrMod.createLocalTesseractOcrExtractor({
        langPath: emptyLangDir
      });
      const unavailRes = await missingExtractor.extract({
        documentType: 'NATIONAL_ID',
        frontOrDataPage: cnicFront
      });
      assert.equal(unavailRes.status, 'UNAVAILABLE');

      // 3g. Concurrency safety (4 simultaneous jobs with maxConcurrency: 1)
      const serialExtractor = ocrMod.createLocalTesseractOcrExtractor({
        maxConcurrency: 1,
        maxQueueSize: 4
      });
      const batch = await Promise.all([
        serialExtractor.extract({ documentType: 'NATIONAL_ID', frontOrDataPage: cnicFront }),
        serialExtractor.extract({ documentType: 'DRIVERS_LICENSE', frontOrDataPage: dlImg }),
        serialExtractor.extract({ documentType: 'NATIONAL_ID', frontOrDataPage: cnicFront }),
        serialExtractor.extract({ documentType: 'DRIVERS_LICENSE', frontOrDataPage: dlImg })
      ]);
      assert.ok(batch.every((r) => r.status === 'EXTRACTED'));

      // 4. End-to-end integration via submitWorkerIdentityVerification (default real Tesseract OCR!)
      const selfie = await makeValidSelfie();
      const cnicBackSimple = await makeSyntheticTextImage(['SAMPLE BACK CARD', 'PAKISTAN']);
      const cnicBackMatching = await makeSyntheticTextImage([
        'ISLAMIC REPUBLIC OF PAKISTAN',
        'Identity Number: 42101-7654321-2'
      ]);

      // 4a. Valid matching CNIC + matching back + future expiry -> all required local checks PASS -> APPROVED (Option A), paid checks stay PROVIDER_NOT_CONFIGURED
      seedPaidWorker('ocr-match');
      const matchSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-match',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Amina Tariq',
          dateOfBirth: '1994-03-15',
          documentCountry: 'PK',
          documentNumber: '42101-7654321-2'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: cnicFront },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackMatching },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
      });
      assert.equal(matchSubmit.ok, true);
      if (matchSubmit.ok) {
        assert.equal(matchSubmit.data.status, 'APPROVED', 'All passing local checks must approve under Option A');
        const byName = new Map(matchSubmit.data.checks.map((c) => [c.check, c]));
        assert.equal(byName.get('LOCAL_OCR_EXTRACTION')?.outcome, 'PASS');
        assert.equal(byName.get('DOCUMENT_EXPIRY_CHECK')?.outcome, 'PASS');
        assert.equal(byName.get('EXTRACTED_DETAILS_COMPARISON')?.outcome, 'PASS');
        assert.equal(byName.get('DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome, 'PASS');
        assert.equal(byName.get('FACE_MATCH')?.outcome, 'PROVIDER_NOT_CONFIGURED');
        assert.equal(byName.get('DUPLICATE_FACE_DETECTION')?.outcome, 'PROVIDER_NOT_CONFIGURED');
        assert.equal(byName.get('LIVENESS_DETECTION')?.outcome, 'PROVIDER_NOT_CONFIGURED');
        assert.equal(byName.get('DOCUMENT_AUTHENTICITY')?.outcome, 'PROVIDER_NOT_CONFIGURED');
        assert.match(matchSubmit.data.decisionReason, /authenticity/i);
        const serialized = JSON.stringify(matchSubmit.data);
        assert.equal(serialized.includes('42101-7654321-2'), false, 'CNIC must not appear in submit response');
        assert.equal(serialized.includes('4210176543212'), false, 'Normalized CNIC must not appear in submit response');
        assert.equal(serialized.includes('rawText'), false);
        assert.equal(/manual\s+(admin\s+)?review/i.test(serialized), false);
      }

      // 4b. Mismatched details -> EXTRACTED_DETAILS_COMPARISON=FAIL (BLOCKING) -> RESUBMISSION_REQUIRED
      seedPaidWorker('ocr-mismatch');
      const mismatchSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-mismatch',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Different Person',
          dateOfBirth: '1988-01-01',
          documentCountry: 'US',
          documentNumber: '42101-9999999-9'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: cnicFront },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackSimple },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
      });
      assert.equal(mismatchSubmit.ok, true);
      if (mismatchSubmit.ok) {
        assert.equal(mismatchSubmit.data.status, 'RESUBMISSION_REQUIRED');
        const cmp = mismatchSubmit.data.checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON');
        assert.equal(cmp?.outcome, 'FAIL');
        assert.equal(cmp?.severity, 'BLOCKING');
        assert.match(String(cmp?.reason), /date of birth/);
        assert.match(String(cmp?.reason), /legal full name/);
        assert.match(String(cmp?.reason), /document number/);
        assert.match(String(cmp?.reason), /issuing country/);
        assert.equal(String(cmp?.reason).includes('42101'), false);
        assert.equal(String(cmp?.reason).includes('Amina'), false);
      }

      // 4c. Expired document -> DOCUMENT_EXPIRY_CHECK=FAIL (BLOCKING) -> RESUBMISSION_REQUIRED
      const expiredCnic = await makeSyntheticTextImage([
        'PAKISTAN',
        'Name: Hassan Raza',
        'Identity Number: 37405-5544332-1',
        'Date of Birth: 10.05.1990',
        'Date of Expiry: 10.05.2022'
      ]);
      seedPaidWorker('ocr-expired');
      const expiredSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-expired',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Hassan Raza',
          dateOfBirth: '1990-05-10',
          documentCountry: 'PK',
          documentNumber: '37405-5544332-1'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: expiredCnic },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackSimple },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
      });
      assert.equal(expiredSubmit.ok, true);
      if (expiredSubmit.ok) {
        assert.equal(expiredSubmit.data.status, 'RESUBMISSION_REQUIRED');
        const expChk = expiredSubmit.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK');
        assert.equal(expChk?.outcome, 'FAIL');
        assert.equal(expChk?.severity, 'BLOCKING');
      }

      // 4d. Missing fields -> LOCAL_OCR_EXTRACTION=INCONCLUSIVE, EXPIRY=INCONCLUSIVE, status=RESUBMISSION_REQUIRED
      const incompleteCnic = await makeSyntheticTextImage([
        'PAKISTAN',
        'Name: Nadia Qureshi'
      ]);
      seedPaidWorker('ocr-partial');
      const partialSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-partial',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Nadia Qureshi',
          dateOfBirth: '1996-02-14',
          documentCountry: 'PK',
          documentNumber: '61101-2233445-6'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: incompleteCnic },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackSimple },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
      });
      assert.equal(partialSubmit.ok, true);
      if (partialSubmit.ok) {
        assert.equal(partialSubmit.data.status, 'RESUBMISSION_REQUIRED');
        const byName = new Map(partialSubmit.data.checks.map((c) => [c.check, c]));
        assert.equal(byName.get('LOCAL_OCR_EXTRACTION')?.outcome, 'INCONCLUSIVE');
        assert.equal(byName.get('DOCUMENT_EXPIRY_CHECK')?.outcome, 'INCONCLUSIVE');
        assert.equal(/manual\s+(admin\s+)?review/i.test(JSON.stringify(partialSubmit.data)), false);
      }

      // 4e. Unreadable noisy image -> LOCAL_OCR_EXTRACTION=FAIL (BLOCKING) -> RESUBMISSION_REQUIRED
      seedPaidWorker('ocr-unreadable');
      const unreadableSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-unreadable',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Blurry Image User',
          dateOfBirth: '1995-04-04',
          documentCountry: 'PK',
          documentNumber: '42201-6677889-0'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.jpg', declaredMimeType: 'image/jpeg', buffer: noiseImg },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackSimple },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
      });
      assert.equal(unreadableSubmit.ok, true);
      if (unreadableSubmit.ok) {
        assert.equal(unreadableSubmit.data.status, 'RESUBMISSION_REQUIRED');
        const ocrChk = unreadableSubmit.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
        assert.equal(ocrChk?.outcome, 'FAIL');
        assert.equal(ocrChk?.severity, 'BLOCKING');
      }

      // 4f. Missing language data -> INCONCLUSIVE & RESUBMISSION_REQUIRED (never crashes)
      seedPaidWorker('ocr-missing-lang');
      const missingLangSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'ocr-missing-lang',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Offline Test',
          dateOfBirth: '1993-09-09',
          documentCountry: 'PK',
          documentNumber: '42101-8899001-2'
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: cnicFront },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: cnicBackSimple },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfie }
        ],
        deps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          ocrExtractor: missingExtractor,
          now: () => fixedNow
        }
      });
      assert.equal(missingLangSubmit.ok, true);
      if (missingLangSubmit.ok) {
        assert.equal(missingLangSubmit.data.status, 'RESUBMISSION_REQUIRED');
        const ocrChk = missingLangSubmit.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION');
        assert.equal(ocrChk?.outcome, 'INCONCLUSIVE');
        assert.equal(/manual\s+(admin\s+)?review/i.test(JSON.stringify(missingLangSubmit.data)), false);
      }
    } finally {
      console.log = origLog;
      console.info = origInfo;
      console.warn = origWarn;
      console.error = origError;
      globalThis.fetch = originalFetch;
    }

    // 5. Privacy & offline guarantees
    assert.equal(fetchCalls, 0, 'Local OCR must make ZERO external fetch() calls');

    const joinedLogs = capturedLogs.join('\n');
    for (const sensitive of [
      '42101-7654321-2',
      '4210176543212',
      'AB1234567',
      'DL-998877',
      '35202-1122334-5',
      '37405-5544332-1',
      'Amina Tariq',
      '1994-03-15',
      '15.03.1994',
      'ZAIN',
      'Sana Malik',
      'Hassan Raza'
    ]) {
      assert.equal(joinedLogs.includes(sensitive), false, `Sensitive value leaked to logs: ${sensitive}`);
    }

    // No stray .traineddata files cached to disk and no public/dist directories created
    assert.equal(fs.existsSync(path.join(tmpDir, 'eng.traineddata')), false, 'OCR must not write traineddata cache to cwd');
    assert.equal(fs.existsSync(path.join(tmpDir, 'public')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'dist')), false);

    // Check DB identity_verification_checks table stores zero CNIC numbers / raw OCR text
    const persistedChecks = JSON.stringify(
      dbMod.queryAll(db, `SELECT check_name, outcome, severity, reason FROM identity_verification_checks`)
    );
    assert.equal(persistedChecks.includes('42101-7654321-2'), false);
    assert.equal(persistedChecks.includes('4210176543212'), false);
    assert.equal(persistedChecks.includes('Amina Tariq'), false);
    assert.equal(persistedChecks.includes('1994-03-15'), false);

    console.log('PASS: localOcr tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
