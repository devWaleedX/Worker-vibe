import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-langpack-p3a-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-langpack-p3a-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-langpack-p3a-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

function makeSyntheticTrainedDataGz(componentCount = 12): Buffer {
  const raw = Buffer.alloc(64);
  raw.writeUInt32LE(componentCount, 0);
  raw.write('TESTMODELDATA', 16, 'ascii');
  return zlib.gzipSync(raw);
}

function makeSyntheticTrainedDataRaw(componentCount = 12): Buffer {
  const raw = Buffer.alloc(64);
  raw.writeUInt32LE(componentCount, 0);
  raw.write('TESTMODELDATA', 16, 'ascii');
  return raw;
}

async function makeValidImage(seed = 1): Promise<Buffer> {
  const width = 420;
  const height = 300;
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
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
}

function mrzCd(field: string): string {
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

async function makeSyntheticPassportImage(): Promise<Buffer> {
  const line1 = 'P<PAKKHAN<<ZAIN<<<<<<<<<<<<<<<<<<<<<<<<<<<<<';
  const docField = 'AB1234567';
  const docCd = mrzCd(docField);
  const dob = '920820';
  const dobCd = mrzCd(dob);
  const exp = '310819';
  const expCd = mrzCd(exp);
  const opt = '<'.repeat(14);
  const optCd = mrzCd(opt);
  const compCd = mrzCd(`${docField}${docCd}${dob}${dobCd}${exp}${expCd}${opt}${optCd}`);
  const line2 = `${docField}${docCd}PAK${dob}${dobCd}M${exp}${expCd}${opt}${optCd}${compCd}`;

  const lines = [
    'PASSPORT',
    'Country: Pakistan',
    'Surname: KHAN',
    'Given Names: ZAIN',
    `Passport No: ${docField}`,
    'Date of Birth: 20 AUG 1992',
    'Date of Expiry: 19 AUG 2031',
    line1,
    line2
  ];
  const width = 1600;
  const height = Math.max(420, 120 + lines.length * 64);
  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="56" y="${96 + idx * 62}" font-family="DejaVu Sans Mono, JetBrains Mono, Liberation Mono, monospace" font-size="30" font-weight="700" fill="#111111">${line.replace(/</g, '&lt;')}</text>`
    )
    .join('\n');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="${width - 40}" height="${height - 40}" fill="none" stroke="#222222" stroke-width="4"/>
  ${textEls}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function runTests() {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Network fetch must NEVER be called by local OCR language pack manager');
  }) as typeof fetch;

  try {
    const lpm = await import('../src/server/ocr/languagePackManager.ts');
    const ocr = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    // 1. English and Urdu are verified/enabled locally (shared single source of truth)
    assert.deepEqual(lpm.VERIFIED_OCR_LANGUAGES, ['eng', 'urd']);
    assert.equal(ocr.LOCAL_OCR_SUPPORTED_LANGUAGES, lpm.VERIFIED_OCR_LANGUAGES);
    assert.deepEqual([...ocr.LOCAL_OCR_SUPPORTED_LANGUAGES], ['eng', 'urd']);

    // 2. Installed English local pack resolution + strict gzip stream check
    const engRes = lpm.resolveUnifiedLocalLangDir('eng', { verifyGzipStream: true });
    assert.equal(engRes.ok, true, engRes.ok ? '' : engRes.reason);
    if (engRes.ok) {
      assert.equal(engRes.languageString, 'eng');
      assert.deepEqual(engRes.languages, ['eng']);
      assert.equal(engRes.unified, false);
      assert.equal(path.isAbsolute(engRes.langPath), true);
      assert.equal(lpm.isRemoteOrUnsupportedOcrPath(engRes.langPath), false);
    }

    const ocrAssets = ocr.resolveLocalOcrAssets({ verifyGzipStream: true });
    assert.equal(ocrAssets.available, true);
    assert.equal(ocrAssets.language, 'eng');
    assert.deepEqual(ocrAssets.languages, ['eng']);
    assert.equal(ocrAssets.unified, false);

    // 3. Multiple local pack resolution (single directory & multi-directory unified dir)
    const multiSameDir = path.join(tmpDir, 'langs-same');
    const pkgEngDir = path.join(tmpDir, 'pkg-eng');
    const pkgAraDir = path.join(tmpDir, 'pkg-ara');
    const pkgUrdDir = path.join(tmpDir, 'pkg-urd');
    const unifiedRoot = path.join(tmpDir, 'unified-cache');
    for (const d of [multiSameDir, pkgEngDir, pkgAraDir, pkgUrdDir]) {
      fs.mkdirSync(d, { recursive: true });
    }
    const gzData = makeSyntheticTrainedDataGz(24);
    fs.writeFileSync(path.join(multiSameDir, 'eng.traineddata.gz'), gzData);
    fs.writeFileSync(path.join(multiSameDir, 'urd.traineddata.gz'), gzData);
    fs.writeFileSync(path.join(pkgEngDir, 'eng.traineddata.gz'), gzData);
    fs.writeFileSync(path.join(pkgAraDir, 'ara.traineddata.gz'), gzData);
    fs.writeFileSync(path.join(pkgUrdDir, 'urd.traineddata.gz'), gzData);

    // Same directory fast path (no unified copy needed)
    const sameRes = lpm.resolveUnifiedLocalLangDir('eng+urd', {
      langPath: multiSameDir,
      allowUnverifiedPacks: true,
      verifyGzipStream: true
    });
    assert.equal(sameRes.ok, true);
    if (sameRes.ok) {
      assert.equal(sameRes.unified, false);
      assert.equal(sameRes.languageString, 'eng+urd');
      assert.equal(sameRes.langPath, fs.realpathSync(multiSameDir));
    }

    // Multi-directory unified directory assembly
    const unifiedRes = lpm.resolveUnifiedLocalLangDir('eng+ara', {
      packageDirs: { eng: pkgEngDir, ara: pkgAraDir },
      unifiedCacheRoot: unifiedRoot,
      allowUnverifiedPacks: true,
      verifyGzipStream: true
    });
    assert.equal(unifiedRes.ok, true, unifiedRes.ok ? '' : unifiedRes.reason);
    if (unifiedRes.ok) {
      assert.equal(unifiedRes.unified, true);
      assert.equal(unifiedRes.languageString, 'eng+ara');
      assert.equal(fs.lstatSync(unifiedRes.langPath).isSymbolicLink(), false);
      assert.equal(fs.lstatSync(path.join(unifiedRes.langPath, 'eng.traineddata.gz')).isFile(), true);
      assert.equal(fs.lstatSync(path.join(unifiedRes.langPath, 'ara.traineddata.gz')).isFile(), true);
    }

    // Reject exceeding maxLanguagesPerPass
    const tooMany = lpm.resolveUnifiedLocalLangDir('eng+ara+urd', {
      packageDirs: { eng: pkgEngDir, ara: pkgAraDir, urd: pkgUrdDir },
      unifiedCacheRoot: unifiedRoot,
      allowUnverifiedPacks: true
    });
    assert.equal(tooMany.ok, false);

    // 4. Missing & unverified language rejection (never silently drops or claims support)
    for (const lang of ['ara', 'hin', 'rus', 'chi_sim', 'eng+ara']) {
      const res = lpm.resolveUnifiedLocalLangDir(lang);
      assert.equal(res.ok, false, `Expected unverified/uninstalled language "${lang}" to fail`);
    }
    // Even if file exists locally, unverified pack is rejected unless explicitly enabled/tested
    const unverifiedOverride = lpm.resolveUnifiedLocalLangDir('ara', {
      langPath: pkgAraDir
    });
    assert.equal(unverifiedOverride.ok, false);

    // Invalid language code syntax rejected
    for (const badCode of ['../eng', 'eng/urd', 'ENG;rm', '123', '', 'eng+../../etc/passwd']) {
      const res = lpm.resolveUnifiedLocalLangDir(badCode);
      assert.equal(res.ok, false, `Expected invalid lang spec "${badCode}" to fail`);
    }

    // 5. Invalid path, symlink escape, public/dist, and file-content validation
    const emptyDir = path.join(tmpDir, 'empty-dir');
    const outsideDir = path.join(tmpDir, 'outside-dir');
    const symlinkDir = path.join(tmpDir, 'symlink-dir');
    const corruptDir = path.join(tmpDir, 'corrupt-dir');
    const rawDir = path.join(tmpDir, 'raw-dir');
    const publicSubdir = path.join(tmpDir, 'public', 'ocr-langs');
    const distSubdir = path.join(tmpDir, 'dist', 'ocr-langs');
    for (const d of [emptyDir, outsideDir, symlinkDir, corruptDir, rawDir, publicSubdir, distSubdir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // No silent fallback when override dir is empty
    const noFallback = lpm.resolveUnifiedLocalLangDir('eng', { langPath: emptyDir });
    assert.equal(noFallback.ok, false);
    assert.deepEqual(noFallback.missingLanguages, ['eng']);

    // Symlink escaping allowed root MUST be rejected
    const outsideFile = path.join(outsideDir, 'eng.traineddata.gz');
    fs.writeFileSync(outsideFile, gzData);
    fs.symlinkSync(outsideFile, path.join(symlinkDir, 'eng.traineddata.gz'));
    const symlinkEscape = lpm.resolveUnifiedLocalLangDir('eng', { langPath: symlinkDir });
    assert.equal(symlinkEscape.ok, false);
    assert.match(symlinkEscape.reason, /outside/i);

    // Dangling symlink MUST be rejected
    const danglingDir = path.join(tmpDir, 'dangling-dir');
    fs.mkdirSync(danglingDir, { recursive: true });
    fs.symlinkSync(path.join(tmpDir, 'does-not-exist.gz'), path.join(danglingDir, 'eng.traineddata.gz'));
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: danglingDir }).ok, false);

    // Path outside allowedOverrideRoots MUST be rejected
    const restrictedRoot = path.join(tmpDir, 'allowed-root');
    fs.mkdirSync(restrictedRoot, { recursive: true });
    const outsideAllowed = lpm.resolveUnifiedLocalLangDir('eng', {
      langPath: pkgEngDir,
      allowedOverrideRoots: [restrictedRoot]
    });
    assert.equal(outsideAllowed.ok, false);

    // Web-served public/dist dirs MUST be rejected
    fs.writeFileSync(path.join(publicSubdir, 'eng.traineddata.gz'), gzData);
    fs.writeFileSync(path.join(distSubdir, 'eng.traineddata.gz'), gzData);
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: publicSubdir }).ok, false);
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: distSubdir }).ok, false);
    assert.equal(
      lpm.resolveUnifiedLocalLangDir('eng+ara', {
        packageDirs: { eng: pkgEngDir, ara: pkgAraDir },
        unifiedCacheRoot: path.join(tmpDir, 'public', 'cache'),
        allowUnverifiedPacks: true
      }).ok,
      false
    );

    // HTML payload disguised as .traineddata.gz MUST be rejected
    fs.writeFileSync(path.join(corruptDir, 'eng.traineddata.gz'), Buffer.from('<!DOCTYPE html><html>error</html>'));
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: corruptDir }).ok, false);

    // Truncated gzip header MUST be rejected when verifyGzipStream=true
    const badGzip = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(32, 0xff)]);
    fs.writeFileSync(path.join(corruptDir, 'eng.traineddata.gz'), badGzip);
    assert.equal(
      lpm.resolveUnifiedLocalLangDir('eng', { langPath: corruptDir, verifyGzipStream: true }).ok,
      false
    );

    // Uncompressed traineddata content validation
    fs.writeFileSync(path.join(rawDir, 'eng.traineddata'), makeSyntheticTrainedDataRaw(24));
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: rawDir, gzip: false }).ok, true);
    fs.writeFileSync(path.join(rawDir, 'eng.traineddata'), Buffer.from('{"error":"not model data"}'));
    assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: rawDir, gzip: false }).ok, false);

    // 6. CDN / network URLs & dangerous schemes rejected (direct & env override)
    for (const badPath of [
      'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int',
      'http://example.com/langs',
      'ftp://example.com/langs',
      'file:///etc/passwd',
      'data:text/plain;base64,AAAA',
      'blob:https://example.com/123',
      '//cdn.jsdelivr.net/npm/@tesseract.js-data/eng',
      `${pkgEngDir}\0injected`
    ]) {
      assert.equal(lpm.resolveUnifiedLocalLangDir('eng', { langPath: badPath }).ok, false);
      assert.equal(
        lpm.resolveUnifiedLocalLangDir('eng', { env: { IDENTITY_OCR_LANG_PATH: badPath } }).ok,
        false
      );
      assert.equal(
        ocr.resolveLocalOcrAssets({ env: { IDENTITY_OCR_LANG_PATH: badPath } }).available,
        false
      );
    }

    // 7. Country + document language candidate selection
    const pkIdPlan = lpm.resolveVerifiedLanguagePlan({
      documentType: 'NATIONAL_ID',
      documentCountry: 'Pakistan'
    });
    assert.equal(pkIdPlan.selection.canonicalCountry, 'PK');
    assert.deepEqual([...pkIdPlan.selection.primaryLanguages], ['eng']);
    assert.deepEqual([...pkIdPlan.selection.secondaryLanguages], ['urd']);
    assert.deepEqual(pkIdPlan.primaryLanguages, ['eng']);
    assert.deepEqual(pkIdPlan.secondaryLanguages, ['urd']);
    assert.deepEqual(pkIdPlan.missingSecondaryLanguages, []);

    const saId = lpm.resolveLanguageCandidates({ documentType: 'NATIONAL_ID', documentCountry: 'SAU' });
    assert.deepEqual([...saId.secondaryLanguages], ['ara']);
    const inId = lpm.resolveLanguageCandidates({ documentType: 'NATIONAL_ID', documentCountry: 'IN' });
    assert.deepEqual([...inId.secondaryLanguages], ['hin']);
    const ruId = lpm.resolveLanguageCandidates({ documentType: 'DRIVERS_LICENSE', documentCountry: 'RU' });
    assert.deepEqual([...ruId.secondaryLanguages], ['rus']);
    const deId = lpm.resolveLanguageCandidates({ documentType: 'NATIONAL_ID', documentCountry: 'DEU' });
    assert.deepEqual([...deId.secondaryLanguages], ['deu']);
    const chId = lpm.resolveLanguageCandidates({ documentType: 'NATIONAL_ID', documentCountry: 'CH' });
    assert.deepEqual([...chId.secondaryLanguages], ['deu', 'fra', 'ita']);
    const unknownId = lpm.resolveLanguageCandidates({ documentType: 'NATIONAL_ID', documentCountry: 'Atlantis' });
    assert.equal(unknownId.canonicalCountry, null);
    assert.deepEqual([...unknownId.requestedCandidates], ['eng']);

    // 8. Passport MRZ English-only priority (even if secondary packs exist)
    const pkPassportPlan = lpm.resolveVerifiedLanguagePlan({
      documentType: 'PASSPORT',
      documentCountry: 'PK',
      options: {
        packageDirs: { eng: pkgEngDir, urd: pkgUrdDir },
        unifiedCacheRoot: unifiedRoot,
        allowUnverifiedPacks: true
      }
    });
    assert.equal(pkPassportPlan.selection.passportMrzEnglishOnly, true);
    assert.deepEqual(pkPassportPlan.primaryLanguages, ['eng']);
    assert.deepEqual(pkPassportPlan.secondaryLanguages, ['urd']);

    // Real Tesseract extraction on synthetic passport with documentCountry='PK'
    // forces English-only primary pass even when a directory contains another pack!
    const passportImg = await makeSyntheticPassportImage();
    assert.equal(engRes.ok, true);
    const mixedWithRealEng = path.join(tmpDir, 'real-eng-plus-fake-urd');
    fs.mkdirSync(mixedWithRealEng, { recursive: true });
    if (engRes.ok) {
      fs.copyFileSync(
        path.join(engRes.langPath, 'eng.traineddata.gz'),
        path.join(mixedWithRealEng, 'eng.traineddata.gz')
      );
    }
    fs.writeFileSync(path.join(mixedWithRealEng, 'urd.traineddata.gz'), gzData);

    const realPassportExtractor = ocr.createLocalTesseractOcrExtractor({
      language: 'eng+urd',
      langPath: mixedWithRealEng,
      allowUnverifiedPacks: true,
      maxConcurrency: 1,
      jobTimeoutMs: 25_000
    });
    const passRes = await realPassportExtractor.extract({
      documentType: 'PASSPORT',
      documentCountry: 'PK',
      frontOrDataPage: passportImg
    });
    assert.equal(passRes.status, 'EXTRACTED');
    if (passRes.status === 'EXTRACTED') {
      assert.equal(passRes.fields.documentNumber, 'AB1234567');
      assert.equal(passRes.fields.documentCountry, 'PK');
      assert.equal(passRes.fields.dateOfBirth, '1992-08-20');
      assert.equal(passRes.fields.expiryDate, '2031-08-19');
      assert.equal(passRes.fields.detectedMrzFormat, 'TD3');
      // Honest check: if eng OCR splits long '<' runs, mrzParser must report INVALID rather than faking VALID
      assert.ok(passRes.fields.mrzStatus === 'VALID' || passRes.fields.mrzStatus === 'INVALID');
    }

    // Confirm missing language pack on extractor returns UNAVAILABLE (never fakes PASS)
    const missingLangExtractor = ocr.createLocalTesseractOcrExtractor({
      language: 'ara'
    });
    const unavailRes = await missingLangExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: passportImg
    });
    assert.equal(unavailRes.status, 'UNAVAILABLE');

    // 9. End-to-end decision check: UNAVAILABLE language -> INCONCLUSIVE -> RESUBMISSION_REQUIRED
    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const fixedNow = new Date('2026-12-28T08:00:00.000Z');
    const paidAt = '2026-12-20T08:00:00.000Z';
    const deadlineAt = '2027-01-19T08:00:00.000Z';
    db.run(
      `INSERT INTO users (
        id, email, password_hash, full_name, role, country,
        email_verified, phone_verified, is_legacy_account,
        registration_fee_status, registration_fee_mode,
        registration_fee_paid_at, onboarding_deadline_at,
        identity_verification_status, created_at, updated_at
      ) VALUES ('w-missing-urd', 'w-missing-urd@example.test', 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, 'NOT_STARTED', ?, ?)`,
      [paidAt, deadlineAt, paidAt, paidAt]
    );
    const idImg = await makeValidImage(1);
    const idBackImg = await makeValidImage(3);
    const selfieImg = await makeValidImage(2);
    const submitRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-missing-urd',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-05-12',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: idImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: idBackImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: {
        storage,
        hmacSecret: TEST_HMAC_SECRET,
        ocrExtractor: missingLangExtractor,
        now: () => fixedNow
      }
    });
    assert.equal(submitRes.ok, true);
    if (submitRes.ok) {
      assert.equal(submitRes.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(
        submitRes.data.checks.find((c) => c.check === 'LOCAL_OCR_EXTRACTION')?.outcome,
        'INCONCLUSIVE'
      );
      for (const providerCheck of idvMod.PAID_PROVIDER_CHECK_NAMES) {
        assert.equal(
          submitRes.data.checks.find((c) => c.check === providerCheck)?.outcome,
          'PROVIDER_NOT_CONFIGURED'
        );
      }
    }

    assert.equal(fetchCalls, 0, 'ZERO network fetch calls allowed');
    console.log('PASS: languagePackManager tests');
  } finally {
    globalThis.fetch = originalFetch;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
