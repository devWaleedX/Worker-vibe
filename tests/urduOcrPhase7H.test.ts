import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  cleanExtractedName,
  createLocalTesseractOcrExtractor,
  mergeBilingualSideResults,
  parseIdentityOcrText,
  parseOcrDateToIso,
  type LocalOcrPassRunner
} from '../src/server/localOcr.ts';
import { resolveUnifiedLocalLangDir } from '../src/server/ocr/languagePackManager.ts';
import { textHasUrduPakistanCnicMarkers } from '../src/server/ocr/profiles/pkNationalId.ts';

function makeLine(text: string, confidence: number, lineIndex: number) {
  return {
    text,
    confidence,
    words: text
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => ({ text: w, confidence, lineIndex }))
  };
}

function buildPassOutput(opts: {
  language: 'eng' | 'urd';
  side: 'front' | 'back' | 'data_page';
  documentType: 'NATIONAL_ID' | 'PASSPORT' | 'DRIVERS_LICENSE';
  documentCountry?: string | null;
  rawText: string;
  confidencePercent: number;
  ocrLines?: ReturnType<typeof makeLine>[];
  budgetMs: number;
}) {
  const parsed = parseIdentityOcrText({
    documentType: opts.documentType,
    documentCountry: opts.documentCountry,
    side: opts.side,
    language: opts.language,
    rawText: opts.rawText,
    confidencePercent: opts.confidencePercent,
    ocrLines: opts.ocrLines
  });
  const recognizedUrduMarkers = textHasUrduPakistanCnicMarkers(opts.rawText);
  return {
    ...parsed,
    recognizedUrduMarkers,
    passDiagnostic: {
      language: opts.language,
      executed: true,
      status: parsed.isUnreadable ? ('UNREADABLE' as const) : ('SUCCESS' as const),
      durationMs: 25,
      budgetMs: opts.budgetMs,
      winningPsm: 'AUTO',
      winningRotationAngle: 0 as const,
      recognizedUrduMarkers
    }
  };
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-urdu-p7h-'));
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('NETWORK_FETCH_FORBIDDEN');
  }) as typeof fetch;

  try {
    const dummyImg = await sharp({
      create: { width: 1000, height: 640, channels: 3, background: { r: 255, g: 255, b: 255 } }
    })
      .png()
      .toBuffer();

    let passed = 0;
    const test = async (name: string, fn: () => Promise<void> | void) => {
      await fn();
      passed++;
      console.log(`PASS: ${name}`);
    };

    // 1. Urdu Unicode normalization (ZWNJ names, Urdu date separators, marker coverage)
    await test('Urdu Unicode normalization handles ZWNJ names, Urdu date separators, and CNIC markers', () => {
      assert.equal(cleanExtractedName('سیف\u200Cاللہ'), 'سیف\u200Cاللہ');
      assert.equal(cleanExtractedName('عبد\u200Cالرحمان خان'), 'عبد\u200Cالرحمان خان');
      assert.equal(cleanExtractedName('\u200Cسیف اللہ'), null);
      assert.equal(cleanExtractedName('والد کا نام: غلام حسین'), null);

      assert.equal(parseOcrDateToIso('۱۲۔۰۵۔۱۹۹۰', 'dob'), '1990-05-12');
      assert.equal(parseOcrDateToIso('۱۲٫۰۵٫۲۰۲۰', 'expiry'), '2020-05-12');
      assert.equal(parseOcrDateToIso('۱۹۹۰-۰۵-۱۲', 'dob'), '1990-05-12');
      assert.equal(parseOcrDateToIso('۱۲.۰۵.۱۹۹۰', 'dob'), '1990-05-12');

      assert.equal(textHasUrduPakistanCnicMarkers('مکمل نام: سیف اللہ'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('قانونی نام: بلال احمد'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('جاری کنندہ ملک: پاکستان'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('آخری تاریخ: ۱۲.۰۵.۲۰۳۰'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('قومیت: پاکستان'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('بغیر میعاد'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('تاحیات میعاد'), true);
      assert.equal(textHasUrduPakistanCnicMarkers('random latin noise 123'), false);
    });

    // 2. English-only document processing
    await test('English-only documents execute eng only and skip urd with SKIPPED_NO_PROFILE', async () => {
      const seen: string[] = [];
      const extractor = createLocalTesseractOcrExtractor({
        maxConcurrency: 1,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          seen.push(assets.language);
          return buildPassOutput({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 90,
            rawText: 'Name: John Smith\nDocument Number: AB123456\nDate of Birth: 10.02.1992\nDate of Expiry: 10.02.2032\nCountry: US'
          });
        }
      });

      const res = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'US',
        frontOrDataPage: dummyImg
      });

      assert.deepEqual(seen, ['eng']);
      assert.equal(res.status, 'EXTRACTED');
      assert.equal(res.fields?.legalFullName, 'John Smith');
      assert.equal(res.fields?.documentNumber, 'AB123456');
      assert.equal(res.diagnostics?.englishExecuted, true);
      assert.equal(res.diagnostics?.urduExecuted, false);
      assert.equal(res.diagnostics?.secondaryPassStatus, 'SKIPPED_NO_PROFILE');
    });

    // 3. Urdu-only document processing (English returns unreadable/partial, Urdu extracts all fields)
    await test('Urdu-only PK CNIC extracts normalized Urdu fields when English is unreadable or partial', async () => {
      const order: string[] = [];
      const urdRaw = [
        'اسلامی جمہوریہ پاکستان',
        'مکمل نام: سیف\u200Cاللہ',
        'والد کا نام: غلام حسین',
        'شناختی کارڈ نمبر: ۳۵۲۰۲-۱۲۳۴۵۶۷-۱',
        'تاریخِ پیدائش: ۱۲۔۰۵۔۱۹۹۰',
        'تاریخِ اجراء: ۱۲٫۰۵٫۲۰۲۰',
        'تاریخِ تنسیخ: تاحیات'
      ].join('\n');

      const extractor = createLocalTesseractOcrExtractor({
        maxConcurrency: 1,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          order.push(assets.language);
          if (assets.language === 'eng') {
            return buildPassOutput({
              language: 'eng',
              side,
              documentType,
              documentCountry,
              budgetMs: timeoutBudgetMs,
              confidencePercent: 18,
              rawText: '~~~'
            });
          }
          return buildPassOutput({
            language: 'urd',
            side,
            documentType,
            documentCountry,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 89,
            rawText: urdRaw
          });
        }
      });

      const res = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: dummyImg
      });

      assert.deepEqual(order, ['eng', 'urd']);
      assert.equal(res.status, 'EXTRACTED');
      assert.equal(res.fields?.legalFullName, 'سیف\u200Cاللہ');
      assert.equal(res.fields?.documentNumber, '35202-1234567-1');
      assert.equal(res.fields?.dateOfBirth, '1990-05-12');
      assert.equal(res.fields?.issueDate, '2020-05-12');
      assert.equal(res.fields?.permanentDocument, true);
      assert.equal(res.fields?.documentCountry, 'PK');
      assert.equal(res.provenance?.legalFullName?.language, 'urd');
      assert.equal(res.provenance?.documentNumber?.language, 'urd');
      assert.equal(res.diagnostics?.englishExecuted, true);
      assert.equal(res.diagnostics?.urduExecuted, true);
      assert.equal(res.diagnostics?.secondaryPassStatus, 'EXECUTED_MERGED');
    });

    // 4. Mixed English + Urdu: English executes before Urdu even on partial English results;
    //    higher-confidence value wins per field without lower-confidence overwrite.
    await test('Mixed bilingual pass executes eng before urd and preserves highest-confidence field per reading', async () => {
      const order: string[] = [];
      let engActive = false;
      let overlapped = false;

      const runner: LocalOcrPassRunner = async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
        if (engActive) overlapped = true;
        order.push(`${side}:${assets.language}`);
        if (assets.language === 'eng') {
          engActive = true;
          await new Promise((r) => setTimeout(r, 15));
          engActive = false;
          // Partial English result: has Name (0.94), DOB (0.72), Country (0.95), missing CNIC & expiry.
          return buildPassOutput({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 86,
            rawText: ['PAKISTAN', 'Name: Saif Ullah', 'Date of Birth: 10.11.1987'].join('\n'),
            ocrLines: [
              makeLine('PAKISTAN', 95, 0),
              makeLine('Name: Saif Ullah', 94, 1),
              makeLine('Date of Birth: 10.11.1987', 72, 2)
            ]
          });
        }
        return buildPassOutput({
          language: 'urd',
          side,
          documentType,
          documentCountry,
          budgetMs: timeoutBudgetMs,
          confidencePercent: 90,
          rawText: [
            'پاکستان',
            'نام: سیف اللہ',
            'شناختی کارڈ نمبر: ۳۸۴۰۳-۹۳۴۶۳۹۶-۱',
            'تاریخ پیدائش: ۱۰.۱۱.۱۹۸۷',
            'تاریخ تنسیخ: ۱۲.۰۶.۲۰۲۰'
          ].join('\n'),
          ocrLines: [
            makeLine('پاکستان', 80, 0),
            makeLine('نام: سیف اللہ', 92, 1),
            makeLine('شناختی کارڈ نمبر: ۳۸۴۰۳-۹۳۴۶۳۹۶-۱', 93, 2),
            makeLine('تاریخ پیدائش: ۱۰.۱۱.۱۹۸۷', 96, 3),
            makeLine('تاریخ تنسیخ: ۱۲.۰۶.۲۰۲۰', 88, 4)
          ]
        });
      };

      const extractor = createLocalTesseractOcrExtractor({
        maxConcurrency: 1,
        recognizePassRunner: runner
      });
      const res = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: dummyImg
      });

      assert.equal(overlapped, false);
      assert.deepEqual(order, ['front:eng', 'front:urd']);
      assert.equal(res.status, 'EXTRACTED');
      // English higher-confidence country (0.95 > 0.80) kept; Latin name kept across scripts
      assert.equal(res.fields?.legalFullName, 'Saif Ullah');
      assert.equal(res.provenance?.legalFullName?.language, 'eng');
      assert.equal(res.provenance?.documentCountry?.language, 'eng');
      assert.equal(res.provenance?.documentCountry?.confidence, 0.95);
      // Urdu higher-confidence DOB (0.96 > 0.72) wins, missing CNIC & expiry filled from Urdu
      assert.equal(res.fields?.dateOfBirth, '1987-11-10');
      assert.equal(res.provenance?.dateOfBirth?.language, 'urd');
      assert.equal(res.provenance?.dateOfBirth?.confidence, 0.96);
      assert.equal(res.fields?.documentNumber, '38403-9346396-1');
      assert.equal(res.provenance?.documentNumber?.language, 'urd');
      assert.equal(res.fields?.expiryDate, '2020-06-12');
      assert.equal(res.provenance?.expiryDate?.language, 'urd');
      // Diagnostics contain zero PII/raw text
      const diagJson = JSON.stringify(res.diagnostics);
      assert.ok(!diagJson.includes('Saif Ullah'));
      assert.ok(!diagJson.includes('38403-9346396-1'));
      assert.ok(!diagJson.includes('سیف اللہ'));
    });

    // 5. Conflict safety: Urdu never silently overwrites disagreeing English reading
    await test('Disagreeing English and Urdu CNIC values clear the field and record CROSS_SCRIPT_CONFLICT', () => {
      const eng = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: 'PAKISTAN\nIdentity Number: 38403-9346396-1',
        confidencePercent: 90
      });
      const urd = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'urd',
        rawText: 'پاکستان\nشناختی کارڈ نمبر: ۳۸۴۰۳-۹۳۴۶۳۹۷-۱',
        confidencePercent: 95
      });
      const merged = mergeBilingualSideResults(eng, urd, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        secondaryHasExpectedMarkers: true
      });
      assert.equal(merged.fields.documentNumber, null);
      assert.ok(merged.conflictingFields?.includes('documentNumber'));
      assert.equal(merged.fieldOutcomes?.documentNumber, 'CROSS_SCRIPT_CONFLICT');
    });

    // 6. Missing Urdu language pack reports SKIPPED_PACK_MISSING accurately with zero network fetch
    await test('Missing Urdu language pack reports SKIPPED_PACK_MISSING accurately without network access', async () => {
      const engOnlyDir = path.join(tmpDir, 'eng-only');
      fs.mkdirSync(engOnlyDir, { recursive: true });
      const engPack = resolveUnifiedLocalLangDir('eng');
      assert.equal(engPack.ok, true);
      if (!engPack.ok) throw new Error('Expected local eng pack');
      const fileName = engPack.gzip ? 'eng.traineddata.gz' : 'eng.traineddata';
      fs.copyFileSync(path.join(engPack.langPath, fileName), path.join(engOnlyDir, fileName));

      const seen: string[] = [];
      const extractor = createLocalTesseractOcrExtractor({
        langPath: engOnlyDir,
        allowedOverrideRoots: [tmpDir],
        maxConcurrency: 1,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          seen.push(assets.language);
          return buildPassOutput({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 88,
            rawText: 'PAKISTAN\nIdentity Number: 38403-9346396-1'
          });
        }
      });

      const res = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: dummyImg
      });

      assert.deepEqual(seen, ['eng']);
      assert.equal(res.status, 'EXTRACTED');
      assert.equal(res.diagnostics?.englishExecuted, true);
      assert.equal(res.diagnostics?.urduExecuted, false);
      assert.equal(res.diagnostics?.secondaryPassStatus, 'SKIPPED_PACK_MISSING');
      assert.equal(res.diagnostics?.urduStatus, 'SKIPPED_PACK_MISSING');
      assert.equal(res.diagnostics?.sides.primary?.secondaryPass?.status, 'SKIPPED_PACK_MISSING');
    });

    assert.equal(fetchCalls, 0);
    console.log(`\nALL ${passed} PHASE 7H URDU OCR TESTS PASSED`);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
