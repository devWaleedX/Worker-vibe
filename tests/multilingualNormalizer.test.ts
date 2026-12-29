import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { GlobalOcrExtractRequest } from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-multilang-norm-p3b-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-multilang-p3b-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-multilang-p3b-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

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

async function runTests() {
  try {
    const mn = await import('../src/server/ocr/multilingualNormalizer.ts');
    const ocr = await import('../src/server/localOcr.ts');
    const lpm = await import('../src/server/ocr/languagePackManager.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    // =========================================================================
    // 1. All three built-in digit systems + extensibility
    // =========================================================================
    assert.equal(mn.normalizeUnicodeDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789'); // Arabic-Indic
    assert.equal(mn.normalizeUnicodeDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789'); // Extended Arabic-Indic / Persian / Urdu
    assert.equal(mn.normalizeUnicodeDigits('०१२३४५६७८९'), '0123456789'); // Devanagari

    // Extensibility via extraSystems (e.g., Bengali 0x09E6) without modifying core code
    assert.equal(
      mn.normalizeUnicodeDigits('০১২৩৪৫৬৭৮৯', {
        extraSystems: [{ id: 'bengali', label: 'Bengali', zeroCodePoint: 0x09e6 }]
      }),
      '0123456789'
    );
    // Out-of-range extra system safely ignored
    assert.equal(
      mn.normalizeUnicodeDigits('123', {
        extraSystems: [{ id: 'invalid', label: 'Invalid', zeroCodePoint: 0x110000 }]
      }),
      '123'
    );

    // =========================================================================
    // 2. Mixed English and non-English digits + diagnostics
    // =========================================================================
    const mixed = 'AB-٤٢۱۰१-5';
    assert.equal(mn.normalizeUnicodeDigits(mixed), 'AB-42101-5');
    assert.deepEqual(
      mn.detectUnicodeDigitSystems(mixed).sort(),
      ['arabic_indic', 'devanagari', 'extended_arabic_indic']
    );
    assert.deepEqual(mn.detectUnicodeDigitSystems('0123456789'), []);

    // =========================================================================
    // 3. Dates and document numbers
    // =========================================================================
    assert.equal(ocr.parseOcrDateToIso('١٥/٠٣/١٩٩٤', 'dob'), '1994-03-15');
    assert.equal(ocr.parseOcrDateToIso('۱۵–۰۳–۱۹۹۴', 'dob'), '1994-03-15');
    assert.equal(ocr.parseOcrDateToIso('१५.०३.१९९४', 'dob'), '1994-03-15');
    assert.equal(ocr.parseOcrDateToIso('15/०३/२०३२', 'expiry'), '2032-03-15');
    assert.equal(ocr.parseOcrDateToIso('२०३२-०५-२०', 'expiry'), '2032-05-20');
    assert.equal(ocr.parseOcrDateToIso('٣٠/٠٢/٢٠٢٥', 'expiry'), null); // impossible date still rejected!

    // Document number normalization across digit systems
    assert.equal(idvMod.normalizeDocumentNumber('NATIONAL_ID', '٤٢١٠١-١٢٣٤٥٦٧-١'), '4210112345671');
    assert.equal(idvMod.normalizeDocumentNumber('NATIONAL_ID', '۴۲۱۰۱-۱۲۳۴۵۶۷-۱'), '4210112345671');
    assert.equal(idvMod.normalizeDocumentNumber('NATIONAL_ID', '४२१०१-१२३४५६७-१'), '4210112345671');
    assert.equal(idvMod.normalizeDocumentNumber('PASSPORT', 'AB١٢٣۴५६7'), 'AB1234567');
    assert.equal(idvMod.normalizeDocumentNumber('DRIVERS_LICENSE', 'DL-٩٨۷६५'), 'DL98765');
    // Invalid symbols & lengths MUST still throw
    assert.throws(() => idvMod.normalizeDocumentNumber('NATIONAL_ID', '٤٢١٠١$1234567'));
    assert.throws(() => idvMod.normalizeDocumentNumber('NATIONAL_ID', '١٢٣'));

    // parseIdentityOcrText extracts CNIC & dates written in non-ASCII digits
    const parsedNonAscii = ocr.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: [
        'PAKISTAN',
        'Name: Ayesha Khan',
        'Identity Number: ۴۲۱۰۱–۱۲۳۴۵۶۷–۱',
        'Date of Birth: ۱۵/۰۳/۱۹۹۴',
        'Date of Expiry: ۱۵/۰۳/۲۰۳۲'
      ].join('\n'),
      confidencePercent: 90
    });
    assert.equal(parsedNonAscii.isUnreadable, false);
    assert.equal(parsedNonAscii.fields.documentNumber, '42101-1234567-1');
    assert.equal(parsedNonAscii.fields.dateOfBirth, '1994-03-15');
    assert.equal(parsedNonAscii.fields.expiryDate, '2032-03-15');

    // =========================================================================
    // 4. Unicode NFC/NFD equivalence & display vs comparison separation
    // =========================================================================
    const nfcJose = 'José García'.normalize('NFC');
    const nfdJose = 'José García'.normalize('NFD');
    assert.equal(mn.normalizeUnicodeDisplayText(nfdJose), nfcJose);
    assert.equal(
      mn.normalizeUnicodeComparisonText(nfdJose),
      mn.normalizeUnicodeComparisonText(nfcJose)
    );
    // Display preserves diacritics & spelling verbatim (does NOT strip accents!)
    assert.equal(mn.normalizeUnicodeDisplayText('François   Müller'), 'François Müller');
    assert.notEqual(
      mn.normalizeUnicodeDisplayText('François Müller'),
      mn.normalizeUnicodeComparisonText('François Müller')
    );
    // Indic/Devanagari vowel marks MUST remain distinct
    assert.notEqual(
      mn.normalizeUnicodeComparisonText('राम'),
      mn.normalizeUnicodeComparisonText('रोम')
    );
    assert.equal(ocr.compareIdentityNames('राम', 'रोम').matched, false);

    // =========================================================================
    // 5. Arabic and Urdu text preservation & safe comparison
    // =========================================================================
    const arabicWithMarks = 'مُحَمَّد\u0640\u0640 عَلِيّ'; // harakat + tatweel
    const arabicDisplay = mn.normalizeArabicUrduDisplay(arabicWithMarks);
    // Display preserves harakat and tatweel!
    assert.ok(arabicDisplay.includes('\u0640'), 'Display normalization must preserve tatweel');
    assert.ok(arabicDisplay.includes('\u064E'), 'Display normalization must preserve harakat');

    // Comparison folds harakat, tatweel, and unambiguous OCR/keyboard equivalents
    assert.equal(
      mn.normalizeArabicUrduForCompare('أحمد إسلام'),
      mn.normalizeArabicUrduForCompare('احمد اسلام')
    );
    assert.equal(
      mn.normalizeArabicUrduForCompare('كريم علي'), // Arabic Kaf + Yeh
      mn.normalizeArabicUrduForCompare('کریم علی')  // Urdu Keheh + Farsi Yeh
    );
    assert.equal(
      ocr.compareIdentityNames('مُحَمَّد كَرِيم', 'محمد کریم').matched,
      true
    );
    // Meaningful distinct Urdu/Arabic letters MUST stay distinct!
    assert.notEqual(
      mn.normalizeArabicUrduForCompare('آدم'),
      mn.normalizeArabicUrduForCompare('ادم') // Alef Madda आ/آ preserved
    );
    assert.notEqual(
      mn.normalizeArabicUrduForCompare('علی'),
      mn.normalizeArabicUrduForCompare('علے') // Yeh Barree ے preserved
    );
    assert.notEqual(
      mn.normalizeArabicUrduForCompare('ٹکٹ'),
      mn.normalizeArabicUrduForCompare('تکت') // ٹ vs ت preserved
    );
    assert.notEqual(
      mn.normalizeArabicUrduForCompare('ڈاکٹر'),
      mn.normalizeArabicUrduForCompare('داکتر') // ڈ vs د preserved
    );
    assert.notEqual(
      mn.normalizeArabicUrduForCompare('ہوا'),
      mn.normalizeArabicUrduForCompare('ھوا') // ہ vs ھ preserved
    );
    // ZWNJ (U+200C) preserved in both display and compare!
    const zwnjWord = 'می\u200Cخواهم';
    assert.ok(mn.normalizeArabicUrduDisplay(zwnjWord).includes('\u200C'));
    assert.ok(mn.normalizeArabicUrduForCompare(zwnjWord).includes('\u200C'));

    // =========================================================================
    // 6. RTL text containing English digits (never blindly reversed!)
    // =========================================================================
    const rtlWithLtrDigits = '\u202Bشناختی کارڈ نمبر\u00A0 42101\u20131234567\u20141\u202C';
    const rtlNormalized = mn.normalizeMixedScriptNumericText(rtlWithLtrDigits);
    assert.equal(mn.hasRtlCharacters(rtlNormalized), true);
    assert.equal(rtlNormalized, 'شناختی کارڈ نمبر 42101-1234567-1');
    assert.equal(rtlNormalized.includes('\u202B'), false);
    assert.equal(rtlNormalized.includes('\u202C'), false);
    assert.equal(rtlNormalized.startsWith('شناختی'), true, 'RTL string must NOT be reversed');
    assert.equal(rtlNormalized.endsWith('42101-1234567-1'), true, 'Embedded English digits stay intact');

    const arabicIdLine = '\u200Fرقم الهوية ٧٨٤-1990-١٢٣٤٥٦٧-1\u200E';
    assert.equal(mn.normalizeMixedScriptNumericText(arabicIdLine), 'رقم الهوية 784-1990-1234567-1');

    // =========================================================================
    // 7. Empty, malformed, and unusual Unicode input
    // =========================================================================
    for (const bad of ['', null, undefined]) {
      assert.equal(mn.normalizeUnicodeDigits(bad), '');
      assert.deepEqual(mn.detectUnicodeDigitSystems(bad), []);
    }
    assert.equal(mn.normalizeUnicodeDigits('   '), '   ');
    for (const bad of ['', '   ', '\u200E\u200F\uFEFF', null, undefined]) {
      assert.equal(mn.normalizeUnicodeDisplayText(bad), '');
      assert.equal(mn.normalizeArabicUrduDisplay(bad), '');
      assert.equal(mn.normalizeArabicUrduForCompare(bad), '');
      assert.equal(mn.normalizeUnicodeComparisonText(bad), '');
      assert.deepEqual(mn.detectUnicodeDigitSystems(bad), []);
    }
    assert.equal(mn.hasRtlCharacters('Hello 123'), false);
    assert.equal(mn.hasRtlCharacters(''), false);
    assert.equal(mn.normalizeUnicodeDigits('😀-١-A-०-۹'), '😀-1-A-0-9');
    assert.equal(ocr.compareIdentityNames('\u200E\u200F', '\u202B\u202C').matched, false);
    assert.equal(ocr.cleanExtractedName('\u202Bمُحَمَّد عَلِي\u202C'), 'مُحَمَّد عَلِي');

    // =========================================================================
    // 8. End-to-end integration & security rules
    // =========================================================================
    // Normalization alone MUST NOT enable unverified OCR languages; only eng + urd are verified locally.
    assert.deepEqual(lpm.VERIFIED_OCR_LANGUAGES, ['eng', 'urd']);
    assert.equal(ocr.LOCAL_OCR_SUPPORTED_LANGUAGES, lpm.VERIFIED_OCR_LANGUAGES);
    assert.deepEqual([...ocr.LOCAL_OCR_SUPPORTED_LANGUAGES], ['eng', 'urd']);

    // Refactored normalizeUnicodeComparisonText() stays identical to normalizeArabicUrduForCompare()
    // / normalizeUnicodeDisplayText() across folding and digit-normalization modes.
    const mixedArabicLatin = '\u200Eأَحْمَدُ\u0640 كَرِيم José  ٤٢\u200F';
    assert.equal(
      mn.normalizeUnicodeComparisonText(mixedArabicLatin),
      mn.normalizeArabicUrduForCompare(mixedArabicLatin).toLocaleLowerCase()
    );
    assert.equal(
      mn.normalizeUnicodeComparisonText(mixedArabicLatin, { foldDiacritics: true, normalizeDigits: true }),
      mn.normalizeArabicUrduForCompare(mn.normalizeUnicodeDigits(mixedArabicLatin)).toLocaleLowerCase()
    );
    assert.equal(
      mn.normalizeUnicodeComparisonText(mixedArabicLatin, { foldDiacritics: false }),
      mn.normalizeUnicodeDisplayText(mixedArabicLatin).toLocaleLowerCase()
    );
    assert.equal(
      mn.normalizeUnicodeComparisonText('آدم', { foldDiacritics: true }),
      'آدم'
    );
    assert.notEqual(
      mn.normalizeUnicodeComparisonText('آدم', { foldDiacritics: true }),
      mn.normalizeUnicodeComparisonText('ادم', { foldDiacritics: true })
    );
    assert.equal(
      mn.normalizeUnicodeComparisonText('١٢٣', { normalizeDigits: true }),
      '123'
    );
    assert.equal(
      mn.normalizeUnicodeComparisonText('١٢٣', { normalizeDigits: false }),
      '١٢٣'
    );

    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const fixedNow = new Date('2026-12-28T12:00:00.000Z');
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
    const docImg = await makeValidImage(1);
    const backImg = await makeValidImage(3);
    const selfieImg = await makeValidImage(2);

    // 8a. Matching document with Arabic-Indic/Persian-Urdu/Devanagari digits passes HMAC & date checks
    seedWorker('w-digit-match');
    const digitMatchOcr = {
      engineName: 'spy-multilang-digits',
      async extract(_req: GlobalOcrExtractRequest) {
        const fields = {
          legalFullName: 'مُحَمَّد كَرِيم',
          dateOfBirth: '١٩٩٤-٠٣-١٥',
          documentNumber: '۴۲۱۰۱-१२३४५६७-١',
          expiryDate: '२०३२-०३-१५',
          documentCountry: 'PK',
          confidence: 0.91
        };
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-multilang-digits',
          fields,
          sides: {
            primary: {
              side: 'front' as const,
              status: 'EXTRACTED' as const,
              result: {
                fields,
                provenance: {},
                mrzStatus: 'NOT_FOUND' as const,
                detectedMrzFormat: null,
                isUnreadable: false
              }
            },
            back: {
              side: 'back' as const,
              status: 'EXTRACTED' as const,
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
                mrzStatus: 'NOT_FOUND' as const,
                detectedMrzFormat: null,
                isUnreadable: false
              }
            }
          }
        };
      }
    };
    const matchRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-digit-match',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'محمد کریم',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-1234567-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: digitMatchOcr, now: () => fixedNow }
    });
    assert.equal(matchRes.ok, true);
    if (matchRes.ok) {
      assert.equal(matchRes.data.status, 'APPROVED');
      assert.equal(
        matchRes.data.checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON')?.outcome,
        'PASS'
      );
      assert.equal(
        matchRes.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
        'PASS'
      );
      for (const providerCheck of idvMod.PAID_PROVIDER_CHECK_NAMES) {
        assert.equal(
          matchRes.data.checks.find((c) => c.check === providerCheck)?.outcome,
          'PROVIDER_NOT_CONFIGURED'
        );
      }
      const serialized = JSON.stringify(matchRes.data);
      assert.equal(serialized.includes('42101-1234567-1'), false);
      assert.equal(serialized.includes('۴۲۱۰۱'), false);
    }

    // 8b. Mismatched non-ASCII digit MUST still FAIL -> RESUBMISSION_REQUIRED
    seedWorker('w-digit-mismatch');
    const digitMismatchOcr = {
      engineName: 'spy-multilang-mismatch',
      async extract(_req: GlobalOcrExtractRequest) {
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-multilang-mismatch',
          fields: {
            legalFullName: 'Ayesha Khan',
            dateOfBirth: '1994-03-15',
            documentNumber: '۴۲۱۰۱-۹۹۹۹۹۹۹-۱',
            expiryDate: '2032-03-15',
            documentCountry: 'PK'
          }
        };
      }
    };
    const mismatchRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-digit-mismatch',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-8888888-2'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: digitMismatchOcr, now: () => fixedNow }
    });
    assert.equal(mismatchRes.ok, true);
    if (mismatchRes.ok) {
      assert.equal(mismatchRes.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(
        mismatchRes.data.checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON')?.outcome,
        'FAIL'
      );
    }

    // 8c. Expired document with non-ASCII expiry digits MUST still FAIL expiry check
    seedWorker('w-digit-expired');
    const digitExpiredOcr = {
      engineName: 'spy-multilang-expired',
      async extract(_req: GlobalOcrExtractRequest) {
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-multilang-expired',
          fields: {
            legalFullName: 'Ayesha Khan',
            dateOfBirth: '1994-03-15',
            documentNumber: '۴۲۱۰۱-۷۷۷۷۷۷۷-۱',
            expiryDate: '٢٠٢٠-٠٥-١٠',
            documentCountry: 'PK'
          }
        };
      }
    };
    const expiredRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-digit-expired',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-7777777-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: docImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: digitExpiredOcr, now: () => fixedNow }
    });
    assert.equal(expiredRes.ok, true);
    if (expiredRes.ok) {
      assert.equal(expiredRes.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(
        expiredRes.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
        'FAIL'
      );
    }

    console.log('PASS: multilingualNormalizer tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
