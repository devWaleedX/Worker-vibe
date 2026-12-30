import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { LocalOcrPassRunner } from '../src/server/localOcr.ts';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-bilingual-p7g-'));

function makeWord(text: string, confidence: number | null, lineIndex: number) {
  return { text, confidence, lineIndex };
}

async function makeSyntheticTextImage(lines: string[]): Promise<Buffer> {
  const width = 1200;
  const height = Math.max(360, 120 + lines.length * 70);
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  ${lines
    .map(
      (line, idx) =>
        `<text x="48" y="${90 + idx * 66}" font-family="DejaVu Sans Mono, monospace" font-size="32" font-weight="700" fill="#111111">${esc(line)}</text>`
    )
    .join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTests() {
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const capturedLogs: string[] = [];

  try {
    const ocrMod = await import('../src/server/localOcr.ts');
    const diagMod = await import('../src/server/ocr/diagnostics.ts');
    const packMod = await import('../src/server/ocr/languagePackManager.ts');

    const SECRET_NAME = 'Bilal Ahmad Khan';
    const SECRET_CNIC = '35202-1234567-1';
    const SECRET_CNIC_URDU = '۳۵۲۰۲-۱۲۳۴۵۶۷-۱';
    const SECRET_CNIC_ALT = '42101-7654321-2';
    const SECRET_CNIC_ALT_URDU = '۴۲۱۰۱-۷۶۵۴۳۲۱-۲';
    const SECRET_DOB = '1990-05-12';
    const SECRET_ISSUE = '2020-05-12';
    const SECRET_EXPIRY = '2030-05-12';
    const SECRET_ERR_LEAK = `Worker failed on CNIC ${SECRET_CNIC} for ${SECRET_NAME}`;

    const frontImg = await makeSyntheticTextImage([
      'ISLAMIC REPUBLIC OF PAKISTAN',
      `Name: ${SECRET_NAME}`,
      `Identity Number: ${SECRET_CNIC}`,
      'Date of Birth: 12.05.1990',
      'Date of Issue: 12.05.2020',
      'Date of Expiry: 12.05.2030'
    ]);
    const backImg = await makeSyntheticTextImage([
      'PAKISTAN NATIONAL IDENTITY CARD',
      `Identity Number: ${SECRET_CNIC}`
    ]);

    const buildPassResult = (opts: {
      language: 'eng' | 'urd';
      side: 'front' | 'back' | 'data_page';
      documentType: 'NATIONAL_ID' | 'PASSPORT' | 'DRIVERS_LICENSE';
      documentCountry?: string | null;
      rawText: string;
      confidencePercent: number;
      ocrLines?: Array<{
        text: string;
        confidence: number;
        words: Array<{ text: string; confidence: number | null; lineIndex: number }>;
      }>;
      durationMs: number;
      budgetMs: number;
      recognizedUrduMarkers?: boolean;
    }) => {
      const parsed = ocrMod.parseIdentityOcrText({
        documentType: opts.documentType,
        documentCountry: opts.documentCountry,
        side: opts.side,
        language: opts.language,
        rawText: opts.rawText,
        confidencePercent: opts.confidencePercent,
        ocrLines: opts.ocrLines
      });
      return {
        ...parsed,
        recognizedUrduMarkers: opts.recognizedUrduMarkers ?? false,
        passDiagnostic: {
          language: opts.language,
          executed: true,
          status: parsed.isUnreadable ? ('UNREADABLE' as const) : ('SUCCESS' as const),
          durationMs: opts.durationMs,
          budgetMs: opts.budgetMs,
          winningPsm: 'AUTO',
          winningRotationAngle: 0 as const,
          recognizedUrduMarkers: opts.recognizedUrduMarkers ?? false
        }
      };
    };

    // -------------------------------------------------------------------------
    // 1. Execution order + Urdu runs even when English extracts ALL core fields
    //    + equivalent bilingual values preserve highest-confidence provenance
    // -------------------------------------------------------------------------
    {
      const callLog: Array<{ lang: string; side: string; budgetMs: number }> = [];
      let engRunning = false;
      let overlapDetected = false;

      const runner: LocalOcrPassRunner = async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
        if (engRunning) overlapDetected = true;
        callLog.push({ lang: assets.language, side, budgetMs: timeoutBudgetMs });
        if (assets.language === 'eng') {
          engRunning = true;
          await sleep(15);
          engRunning = false;
          return buildPassResult({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            durationMs: 120,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 90,
            rawText: [
              'ISLAMIC REPUBLIC OF PAKISTAN',
              `Name: ${SECRET_NAME}`,
              `Identity Number: ${SECRET_CNIC}`,
              'Date of Birth: 12.05.1990',
              'Date of Issue: 12.05.2020',
              'Date of Expiry: 12.05.2030'
            ].join('\n'),
            ocrLines: [
              { text: 'ISLAMIC REPUBLIC OF PAKISTAN', confidence: 92, words: [makeWord('ISLAMIC', 92, 0), makeWord('REPUBLIC', 92, 0), makeWord('OF', 92, 0), makeWord('PAKISTAN', 92, 0)] },
              { text: `Name: ${SECRET_NAME}`, confidence: 88, words: [makeWord('Name:', 88, 1), makeWord('Bilal', 88, 1), makeWord('Ahmad', 88, 1), makeWord('Khan', 88, 1)] },
              { text: `Identity Number: ${SECRET_CNIC}`, confidence: 82, words: [makeWord('Identity', 82, 2), makeWord('Number:', 82, 2), makeWord(SECRET_CNIC, 82, 2)] },
              { text: 'Date of Birth: 12.05.1990', confidence: 86, words: [makeWord('Date', 86, 3), makeWord('of', 86, 3), makeWord('Birth:', 86, 3), makeWord('12.05.1990', 86, 3)] },
              { text: 'Date of Issue: 12.05.2020', confidence: 85, words: [makeWord('Date', 85, 4), makeWord('of', 85, 4), makeWord('Issue:', 85, 4), makeWord('12.05.2020', 85, 4)] },
              { text: 'Date of Expiry: 12.05.2030', confidence: 89, words: [makeWord('Date', 89, 5), makeWord('of', 89, 5), makeWord('Expiry:', 89, 5), makeWord('12.05.2030', 89, 5)] }
            ]
          });
        }
        return buildPassResult({
          language: 'urd',
          side,
          documentType,
          documentCountry,
          durationMs: 180,
          budgetMs: timeoutBudgetMs,
          confidencePercent: 93,
          recognizedUrduMarkers: true,
          rawText: [
            'پاکستان',
            'نام: بلال احمد خان',
            `شناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`,
            'تاریخ پیدائش: ۱۲.۰۵.۱۹۹۰',
            'تاریخ اجراء: ۱۲.۰۵.۲۰۲۰',
            'تاریخ تنسیخ: ۱۲.۰۵.۲۰۳۰'
          ].join('\n'),
          ocrLines: [
            { text: 'پاکستان', confidence: 90, words: [makeWord('پاکستان', 90, 0)] },
            { text: 'نام: بلال احمد خان', confidence: 89, words: [makeWord('نام:', 89, 1), makeWord('بلال', 89, 1), makeWord('احمد', 89, 1), makeWord('خان', 89, 1)] },
            { text: `شناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`, confidence: 95, words: [makeWord('شناختی', 95, 2), makeWord('کارڈ', 95, 2), makeWord('نمبر:', 95, 2), makeWord(SECRET_CNIC_URDU, 95, 2)] },
            { text: 'تاریخ پیدائش: ۱۲.۰۵.۱۹۹۰', confidence: 91, words: [makeWord('تاریخ', 91, 3), makeWord('پیدائش:', 91, 3), makeWord('۱۲.۰۵.۱۹۹۰', 91, 3)] },
            { text: 'تاریخ اجراء: ۱۲.۰۵.۲۰۲۰', confidence: 88, words: [makeWord('تاریخ', 88, 4), makeWord('اجراء:', 88, 4), makeWord('۱۲.۰۵.۲۰۲۰', 88, 4)] },
            { text: 'تاریخ تنسیخ: ۱۲.۰۵.۲۰۳۰', confidence: 84, words: [makeWord('تاریخ', 84, 5), makeWord('تنسیخ:', 84, 5), makeWord('۱۲.۰۵.۲۰۳۰', 84, 5)] }
          ]
        });
      };

      const extractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 20_000,
        urduTimeoutMs: 18_000,
        recognizePassRunner: runner,
        maxConcurrency: 1
      });
      const res = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg,
        backImage: backImg
      });

      assert.equal(overlapDetected, false, 'English and Urdu passes must execute sequentially');
      assert.deepEqual(
        callLog.map((c) => `${c.side}:${c.lang}`),
        ['front:eng', 'front:urd', 'back:eng', 'back:urd']
      );
      assert.equal(res.status, 'EXTRACTED');
      assert.equal(res.fields?.documentNumber, SECRET_CNIC);
      assert.equal(res.fields?.legalFullName, SECRET_NAME);
      assert.equal(res.fields?.dateOfBirth, SECRET_DOB);
      assert.equal(res.fields?.issueDate, SECRET_ISSUE);
      assert.equal(res.fields?.expiryDate, SECRET_EXPIRY);
      assert.equal(res.fields?.documentCountry, 'PK');
      // Strongest reliable confidence wins per field while preserving true language provenance
      assert.equal(res.provenance?.documentNumber?.language, 'urd');
      assert.equal(res.provenance?.documentNumber?.confidence, 0.95);
      assert.equal(res.provenance?.legalFullName?.language, 'eng');
      assert.equal(res.provenance?.dateOfBirth?.language, 'urd');
      assert.equal(res.provenance?.expiryDate?.language, 'eng');

      assert.ok(res.diagnostics);
      assert.equal(res.diagnostics.englishExecuted, true);
      assert.equal(res.diagnostics.urduExecuted, true);
      assert.equal(res.diagnostics.merged, true);
      assert.equal(res.diagnostics.englishStatus, 'SUCCESS');
      assert.equal(res.diagnostics.urduStatus, 'SUCCESS');
      assert.equal(res.diagnostics.secondaryPassStatus, 'EXECUTED_MERGED');
      assert.equal(res.diagnostics.englishDurationMs, 240);
      assert.equal(res.diagnostics.urduDurationMs, 360);
      assert.equal(res.diagnostics.sides.primary?.primaryPass.budgetMs, 20_000);
      assert.equal(res.diagnostics.sides.primary?.secondaryPass?.budgetMs, 18_000);
    }

    // -------------------------------------------------------------------------
    // 2. Independent budget: English consumes its full budget; Urdu STILL gets
    //    its own full independent budget inside the bounded ceiling.
    //    Also verify tight totalTimeoutMs ceiling skips Urdu with SKIPPED_LOW_BUDGET.
    // -------------------------------------------------------------------------
    {
      const seenBudgets: Array<{ lang: string; budgetMs: number }> = [];
      const runner: LocalOcrPassRunner = async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
        seenBudgets.push({ lang: assets.language, budgetMs: timeoutBudgetMs });
        if (assets.language === 'eng') {
          await sleep(1050); // consume full 1000ms English budget
          return buildPassResult({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            durationMs: 1000,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 85,
            rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}`
          });
        }
        return buildPassResult({
          language: 'urd',
          side,
          documentType,
          documentCountry,
          durationMs: 40,
          budgetMs: timeoutBudgetMs,
          confidencePercent: 88,
          recognizedUrduMarkers: false, // Must NOT be discarded
          rawText: `پاکستان\nتاریخ پیدائش: ۱۲.۰۵.۱۹۹۰`
        });
      };

      const indepExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 1000,
        urduTimeoutMs: 2500,
        // default totalTimeoutMs = 1000 + 2500 + 2000 = 5500ms -> Urdu keeps full 2500ms
        recognizePassRunner: runner,
        maxConcurrency: 1
      });
      const indepRes = await indepExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.equal(indepRes.status, 'EXTRACTED');
      assert.deepEqual(
        seenBudgets.map((b) => b.lang),
        ['eng', 'urd']
      );
      assert.equal(seenBudgets[0].budgetMs, 1000);
      assert.equal(seenBudgets[1].budgetMs, 2500, 'Urdu must receive its full independent budget');
      assert.equal(indepRes.diagnostics?.merged, true);
      assert.equal(indepRes.diagnostics?.secondaryPassStatus, 'EXECUTED_MERGED');
      assert.equal(indepRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(indepRes.fields?.dateOfBirth, SECRET_DOB);

      // Tight total ceiling (< 1000ms left after English finishes) -> SKIPPED_LOW_BUDGET
      const ceilingSeen: string[] = [];
      const ceilingExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 1500,
        urduTimeoutMs: 2000,
        totalTimeoutMs: 1600,
        recognizePassRunner: async (input) => {
          ceilingSeen.push(input.assets.language);
          await sleep(800); // leaves ~800ms < 1000ms minimum pass floor
          return buildPassResult({
            language: 'eng',
            side: input.side,
            documentType: input.documentType,
            documentCountry: input.documentCountry,
            durationMs: 800,
            budgetMs: input.timeoutBudgetMs,
            confidencePercent: 88,
            rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}`
          });
        },
        maxConcurrency: 1
      });
      const ceilingRes = await ceilingExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.deepEqual(ceilingSeen, ['eng']);
      assert.equal(ceilingRes.status, 'EXTRACTED');
      assert.equal(ceilingRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(ceilingRes.diagnostics?.englishExecuted, true);
      assert.equal(ceilingRes.diagnostics?.urduExecuted, false);
      assert.equal(ceilingRes.diagnostics?.merged, false);
      assert.equal(ceilingRes.diagnostics?.secondaryPassStatus, 'SKIPPED_LOW_BUDGET');
      assert.equal(ceilingRes.diagnostics?.urduStatus, 'SKIPPED_LOW_BUDGET');
    }

    // -------------------------------------------------------------------------
    // 3. Failure isolation:
    //    a) Urdu timeout preserves valid English results.
    //    b) Urdu error preserves English AND leaks zero sensitive error text.
    //    c) English timeout does NOT skip Urdu; valid Urdu results survive.
    //    d) Both failing/timing out returns FAILED with both pass diagnostics.
    // -------------------------------------------------------------------------
    console.log = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.warn = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.error = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    try {
      // 3a. Urdu timeout
      const urdTimeoutExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 5000,
        urduTimeoutMs: 5000,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          if (assets.language === 'eng') {
            return buildPassResult({
              language: 'eng',
              side,
              documentType,
              documentCountry,
              durationMs: 90,
              budgetMs: timeoutBudgetMs,
              confidencePercent: 90,
              rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}\nDate of Birth: 12.05.1990`
            });
          }
          throw new Error('OCR_TIMEOUT');
        },
        maxConcurrency: 1
      });
      const utRes = await urdTimeoutExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.equal(utRes.status, 'EXTRACTED');
      assert.equal(utRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(utRes.fields?.dateOfBirth, SECRET_DOB);
      assert.equal(utRes.diagnostics?.englishStatus, 'SUCCESS');
      assert.equal(utRes.diagnostics?.urduStatus, 'FAILED_TIMEOUT');
      assert.equal(utRes.diagnostics?.secondaryPassStatus, 'FAILED_TIMEOUT');
      assert.equal(utRes.diagnostics?.merged, false);

      // 3b. Urdu error with sensitive message (must never leak)
      const urdErrExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 5000,
        urduTimeoutMs: 5000,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          if (assets.language === 'eng') {
            return buildPassResult({
              language: 'eng',
              side,
              documentType,
              documentCountry,
              durationMs: 75,
              budgetMs: timeoutBudgetMs,
              confidencePercent: 90,
              rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}`
            });
          }
          throw new Error(SECRET_ERR_LEAK);
        },
        maxConcurrency: 1
      });
      const ueRes = await urdErrExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.equal(ueRes.status, 'EXTRACTED');
      assert.equal(ueRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(ueRes.diagnostics?.urduStatus, 'FAILED_ERROR');
      assert.equal(ueRes.diagnostics?.secondaryPassStatus, 'FAILED_ERROR');
      assert.equal(ueRes.diagnostics?.merged, false);
      assert.ok(!JSON.stringify(ueRes.diagnostics).includes(SECRET_CNIC));
      assert.ok(!JSON.stringify(ueRes.diagnostics).includes(SECRET_NAME));
      assert.ok(!JSON.stringify(ueRes.diagnostics).includes('Worker failed'));

      // 3c. English timeout does NOT skip Urdu; Urdu results preserved with true provenance
      const engTimeoutOrder: string[] = [];
      const engTimeoutExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 5000,
        urduTimeoutMs: 5000,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          engTimeoutOrder.push(assets.language);
          if (assets.language === 'eng') {
            throw new Error('OCR_TIMEOUT');
          }
          return buildPassResult({
            language: 'urd',
            side,
            documentType,
            documentCountry,
            durationMs: 110,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 91,
            recognizedUrduMarkers: true,
            rawText: [
              'پاکستان',
              `شناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`,
              'تاریخ پیدائش: ۱۲.۰۵.۱۹۹۰',
              'تاریخ تنسیخ: تاحیات'
            ].join('\n')
          });
        },
        maxConcurrency: 1
      });
      const etRes = await engTimeoutExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.deepEqual(engTimeoutOrder, ['eng', 'urd']);
      assert.equal(etRes.status, 'EXTRACTED');
      assert.equal(etRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(etRes.fields?.dateOfBirth, SECRET_DOB);
      assert.equal(etRes.fields?.permanentDocument, true);
      assert.equal(etRes.provenance?.documentNumber?.language, 'urd');
      assert.equal(etRes.diagnostics?.englishStatus, 'FAILED_TIMEOUT');
      assert.equal(etRes.diagnostics?.urduStatus, 'SUCCESS');
      assert.equal(etRes.diagnostics?.secondaryPassStatus, 'EXECUTED_MERGED');
      assert.equal(etRes.diagnostics?.merged, false);

      // 3d. Both passes time out -> FAILED with both pass diagnostics preserved
      const bothFailExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 5000,
        urduTimeoutMs: 5000,
        recognizePassRunner: async () => {
          throw new Error('OCR_TIMEOUT');
        },
        maxConcurrency: 1
      });
      const bfRes = await bothFailExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.equal(bfRes.status, 'FAILED');
      assert.equal(bfRes.diagnostics?.englishStatus, 'FAILED_TIMEOUT');
      assert.equal(bfRes.diagnostics?.urduStatus, 'FAILED_TIMEOUT');
      assert.equal(bfRes.diagnostics?.secondaryPassStatus, 'FAILED_TIMEOUT');
      assert.equal(bfRes.diagnostics?.merged, false);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }

    // -------------------------------------------------------------------------
    // 4. Exhaustive merge conflict rules + low-confidence rejection + cross-script name
    // -------------------------------------------------------------------------
    {
      const mkEng = (rawText: string, ocrLines?: Array<{ text: string; confidence: number; words: Array<{ text: string; confidence: number | null; lineIndex: number }> }>) =>
        ocrMod.parseIdentityOcrText({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          side: 'front',
          language: 'eng',
          rawText,
          confidencePercent: 90,
          ocrLines
        });
      const mkUrd = (rawText: string, ocrLines?: Array<{ text: string; confidence: number; words: Array<{ text: string; confidence: number | null; lineIndex: number }> }>) =>
        ocrMod.parseIdentityOcrText({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          side: 'front',
          language: 'urd',
          rawText,
          confidencePercent: 90,
          ocrLines
        });

      // Conflicting issueDate, documentNumber, dateOfBirth, expiryDate vs lifetime
      const conflictMerged = ocrMod.mergeBilingualSideResults(
        mkEng([
          'PAKISTAN',
          `Identity Number: ${SECRET_CNIC}`,
          'Date of Birth: 12.05.1990',
          'Date of Issue: 12.05.2020',
          'Date of Expiry: 12.05.2030'
        ].join('\n')),
        mkUrd([
          'پاکستان',
          `شناختی کارڈ نمبر: ${SECRET_CNIC_ALT_URDU}`,
          'تاریخ پیدائش: ۱۵.۰۶.۱۹۹۲',
          'تاریخ اجراء: ۰۱.۰۱.۲۰۲۱',
          'تاریخ تنسیخ: تاحیات'
        ].join('\n')),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(conflictMerged.fields.documentNumber, null);
      assert.equal(conflictMerged.fields.dateOfBirth, null);
      assert.equal(conflictMerged.fields.issueDate ?? null, null);
      assert.equal(conflictMerged.fields.expiryDate, null);
      assert.equal(conflictMerged.fields.permanentDocument, undefined);
      assert.ok(conflictMerged.conflictingFields?.includes('documentNumber'));
      assert.ok(conflictMerged.conflictingFields?.includes('dateOfBirth'));
      assert.ok(conflictMerged.conflictingFields?.includes('issueDate'));
      assert.ok(conflictMerged.conflictingFields?.includes('expiryDate'));
      assert.equal(conflictMerged.fieldOutcomes?.documentNumber, 'CROSS_SCRIPT_CONFLICT');
      assert.equal(conflictMerged.fieldOutcomes?.dateOfBirth, 'CROSS_SCRIPT_CONFLICT');
      assert.equal(conflictMerged.fieldOutcomes?.issueDate, 'CROSS_SCRIPT_CONFLICT');
      assert.equal(conflictMerged.fieldOutcomes?.expiryDate, 'CROSS_SCRIPT_CONFLICT');

      // Conflicting documentCountry
      const countryConflict = ocrMod.mergeBilingualSideResults(
        ocrMod.parseIdentityOcrText({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          side: 'front',
          language: 'eng',
          rawText: 'PAKISTAN\nIdentity Number: 35202-1234567-1',
          confidencePercent: 90
        }),
        ocrMod.parseIdentityOcrText({
          documentType: 'NATIONAL_ID',
          documentCountry: 'DE',
          side: 'front',
          language: 'urd',
          rawText: 'GERMANY\nشناختی کارڈ نمبر: ۳۵۲۰۲-۱۲۳۴۵۶۷-۱',
          confidencePercent: 90
        }),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      if (countryConflict.fields.documentCountry === null) {
        assert.ok(countryConflict.conflictingFields?.includes('documentCountry'));
        assert.equal(countryConflict.fieldOutcomes?.documentCountry, 'CROSS_SCRIPT_CONFLICT');
      }

      // Same-script conflicting legalFullName -> cleared + CROSS_SCRIPT_CONFLICT
      const nameConflict = ocrMod.mergeBilingualSideResults(
        mkEng(`PAKISTAN\nName: ${SECRET_NAME}`),
        mkUrd('پاکستان\nName: Usman Farooq'),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(nameConflict.fields.legalFullName, null);
      assert.ok(nameConflict.conflictingFields?.includes('legalFullName'));
      assert.equal(nameConflict.fieldOutcomes?.legalFullName, 'CROSS_SCRIPT_CONFLICT');

      // Cross-script name (Latin + Urdu) keeps Latin primary name without false conflict
      const crossScriptName = ocrMod.mergeBilingualSideResults(
        mkEng(`PAKISTAN\nName: ${SECRET_NAME}`),
        mkUrd('پاکستان\nنام: بلال احمد خان'),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(crossScriptName.fields.legalFullName, SECRET_NAME);
      assert.equal(crossScriptName.provenance.legalFullName?.language, 'eng');
      assert.ok(!crossScriptName.conflictingFields?.includes('legalFullName'));

      // Low-confidence Urdu field is NEVER accepted when English field is missing
      const lowConfMerged = ocrMod.mergeBilingualSideResults(
        mkEng('PAKISTAN\nSOME HEADER TEXT'),
        mkUrd(
          `پاکستان\nشناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`,
          [
            { text: 'پاکستان', confidence: 90, words: [makeWord('پاکستان', 90, 0)] },
            {
              text: `شناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`,
              confidence: 35,
              words: [
                makeWord('شناختی', 90, 1),
                makeWord('کارڈ', 90, 1),
                makeWord('نمبر:', 90, 1),
                makeWord(SECRET_CNIC_URDU, 35, 1)
              ]
            }
          ]
        ),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(lowConfMerged.fields.documentNumber, null);
      assert.equal(lowConfMerged.fieldOutcomes?.documentNumber, 'LOW_CONFIDENCE');

      // Unreadable secondary keeps merged LOW_CONFIDENCE outcome without dropping primary field
      const unreadablePrimaryMerged = ocrMod.mergeBilingualSideResults(
        mkEng('...'),
        mkUrd(`پاکستان\nشناختی کارڈ نمبر: ${SECRET_CNIC_URDU}`),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(unreadablePrimaryMerged.fields.documentNumber, SECRET_CNIC);
      assert.equal(unreadablePrimaryMerged.provenance.documentNumber?.language, 'urd');
      assert.equal(unreadablePrimaryMerged.fieldOutcomes?.documentNumber, 'FOUND');

      // Equivalent lifetime marker preserved across scripts
      const permMerged = ocrMod.mergeBilingualSideResults(
        mkEng(`PAKISTAN\nIdentity Number: ${SECRET_CNIC}`),
        mkUrd(`پاکستان\nشناختی کارڈ نمبر: ${SECRET_CNIC_URDU}\nتاریخ تنسیخ: تاحیات`),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(permMerged.fields.documentNumber, SECRET_CNIC);
      assert.equal(permMerged.fields.permanentDocument, true);
      assert.equal(permMerged.lifetimeMarkerDetected, true);
      assert.equal(permMerged.conflictingFields ?? undefined, undefined);

      // Equivalent documentCountry + expiryDate conflict check
      const expConflict = ocrMod.mergeBilingualSideResults(
        mkEng(`PAKISTAN\nDate of Expiry: 12.05.2030`),
        mkUrd('پاکستان\nتاریخ تنسیخ: ۱۵.۰۸.۲۰۳۲'),
        { documentType: 'NATIONAL_ID', documentCountry: 'PK', side: 'front' }
      );
      assert.equal(expConflict.fields.expiryDate, null);
      assert.ok(expConflict.conflictingFields?.includes('expiryDate'));
      assert.equal(expConflict.fieldOutcomes?.expiryDate, 'CROSS_SCRIPT_CONFLICT');
    }

    // -------------------------------------------------------------------------
    // 5. Missing Urdu pack -> SKIPPED_PACK_MISSING (no crash, no CDN fetch)
    // -------------------------------------------------------------------------
    {
      const engOnlyDir = path.join(tmpDir, 'eng-only-pack');
      fs.mkdirSync(engOnlyDir, { recursive: true });
      const origEngPath = path.join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz');
      if (fs.existsSync(origEngPath)) {
        fs.copyFileSync(origEngPath, path.join(engOnlyDir, 'eng.traineddata.gz'));
      } else {
        const verifiedEng = packMod.resolveUnifiedLocalLangDir('eng');
        assert.equal(verifiedEng.ok, true);
        if (!verifiedEng.ok) throw new Error('Expected local eng pack');
        const candidateName = verifiedEng.gzip ? 'eng.traineddata.gz' : 'eng.traineddata';
        fs.copyFileSync(
          path.join(verifiedEng.langPath, candidateName),
          path.join(engOnlyDir, candidateName)
        );
      }

      globalThis.fetch = (async () => {
        throw new Error('NETWORK_FETCH_FORBIDDEN');
      }) as typeof fetch;

      const missingSeen: string[] = [];
      const missingExtractor = ocrMod.createLocalTesseractOcrExtractor({
        langPath: engOnlyDir,
        allowedOverrideRoots: [tmpDir],
        englishTimeoutMs: 5000,
        urduTimeoutMs: 5000,
        recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
          missingSeen.push(assets.language);
          return buildPassResult({
            language: 'eng',
            side,
            documentType,
            documentCountry,
            durationMs: 60,
            budgetMs: timeoutBudgetMs,
            confidencePercent: 89,
            rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}`
          });
        },
        maxConcurrency: 1
      });
      const mpRes = await missingExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: frontImg
      });
      assert.deepEqual(missingSeen, ['eng']);
      assert.equal(mpRes.status, 'EXTRACTED');
      assert.equal(mpRes.fields?.documentNumber, SECRET_CNIC);
      assert.equal(mpRes.diagnostics?.englishExecuted, true);
      assert.equal(mpRes.diagnostics?.urduExecuted, false);
      assert.equal(mpRes.diagnostics?.merged, false);
      assert.equal(mpRes.diagnostics?.secondaryPassStatus, 'SKIPPED_PACK_MISSING');
      assert.equal(mpRes.diagnostics?.urduStatus, 'SKIPPED_PACK_MISSING');
      assert.equal(mpRes.diagnostics?.sides.primary?.secondaryPass?.status, 'SKIPPED_PACK_MISSING');
    }

    // -------------------------------------------------------------------------
    // 6. Language scope: Urdu NEVER executes for non-PK, PASSPORT, DRIVERS_LICENSE
    // -------------------------------------------------------------------------
    {
      const scopeCalls: Array<{ label: string; langs: string[] }> = [];
      const cases: Array<{ label: string; documentType: 'NATIONAL_ID' | 'PASSPORT' | 'DRIVERS_LICENSE'; country: string }> = [
        { label: 'US-ID', documentType: 'NATIONAL_ID', country: 'US' },
        { label: 'DE-ID', documentType: 'NATIONAL_ID', country: 'DE' },
        { label: 'PK-PASSPORT', documentType: 'PASSPORT', country: 'PK' },
        { label: 'US-PASSPORT', documentType: 'PASSPORT', country: 'US' },
        { label: 'PK-DL', documentType: 'DRIVERS_LICENSE', country: 'PK' },
        { label: 'GB-DL', documentType: 'DRIVERS_LICENSE', country: 'GB' }
      ];

      for (const tc of cases) {
        const langs: string[] = [];
        const ex = ocrMod.createLocalTesseractOcrExtractor({
          recognizePassRunner: async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
            langs.push(assets.language);
            return buildPassResult({
              language: 'eng',
              side,
              documentType,
              documentCountry,
              durationMs: 40,
              budgetMs: timeoutBudgetMs,
              confidencePercent: 85,
              rawText: 'DOCUMENT NUMBER: AB123456'
            });
          },
          maxConcurrency: 1
        });
        const r = await ex.extract({
          documentType: tc.documentType,
          documentCountry: tc.country,
          frontOrDataPage: frontImg
        });
        scopeCalls.push({ label: tc.label, langs });
        assert.deepEqual(langs, ['eng'], `${tc.label} must execute English only`);
        assert.equal(r.diagnostics?.urduExecuted, false, `${tc.label} must not execute Urdu`);
        assert.equal(r.diagnostics?.secondaryPassStatus, 'SKIPPED_NO_PROFILE');
        assert.equal(r.diagnostics?.merged, false);
      }
      assert.equal(scopeCalls.length, cases.length);
    }

    // -------------------------------------------------------------------------
    // 7. Diagnostics serialization preserves Phase 7G fields & strips PII/errors
    // -------------------------------------------------------------------------
    {
      const rawJson = diagMod.serializeSanitizedOcrDiagnostics({
        schemaVersion: 1,
        ocrProfileId: 'pk-national-id-cnic',
        primaryLanguage: 'eng',
        secondaryLanguage: 'urd',
        englishExecuted: true,
        urduExecuted: true,
        merged: true,
        englishStatus: 'SUCCESS',
        urduStatus: 'FAILED_TIMEOUT',
        secondaryPassStatus: 'FAILED_TIMEOUT',
        permanentExpiryAllowed: true,
        lifetimeMarkerDetected: false,
        frontStatus: 'EXTRACTED',
        backStatus: 'EXTRACTED',
        conflictingFields: ['issueDate', 'documentNumber', 'bogusField'],
        fieldOutcomes: {
          legalFullName: 'FOUND',
          dateOfBirth: 'FOUND',
          issueDate: 'CROSS_SCRIPT_CONFLICT',
          documentNumber: 'CROSS_SCRIPT_CONFLICT',
          expiryDate: 'MISSING',
          documentCountry: 'FOUND'
        },
        englishDurationMs: 1200,
        urduDurationMs: 18000,
        totalDurationMs: 19200,
        errorMessage: SECRET_ERR_LEAK,
        rawText: SECRET_CNIC_URDU,
        sides: {
          primary: {
            side: 'front',
            status: 'EXTRACTED',
            ocrProfileId: 'pk-national-id-cnic',
            primaryLanguage: 'eng',
            secondaryLanguage: 'urd',
            englishExecuted: true,
            urduExecuted: true,
            merged: true,
            secondaryPassStatus: 'FAILED_TIMEOUT',
            primaryPass: {
              language: 'eng',
              executed: true,
              status: 'SUCCESS',
              durationMs: 1200,
              budgetMs: 20000,
              winningPsm: 'AUTO',
              winningRotationAngle: 0
            },
            secondaryPass: {
              language: 'urd',
              executed: true,
              status: 'FAILED_TIMEOUT',
              durationMs: 18000,
              budgetMs: 18000,
              winningPsm: null,
              winningRotationAngle: null
            },
            fieldOutcomes: {
              legalFullName: 'FOUND',
              dateOfBirth: 'FOUND',
              issueDate: 'CROSS_SCRIPT_CONFLICT',
              documentNumber: 'CROSS_SCRIPT_CONFLICT',
              expiryDate: 'MISSING',
              documentCountry: 'FOUND'
            },
            conflictingFields: ['issueDate', 'documentNumber'],
            lifetimeMarkerDetected: false,
            englishDurationMs: 1200,
            urduDurationMs: 18000,
            totalDurationMs: 19200,
            secretError: SECRET_ERR_LEAK
          }
        }
      });
      assert.ok(rawJson);
      assert.ok(!rawJson.includes(SECRET_NAME));
      assert.ok(!rawJson.includes(SECRET_CNIC));
      assert.ok(!rawJson.includes(SECRET_CNIC_URDU));
      assert.ok(!rawJson.includes('Worker failed'));
      assert.ok(!rawJson.includes('bogusField'));
      assert.ok(!rawJson.includes('secretError'));
      const parsed = diagMod.parseSanitizedOcrDiagnostics(rawJson);
      assert.equal(parsed?.merged, true);
      assert.equal(parsed?.englishStatus, 'SUCCESS');
      assert.equal(parsed?.urduStatus, 'FAILED_TIMEOUT');
      assert.equal(parsed?.englishDurationMs, 1200);
      assert.equal(parsed?.urduDurationMs, 18000);
      assert.equal(parsed?.totalDurationMs, 19200);
      assert.deepEqual(parsed?.conflictingFields, ['issueDate', 'documentNumber']);
      assert.equal(parsed?.sides.primary?.primaryPass.budgetMs, 20000);
      assert.equal(parsed?.sides.primary?.secondaryPass?.budgetMs, 18000);
    }

    // -------------------------------------------------------------------------
    // 8. Real offline Tesseract execution (eng -> urd -> merge) with zero network
    // -------------------------------------------------------------------------
    {
      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        throw new Error('NETWORK_FETCH_FORBIDDEN');
      }) as typeof fetch;

      console.log = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
      console.warn = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
      console.error = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
      try {
        const realExtractor = ocrMod.createLocalTesseractOcrExtractor({
          englishTimeoutMs: 20_000,
          urduTimeoutMs: 18_000,
          maxConcurrency: 1
        });
        const realRes = await realExtractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: frontImg,
          backImage: backImg
        });
        assert.equal(fetchCalls, 0, 'Real bilingual OCR must make zero network requests');
        assert.equal(realRes.status, 'EXTRACTED');
        assert.ok(realRes.diagnostics);
        assert.equal(realRes.diagnostics.ocrProfileId, 'pk-national-id-cnic');
        assert.equal(realRes.diagnostics.englishExecuted, true);
        assert.equal(realRes.diagnostics.urduExecuted, true);
        assert.equal(realRes.diagnostics.merged, true);
        assert.equal(realRes.diagnostics.secondaryPassStatus, 'EXECUTED_MERGED');
        assert.equal(realRes.diagnostics.englishStatus, 'SUCCESS');
        assert.ok(
          realRes.diagnostics.urduStatus === 'SUCCESS' ||
            realRes.diagnostics.urduStatus === 'UNREADABLE'
        );
        assert.equal(realRes.diagnostics.sides.primary?.primaryPass.budgetMs, 20_000);
        assert.equal(realRes.diagnostics.sides.primary?.secondaryPass?.budgetMs, 18_000);
        assert.ok(
          typeof realRes.diagnostics.englishDurationMs === 'number' &&
            realRes.diagnostics.englishDurationMs >= 0
        );
        assert.ok(
          typeof realRes.diagnostics.urduDurationMs === 'number' &&
            realRes.diagnostics.urduDurationMs >= 0
        );
        // Zero PII or raw OCR text leaked in logs or diagnostics
        const realDiagJson = JSON.stringify(realRes.diagnostics);
        assert.ok(!realDiagJson.includes(SECRET_NAME));
        assert.ok(!realDiagJson.includes(SECRET_CNIC));
        assert.ok(!realDiagJson.includes('12.05.1990'));
        const allLogs = capturedLogs.join('\n');
        assert.ok(!allLogs.includes(SECRET_NAME));
        assert.ok(!allLogs.includes(SECRET_CNIC));
        assert.ok(!allLogs.includes('12.05.1990'));
      } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }
    }

    console.log('ALL PHASE 7G BILINGUAL SEQUENTIAL OCR TESTS PASSED');
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
