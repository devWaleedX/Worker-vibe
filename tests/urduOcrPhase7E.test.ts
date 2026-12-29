import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-urdu-ocr-p7e-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_HMAC_SECRET = 'test-urdu-p7e-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);

function makeWord(text: string, confidence: number | null, lineIndex: number) {
  return { text, confidence, lineIndex };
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

async function makeSyntheticImage(
  lines: string[],
  opts: { fontFamily?: string; direction?: 'ltr' | 'rtl'; fontSize?: number; x?: number } = {}
): Promise<Buffer> {
  const fontFamily = opts.fontFamily ?? 'DejaVu Sans Mono, monospace';
  const direction = opts.direction ?? 'ltr';
  const fontSize = opts.fontSize ?? 32;
  const width = 1400;
  const height = Math.max(420, 140 + lines.length * 78);
  const x = opts.x ?? (direction === 'rtl' ? 1320 : 60);
  const textAnchor = direction === 'rtl' ? 'end' : 'start';
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="${width - 40}" height="${height - 40}" fill="none" stroke="#111111" stroke-width="4"/>
  ${lines
    .map(
      (line, idx) =>
        `<text x="${x}" y="${106 + idx * 74}" text-anchor="${textAnchor}" direction="${direction}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="700" fill="#111111">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`
    )
    .join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function runTests() {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Network fetch must NEVER be called by local Urdu OCR');
  }) as typeof fetch;

  try {
    const lpm = await import('../src/server/ocr/languagePackManager.ts');
    const mn = await import('../src/server/ocr/multilingualNormalizer.ts');
    const profiles = await import('../src/server/ocr/documentProfiles.ts');
    const ocr = await import('../src/server/localOcr.ts');
    const cmp = await import('../src/server/ocr/documentSideComparator.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const CNIC_A = '35202-1234567-1';
    const CNIC_A_URDU = '۳۵۲۰۲-۱۲۳۴۵۶۷-۱';
    const CNIC_B = '42101-7654321-2';
    const CNIC_B_URDU = '۴۲۱۰۱-۷۶۵۴۳۲۱-۲';

    // -------------------------------------------------------------------------
    // 1. Urdu language pack installation & cryptographic integrity verification
    // -------------------------------------------------------------------------
    {
      assert.deepEqual(lpm.VERIFIED_OCR_LANGUAGES, ['eng', 'urd']);
      assert.equal(lpm.OCR_LANGUAGE_PACK_REGISTRY.urd.verifiedAndEnabled, true);
      assert.equal(lpm.OCR_LANGUAGE_PACK_REGISTRY.urd.npmPackage, '@tesseract.js-data/urd');
      assert.ok(lpm.OCR_LANGUAGE_PACK_REGISTRY.urd.expectedSha256);

      const urdDir = lpm.resolveUnifiedLocalLangDir('urd', { verifyGzipStream: true });
      assert.equal(urdDir.ok, true, urdDir.ok ? '' : urdDir.reason);
      if (urdDir.ok) {
        assert.equal(urdDir.languageString, 'urd');
        assert.deepEqual(urdDir.languages, ['urd']);
        assert.equal(path.isAbsolute(urdDir.langPath), true);
        assert.equal(lpm.isRemoteOrUnsupportedOcrPath(urdDir.langPath), false);
        const fileBytes = fs.readFileSync(path.join(urdDir.langPath, 'urd.traineddata.gz'));
        const actualSha = crypto.createHash('sha256').update(fileBytes).digest('hex');
        assert.equal(actualSha, lpm.OCR_LANGUAGE_PACK_REGISTRY.urd.expectedSha256);
      }

      const urdAssets = ocr.resolveLocalOcrAssets({ language: 'urd', verifyGzipStream: true });
      assert.equal(urdAssets.available, true);
      assert.equal(urdAssets.language, 'urd');

      // Unverified languages stay strictly disabled
      for (const unverified of ['ara', 'fas', 'hin', 'rus', 'chi_sim']) {
        assert.equal(lpm.resolveUnifiedLocalLangDir(unverified).ok, false);
      }
    }

    // -------------------------------------------------------------------------
    // 2. Missing or invalid Urdu language pack rejection (no silent fallback)
    // -------------------------------------------------------------------------
    {
      const emptyDir = path.join(tmpDir, 'urd-empty');
      const corruptDir = path.join(tmpDir, 'urd-corrupt');
      const outsideDir = path.join(tmpDir, 'urd-outside');
      const symlinkDir = path.join(tmpDir, 'urd-symlink');
      for (const d of [emptyDir, corruptDir, outsideDir, symlinkDir]) {
        fs.mkdirSync(d, { recursive: true });
      }

      // Empty override must fail (never fall back to bundled npm pack)
      const missingRes = lpm.resolveUnifiedLocalLangDir('urd', { langPath: emptyDir });
      assert.equal(missingRes.ok, false);
      assert.deepEqual(missingRes.missingLanguages, ['urd']);

      // Extractor returns UNAVAILABLE when explicit Urdu pack is missing
      const missingExtractor = ocr.createLocalTesseractOcrExtractor({
        language: 'urd',
        langPath: emptyDir
      });
      const dummyImg = await makeSyntheticImage(['TEST']);
      const missingExtract = await missingExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: dummyImg
      });
      assert.equal(missingExtract.status, 'UNAVAILABLE');

      // HTML disguised as urd.traineddata.gz rejected
      fs.writeFileSync(path.join(corruptDir, 'urd.traineddata.gz'), Buffer.from('<html>404</html>'));
      assert.equal(lpm.resolveUnifiedLocalLangDir('urd', { langPath: corruptDir }).ok, false);

      // Checksum mismatch rejected
      const realUrd = lpm.resolveUnifiedLocalLangDir('urd');
      assert.equal(realUrd.ok, true);
      if (realUrd.ok) {
        const realFile = path.join(realUrd.langPath, 'urd.traineddata.gz');
        const badChecksum = lpm.validateTrainedDataFile({
          filePath: realFile,
          allowedRootRealPath: path.dirname(realFile),
          gzip: true,
          verifyGzipStream: true,
          expectedSha256: '0'.repeat(64)
        });
        assert.equal(badChecksum.ok, false);
        assert.match(badChecksum.reason ?? '', /checksum/i);

        // Symlink escape rejected
        const outsideFile = path.join(outsideDir, 'urd.traineddata.gz');
        fs.copyFileSync(realFile, outsideFile);
        fs.symlinkSync(outsideFile, path.join(symlinkDir, 'urd.traineddata.gz'));
        assert.equal(lpm.resolveUnifiedLocalLangDir('urd', { langPath: symlinkDir }).ok, false);
      }

      // Remote CDN URL rejected
      assert.equal(
        lpm.resolveUnifiedLocalLangDir('urd', {
          langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/urd/4.0.0_best_int'
        }).ok,
        false
      );
    }

    // -------------------------------------------------------------------------
    // 3. Language selection architecture (PK NATIONAL_ID only; no unnecessary packs)
    // -------------------------------------------------------------------------
    {
      for (const alias of ['PK', 'pk', 'PAK', 'Pakistan', 'Islamic Republic of Pakistan']) {
        const plan = lpm.resolveVerifiedLanguagePlan({
          documentType: 'NATIONAL_ID',
          documentCountry: alias
        });
        assert.deepEqual(plan.primaryLanguages, ['eng']);
        assert.deepEqual(plan.secondaryLanguages, ['urd']);
        assert.deepEqual(plan.missingSecondaryLanguages, []);
        assert.equal(plan.secondaryLangDir?.ok, true);
        const profile = profiles.resolveDocumentProfile({
          documentType: 'NATIONAL_ID',
          documentCountry: alias
        });
        assert.deepEqual(profile?.config.ocrLanguages, ['eng', 'urd']);
      }

      // Passports stay English-only primary and have no Urdu profile
      const pkPassportPlan = lpm.resolveVerifiedLanguagePlan({
        documentType: 'PASSPORT',
        documentCountry: 'PK'
      });
      assert.equal(pkPassportPlan.selection.passportMrzEnglishOnly, true);
      assert.deepEqual(pkPassportPlan.primaryLanguages, ['eng']);
      assert.equal(
        profiles.resolveDocumentProfile({ documentType: 'PASSPORT', documentCountry: 'PK' }),
        null
      );

      // Driving licenses have no Urdu profile
      assert.equal(
        profiles.resolveDocumentProfile({ documentType: 'DRIVERS_LICENSE', documentCountry: 'PK' }),
        null
      );

      // Unrelated countries never select Urdu
      for (const other of ['DE', 'US', 'IN', 'GB']) {
        const plan = lpm.resolveVerifiedLanguagePlan({
          documentType: 'NATIONAL_ID',
          documentCountry: other
        });
        assert.ok(!plan.primaryLanguages.includes('urd'));
        assert.ok(!plan.secondaryLanguages.includes('urd'));
      }
    }

    // -------------------------------------------------------------------------
    // 4. Urdu Unicode & digit normalization
    // -------------------------------------------------------------------------
    {
      assert.equal(mn.normalizeUnicodeDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
      assert.equal(mn.normalizeUnicodeDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
      assert.equal(mn.normalizeUnicodeDigits('۳۵۲۰۲-۱۲۳۴۵۶۷-۱'), CNIC_A);

      // Preserve distinct Urdu letters & ZWNJ
      assert.notEqual(mn.normalizeUrduForLabelMatch('آدم'), mn.normalizeUrduForLabelMatch('ادم'));
      assert.notEqual(mn.normalizeUrduForLabelMatch('علے'), mn.normalizeUrduForLabelMatch('علی'));
      assert.notEqual(mn.normalizeUrduForLabelMatch('ٹکٹ'), mn.normalizeUrduForLabelMatch('تکت'));
      assert.notEqual(mn.normalizeUrduForLabelMatch('ڈاکٹر'), mn.normalizeUrduForLabelMatch('داکتر'));
      assert.notEqual(mn.normalizeUrduForLabelMatch('سڑک'), mn.normalizeUrduForLabelMatch('سرک'));
      assert.notEqual(mn.normalizeUrduForLabelMatch('ہوا'), mn.normalizeUrduForLabelMatch('ھوا'));
      assert.ok(mn.normalizeUrduForLabelMatch('پاکستان').includes('پ'));
      assert.ok(mn.normalizeUrduForLabelMatch('چاند').includes('چ'));
      assert.ok(mn.normalizeUrduForLabelMatch('ژوب').includes('ژ'));
      assert.ok(mn.normalizeUrduForLabelMatch('گھر').includes('گ'));
      assert.ok(mn.normalizeUrduForLabelMatch('ماں').includes('ں'));
      assert.ok(mn.normalizeUrduForLabelMatch('می\u200Cخواہ').includes('\u200C'));

      // Safe comparison folding (keyboard variants + digits) without harming Urdu distinctions
      assert.equal(mn.normalizeUrduForLabelMatch('كريم علي'), mn.normalizeUrduForLabelMatch('کریم علی'));
      assert.equal(mn.normalizeUrduForLabelMatch('أحمد إسلام'), mn.normalizeUrduForLabelMatch('احمد اسلام'));
      assert.equal(mn.stripUrduLabelBoundaryPunctuation('، طارق محمود ۔ '), 'طارق محمود');
      assert.equal(mn.stripUrduLabelBoundaryPunctuation(':۱۴.۰۸.۱۹۹۱؛'), '۱۴.۰۸.۱۹۹۱');

      // Display preserves harakat and English normalization stays untouched
      const withHarakat = 'مُحَمَّد عَلِی';
      assert.ok(mn.normalizeArabicUrduDisplay(withHarakat).includes('\u064E'));
      assert.equal(mn.normalizeUnicodeDisplayText('François   Müller'), 'François Müller');

      // Script classification
      assert.equal(mn.detectDominantNameScript('Tariq Mahmood'), 'LATIN');
      assert.equal(mn.detectDominantNameScript('طارق محمود'), 'ARABIC_URDU');
      assert.equal(mn.detectDominantNameScript('Tariq طارق'), 'MIXED');
      assert.equal(mn.detectDominantNameScript('12345'), 'OTHER');
    }

    // -------------------------------------------------------------------------
    // 5. Urdu CNIC labels: multiline, inline, column, lifetime & mixed layouts
    // -------------------------------------------------------------------------
    {
      // 5a. Multiline Urdu CNIC with Urdu digits and father name protection
      const urMultiline = [
        'اسلامی جمہوریہ پاکستان',
        'قومی شناختی کارڈ',
        'نام',
        'طارق محمود',
        'والد کا نام',
        'محمد اکرم',
        'جنس: مرد',
        'ملک قیام',
        'پاکستان',
        'شناختی کارڈ نمبر',
        CNIC_A_URDU,
        'تاریخ پیدائش',
        '۱۴.۰۸.۱۹۹۱',
        'تاریخ اجراء',
        '۱۴.۰۸.۲۰۲۱',
        'تاریخ تنسیخ',
        '۱۴.۰۸.۲۰۳۱'
      ].join('\n');

      const resMulti = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: urMultiline,
        confidencePercent: 88,
        side: 'front'
      });
      assert.equal(resMulti.fields.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(resMulti.fields.legalFullName, 'طارق محمود');
      assert.equal(resMulti.fields.documentNumber, CNIC_A);
      assert.equal(resMulti.fields.dateOfBirth, '1991-08-14');
      assert.equal(resMulti.fields.issueDate, '2021-08-14');
      assert.equal(resMulti.fields.expiryDate, '2031-08-14');
      assert.equal(resMulti.fields.documentCountry, 'PK');
      assert.equal(resMulti.provenance.issueDate?.side, 'front');
      assert.equal(resMulti.provenance.documentNumber?.side, 'front');

      // 5b. Inline Urdu CNIC with Urdu punctuation and Arabic-Indic digits
      const urInline = [
        'پاکستان',
        'نام: عائشہ صدیقی',
        'شوہر کا نام: عمران صدیقی',
        'شناختی نمبر: ٣٥٢٠٢-١٢٣٤٥٦٧-١',
        'تاریخ پیدائش: ٠٥/٠٣/١٩٩٥',
        'تاریخ اجرا: ٠٥/٠٣/٢٠٢٢',
        'تاریخ میعاد: ٠٥/٠٣/٢٠٣٢'
      ].join('\n');
      const resInline = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: urInline,
        confidencePercent: 87,
        side: 'front'
      });
      assert.equal(resInline.fields.legalFullName, 'عائشہ صدیقی');
      assert.equal(resInline.fields.documentNumber, CNIC_A);
      assert.equal(resInline.fields.dateOfBirth, '1995-03-05');
      assert.equal(resInline.fields.issueDate, '2022-03-05');
      assert.equal(resInline.fields.expiryDate, '2032-03-05');
      assert.equal(resInline.fields.documentCountry, 'PK');

      // 5c. Column-based Urdu layout with explicit Urdu lifetime marker ("تاحیات")
      const urCol = [
        'نادرا',
        'نام: بلال احمد',
        `شناختی کارڈ نمبر: ${CNIC_B_URDU}`,
        'تاریخ پیدائش   تاریخ اجراء   تاریخ تنسیخ',
        '۱۰.۱۰.۱۹۸۰   ۱۰.۱۰.۲۰۲۰   تاحیات'
      ].join('\n');
      const resCol = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: urCol,
        confidencePercent: 89,
        side: 'front'
      });
      assert.equal(resCol.fields.legalFullName, 'بلال احمد');
      assert.equal(resCol.fields.documentNumber, CNIC_B);
      assert.equal(resCol.fields.dateOfBirth, '1980-10-10');
      assert.equal(resCol.fields.issueDate, '2020-10-10');
      assert.equal(resCol.fields.expiryDate, null);
      assert.equal(resCol.fields.permanentDocument, true);

      // Bare "حیات" / "زندگی" and low-confidence "تاحیات" must NOT imply lifetime
      const bareLife = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nشناختی نمبر: ${CNIC_A_URDU}\nحیات ایک تحفہ ہے`,
        confidencePercent: 90
      });
      assert.equal(bareLife.fields.permanentDocument, undefined);

      const lowConfLife = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nشناختی نمبر: ${CNIC_A_URDU}\nتاریخ تنسیخ: تاحیات`,
        confidencePercent: 85,
        ocrLines: [
          { text: 'پاکستان', confidence: 90, words: [makeWord('پاکستان', 90, 0)] },
          { text: `شناختی نمبر: ${CNIC_A_URDU}`, confidence: 90, words: [makeWord('شناختی', 90, 1), makeWord('نمبر:', 90, 1), makeWord(CNIC_A_URDU, 90, 1)] },
          { text: 'تاریخ تنسیخ: تاحیات', confidence: 40, words: [makeWord('تاریخ', 80, 2), makeWord('تنسیخ:', 80, 2), makeWord('تاحیات', 40, 2)] }
        ]
      });
      assert.equal(lowConfLife.fields.permanentDocument, undefined);

      // 5d. Mixed Urdu & English layout with word-level confidence gating
      const mixedText = [
        'ISLAMIC REPUBLIC OF PAKISTAN',
        'Name: Tariq Mahmood',
        'والد کا نام: محمد اکرم',
        `Identity Number: ${CNIC_A}`,
        'تاریخ پیدائش: ۱۴.۰۸.۱۹۹۱',
        'Date of Expiry: 14.08.2031'
      ].join('\n');
      const resMixed = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: mixedText,
        confidencePercent: 86,
        ocrLines: [
          { text: 'ISLAMIC REPUBLIC OF PAKISTAN', confidence: 92, words: [makeWord('ISLAMIC', 92, 0), makeWord('REPUBLIC', 92, 0), makeWord('OF', 92, 0), makeWord('PAKISTAN', 92, 0)] },
          { text: 'Name: Tariq Mahmood', confidence: 91, words: [makeWord('Name:', 90, 1), makeWord('Tariq', 91, 1), makeWord('Mahmood', 91, 1)] },
          { text: 'والد کا نام: محمد اکرم', confidence: 90, words: [makeWord('والد', 90, 2), makeWord('کا', 90, 2), makeWord('نام:', 90, 2), makeWord('محمد', 90, 2), makeWord('اکرم', 90, 2)] },
          { text: `Identity Number: ${CNIC_A}`, confidence: 88, words: [makeWord('Identity', 88, 3), makeWord('Number:', 88, 3), makeWord(CNIC_A, 88, 3)] },
          { text: 'تاریخ پیدائش: ۱۴.۰۸.۱۹۹۱', confidence: 84, words: [makeWord('تاریخ', 85, 4), makeWord('پیدائش:', 85, 4), makeWord('۱۴.۰۸.۱۹۹۱', 84, 4)] },
          { text: 'Date of Expiry: 14.08.2031', confidence: 89, words: [makeWord('Date', 89, 5), makeWord('of', 89, 5), makeWord('Expiry:', 89, 5), makeWord('14.08.2031', 89, 5)] }
        ]
      });
      assert.equal(resMixed.fields.legalFullName, 'Tariq Mahmood');
      assert.equal(resMixed.fields.documentNumber, CNIC_A);
      assert.equal(resMixed.fields.dateOfBirth, '1991-08-14');
      assert.equal(resMixed.fields.expiryDate, '2031-08-14');
      assert.equal(resMixed.provenance.dateOfBirth?.confidence, 0.84);
      assert.equal(resMixed.provenance.documentNumber?.confidence, 0.88);
    }

    // -------------------------------------------------------------------------
    // 6. Conflicting English & Urdu OCR results must NEVER silently pass
    // -------------------------------------------------------------------------
    {
      // 6a. Same-text conflict: English CNIC != Urdu CNIC
      const inlineConflict = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `PAKISTAN\nIdentity Number: ${CNIC_A}\nشناختی کارڈ نمبر: ${CNIC_B_URDU}`,
        confidencePercent: 90
      });
      assert.equal(inlineConflict.fields.documentNumber, null);
      assert.ok(inlineConflict.conflictingFields?.includes('documentNumber'));

      // 6b. Bilingual merge agreement -> keeps higher-confidence reading
      const engOk = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `PAKISTAN\nName: Tariq Mahmood\nIdentity Number: ${CNIC_A}\nDate of Birth: 14.08.1991\nDate of Expiry: 14.08.2031`,
        confidencePercent: 80,
        side: 'front',
        ocrLines: [
          { text: 'PAKISTAN', confidence: 80, words: [makeWord('PAKISTAN', 80, 0)] },
          { text: 'Name: Tariq Mahmood', confidence: 82, words: [makeWord('Name:', 82, 1), makeWord('Tariq', 82, 1), makeWord('Mahmood', 82, 1)] },
          { text: `Identity Number: ${CNIC_A}`, confidence: 76, words: [makeWord('Identity', 76, 2), makeWord('Number:', 76, 2), makeWord(CNIC_A, 76, 2)] },
          { text: 'Date of Birth: 14.08.1991', confidence: 80, words: [makeWord('Date', 80, 3), makeWord('of', 80, 3), makeWord('Birth:', 80, 3), makeWord('14.08.1991', 80, 3)] },
          { text: 'Date of Expiry: 14.08.2031', confidence: 85, words: [makeWord('Date', 85, 4), makeWord('of', 85, 4), makeWord('Expiry:', 85, 4), makeWord('14.08.2031', 85, 4)] }
        ]
      });
      const urOk = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nنام: طارق محمود\nشناختی کارڈ نمبر: ${CNIC_A_URDU}\nتاریخ پیدائش: ۱۴.۰۸.۱۹۹۱\nتاریخ تنسیخ: ۱۴.۰۸.۲۰۳۱`,
        confidencePercent: 88,
        side: 'front',
        ocrLines: [
          { text: 'پاکستان', confidence: 90, words: [makeWord('پاکستان', 90, 0)] },
          { text: 'نام: طارق محمود', confidence: 88, words: [makeWord('نام:', 88, 1), makeWord('طارق', 88, 1), makeWord('محمود', 88, 1)] },
          { text: `شناختی کارڈ نمبر: ${CNIC_A_URDU}`, confidence: 92, words: [makeWord('شناختی', 92, 2), makeWord('کارڈ', 92, 2), makeWord('نمبر:', 92, 2), makeWord(CNIC_A_URDU, 92, 2)] },
          { text: 'تاریخ پیدائش: ۱۴.۰۸.۱۹۹۱', confidence: 84, words: [makeWord('تاریخ', 84, 3), makeWord('پیدائش:', 84, 3), makeWord('۱۴.۰۸.۱۹۹۱', 84, 3)] },
          { text: 'تاریخ تنسیخ: ۱۴.۰۸.۲۰۳۱', confidence: 81, words: [makeWord('تاریخ', 81, 4), makeWord('تنسیخ:', 81, 4), makeWord('۱۴.۰۸.۲۰۳۱', 81, 4)] }
        ]
      });
      const mergedAgree = ocr.mergeBilingualSideResults(engOk, urOk, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK'
      });
      assert.equal(mergedAgree.fields.legalFullName, 'Tariq Mahmood'); // Latin kept on bilingual card
      assert.equal(mergedAgree.fields.documentNumber, CNIC_A);
      assert.equal(mergedAgree.provenance.documentNumber?.confidence, 0.92); // Higher confidence kept
      assert.equal(mergedAgree.fields.dateOfBirth, '1991-08-14');
      assert.equal(mergedAgree.fields.expiryDate, '2031-08-14');
      assert.equal(mergedAgree.fields.documentCountry, 'PK');
      assert.equal(mergedAgree.conflictingFields, undefined);

      // 6c. Bilingual merge conflicts on CNIC, DOB, expiry, expiry vs lifetime, country
      const urDiff = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nشناختی کارڈ نمبر: ${CNIC_B_URDU}\nتاریخ پیدائش: ۱۵.۰۸.۱۹۹۱\nتاریخ تنسیخ: تاحیات`,
        confidencePercent: 90,
        side: 'front'
      });
      const mergedConflict = ocr.mergeBilingualSideResults(engOk, urDiff, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK'
      });
      assert.equal(mergedConflict.fields.documentNumber, null);
      assert.equal(mergedConflict.fields.dateOfBirth, null);
      assert.equal(mergedConflict.fields.expiryDate, null);
      assert.equal(mergedConflict.fields.permanentDocument, undefined);
      assert.ok(mergedConflict.conflictingFields?.includes('documentNumber'));
      assert.ok(mergedConflict.conflictingFields?.includes('dateOfBirth'));
      assert.ok(mergedConflict.conflictingFields?.includes('expiryDate'));

      // 6d. Same-script name conflict
      const urNameA = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'پاکستان\nنام: طارق محمود',
        confidencePercent: 90,
        side: 'front'
      });
      const urNameB = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'پاکستان\nنام: بلال احمد',
        confidencePercent: 90,
        side: 'front'
      });
      const nameConflict = ocr.mergeBilingualSideResults(urNameA, urNameB, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK'
      });
      assert.equal(nameConflict.fields.legalFullName, null);
      assert.ok(nameConflict.conflictingFields?.includes('legalFullName'));

      // 6e. Primary unreadable + Urdu extracted (Urdu-only card)
      const unreadableEn = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: ';;',
        confidencePercent: 10,
        side: 'front'
      });
      const adoptedUr = ocr.mergeBilingualSideResults(unreadableEn, urOk, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK'
      });
      assert.equal(adoptedUr.isUnreadable, false);
      assert.equal(adoptedUr.fields.documentNumber, CNIC_A);
      assert.equal(adoptedUr.fields.legalFullName, 'طارق محمود');
    }

    // -------------------------------------------------------------------------
    // 7. CNIC front/back pairing & approval gate with Urdu + conflicting bilingual side
    // -------------------------------------------------------------------------
    {
      const frontUrdu = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nشناختی کارڈ نمبر: ${CNIC_A_URDU}`,
        confidencePercent: 90,
        side: 'front'
      });
      const backEngSame = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `PAKISTAN\nIdentity Number: ${CNIC_A}`,
        confidencePercent: 90,
        side: 'back'
      });
      const backUrduDiff = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `پاکستان\nشناختی کارڈ نمبر: ${CNIC_B_URDU}`,
        confidencePercent: 90,
        side: 'back'
      });

      const pairMatch = cmp.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: { side: 'front', status: 'EXTRACTED', result: frontUrdu.normalizedResult },
        back: { side: 'back', status: 'EXTRACTED', result: backEngSame.normalizedResult }
      });
      assert.equal(pairMatch.policyId, 'pk-national-id-cnic');
      assert.equal(pairMatch.outcome, 'STRONG_MATCH');

      const pairMismatch = cmp.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: { side: 'front', status: 'EXTRACTED', result: frontUrdu.normalizedResult },
        back: { side: 'back', status: 'EXTRACTED', result: backUrduDiff.normalizedResult }
      });
      assert.equal(pairMismatch.outcome, 'MISMATCH');
      assert.deepEqual(pairMismatch.conflictingFields, ['documentNumber']);

      // Conflicting bilingual side passed to approval gate MUST stay RESUBMISSION_REQUIRED
      const db = await dbMod.getDb();
      const storage = new storageMod.LocalEncryptedIdentityStorage({
        baseDir: path.join(tmpDir, 'private_storage', 'identity'),
        workspaceRoot: tmpDir,
        encryptionKey: TEST_ENC_KEY
      });
      const now = new Date('2026-12-29T08:00:00.000Z');
      const paidAt = '2026-12-20T08:00:00.000Z';
      const deadlineAt = '2027-01-19T08:00:00.000Z';
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          created_at, updated_at
        ) VALUES ('pk-bilingual-conflict', 'pk-bilingual-conflict@example.test', 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING', 'PAID', 'LIVE', ?, ?, ?, ?)`,
        [paidAt, deadlineAt, paidAt, paidAt]
      );
      const frontImg = await makeSyntheticImage(['FRONT']);
      const backImg = await makeSyntheticImage(['BACK']);
      const selfieImg = await makeValidSelfie();

      const conflictSubmit = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'pk-bilingual-conflict',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Tariq Mahmood',
          dateOfBirth: '1991-08-14',
          documentCountry: 'PK',
          documentNumber: CNIC_A
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: frontImg },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
          { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
        ],
        deps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          now: () => now,
          ocrExtractor: {
            engineName: 'stub-bilingual-conflict',
            async extract() {
              const conflicted = ocr.parseIdentityOcrText({
                documentType: 'NATIONAL_ID',
                documentCountry: 'PK',
                rawText: `PAKISTAN\nName: Tariq Mahmood\nIdentity Number: ${CNIC_A}\nشناختی کارڈ نمبر: ${CNIC_B_URDU}\nDate of Birth: 14.08.1991\nDate of Expiry: 14.08.2031`,
                confidencePercent: 90,
                side: 'front'
              });
              return {
                status: 'EXTRACTED',
                engine: 'stub-bilingual-conflict',
                fields: conflicted.fields,
                sides: {
                  primary: { side: 'front', status: 'EXTRACTED', result: conflicted.normalizedResult },
                  back: { side: 'back', status: 'EXTRACTED', result: backEngSame.normalizedResult }
                }
              };
            }
          }
        }
      });
      assert.equal(conflictSubmit.ok, true);
      if (conflictSubmit.ok) {
        assert.equal(conflictSubmit.data.verification.status, 'RESUBMISSION_REQUIRED');
        const pairCheck = conflictSubmit.data.checks.find(
          (c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK'
        );
        assert.equal(pairCheck?.outcome, 'INCONCLUSIVE');
      }
    }

    // -------------------------------------------------------------------------
    // 8. Regression: English-only PK CNIC, passport, and driving license
    // -------------------------------------------------------------------------
    {
      const enOnly = ocr.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `ISLAMIC REPUBLIC OF PAKISTAN\nName: Tariq Mahmood\nIdentity Number: ${CNIC_A}\nDate of Birth: 14.08.1991\nDate of Expiry: 14.08.2031`,
        confidencePercent: 90
      });
      assert.equal(enOnly.fields.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(enOnly.fields.documentNumber, CNIC_A);
      assert.equal(enOnly.fields.legalFullName, 'Tariq Mahmood');

      const passport = ocr.parseIdentityOcrText({
        documentType: 'PASSPORT',
        documentCountry: 'PK',
        rawText: 'COUNTRY: PAKISTAN\nPassport Number: AB1234567\nName: Tariq Mahmood',
        confidencePercent: 90
      });
      assert.equal(passport.fields.ocrProfileId, 'generic-default');
      assert.equal(passport.fields.documentNumber, 'AB1234567');

      const dl = ocr.parseIdentityOcrText({
        documentType: 'DRIVERS_LICENSE',
        documentCountry: 'PK',
        rawText: 'COUNTRY: PAKISTAN\nLicense Number: DL-PK-9988\nName: Tariq Mahmood',
        confidencePercent: 90
      });
      assert.equal(dl.fields.ocrProfileId, 'generic-default');
      assert.equal(dl.fields.documentNumber, 'DL-PK-9988');
    }

    // -------------------------------------------------------------------------
    // 9. Real offline Tesseract Urdu worker & bilingual PK CNIC + privacy check
    // -------------------------------------------------------------------------
    {
      const logged: string[] = [];
      const origLog = console.log;
      const origWarn = console.warn;
      const origError = console.error;
      console.log = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.warn = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.error = (...a: unknown[]) => logged.push(a.map(String).join(' '));

      try {
        // 9a. Real local Urdu Tesseract worker execution (offline, zero fetch)
        const urduCard = await makeSyntheticImage(
          [
            'اسلامی جمہوریہ پاکستان',
            'نام: طارق محمود',
            'شناختی کارڈ نمبر: 35202-1234567-1',
            'تاریخ پیدائش: 14.08.1991'
          ],
          { fontFamily: 'Noto Naskh Arabic, DejaVu Sans, sans-serif', direction: 'rtl', fontSize: 42 }
        );
        const urduExtractor = ocr.createLocalTesseractOcrExtractor({
          language: 'urd',
          jobTimeoutMs: 30_000,
          maxConcurrency: 1
        });
        const urduRes = await urduExtractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: urduCard
        });
        // Assert the local Urdu worker executed cleanly without UNAVAILABLE/FAILED/network errors
        assert.ok(
          urduRes.status === 'EXTRACTED' || urduRes.status === 'UNREADABLE',
          `Unexpected Urdu OCR status: ${urduRes.status}`
        );

        // 9b. Real bilingual PK + NATIONAL_ID extraction (runs primary eng + verified secondary urd)
        const bilingualFront = await makeSyntheticImage([
          'ISLAMIC REPUBLIC OF PAKISTAN',
          'Name: Tariq Mahmood',
          `Identity Number: ${CNIC_A}`,
          'Date of Birth: 14.08.1991',
          'Date of Expiry: 14.08.2031'
        ]);
        const bilingualBack = await makeSyntheticImage([
          'PAKISTAN NATIONAL IDENTITY CARD',
          `Identity Number: ${CNIC_A}`
        ]);
        const defaultExtractor = ocr.createLocalTesseractOcrExtractor({
          jobTimeoutMs: 35_000,
          maxConcurrency: 1
        });
        const biRes = await defaultExtractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: bilingualFront,
          backImage: bilingualBack
        });
        assert.equal(biRes.status, 'EXTRACTED');
        if (biRes.status === 'EXTRACTED') {
          assert.equal(biRes.fields.ocrProfileId, 'pk-national-id-cnic');
          assert.equal(biRes.fields.documentNumber, CNIC_A);
          assert.equal(biRes.fields.legalFullName, 'Tariq Mahmood');
          assert.equal(biRes.fields.dateOfBirth, '1991-08-14');
          assert.equal(biRes.fields.expiryDate, '2031-08-14');
          assert.equal(biRes.provenance?.documentNumber?.side, 'front');
          assert.ok(biRes.sides?.primary && biRes.sides?.back);
          const pairCheck = cmp.compareDocumentSides({
            documentType: 'NATIONAL_ID',
            documentCountry: 'PK',
            primary: biRes.sides.primary,
            back: biRes.sides.back
          });
          assert.equal(pairCheck.outcome, 'STRONG_MATCH');
        }

        const allLogs = logged.join('\n');
        assert.ok(!allLogs.includes(CNIC_A), 'Must never log raw CNIC');
        assert.ok(!allLogs.includes(CNIC_A_URDU), 'Must never log raw Urdu CNIC');
        assert.ok(!allLogs.includes('Tariq Mahmood'), 'Must never log English name');
        assert.ok(!allLogs.includes('طارق محمود'), 'Must never log Urdu name');
      } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }
    }

    assert.equal(fetchCalls, 0, 'ZERO network fetch calls permitted during local Urdu OCR');
    console.log('PASS: tests/urduOcrPhase7E.test.ts');
  } finally {
    globalThis.fetch = originalFetch;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL: tests/urduOcrPhase7E.test.ts', err);
  process.exit(1);
});
