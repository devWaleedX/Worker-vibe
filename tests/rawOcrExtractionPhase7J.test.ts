import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  buildRawOcrPassCapture,
  createLocalTesseractOcrExtractor,
  parseIdentityOcrText,
  preprocessImageForOcrVariants,
  scoreRawOcrCandidate,
  shouldAdoptRawOcrCandidate,
  type LocalOcrPassRunner,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function renderSyntheticCard(opts: {
  width: number;
  height: number;
  bg: string;
  fg: string;
  lines: Array<{ text: string; x?: number; y: number; fontSize?: number; weight?: string }>;
  pattern?: boolean;
  density?: number;
  format?: 'png' | 'jpeg';
}): Promise<Buffer> {
  const patternLayer = opts.pattern
    ? Array.from({ length: 28 }, (_, i) =>
        `<path d="M0 ${i * 22} Q ${opts.width * 0.25} ${i * 22 - 14}, ${opts.width * 0.5} ${i * 22} T ${opts.width} ${i * 22}" stroke="#8ab096" stroke-width="1.2" fill="none" opacity="0.55"/>`
      ).join('') +
      `<ellipse cx="${opts.width * 0.65}" cy="${opts.height * 0.35}" rx="180" ry="90" fill="#ffffff" opacity="0.35"/>`
    : '';

  const textEls = opts.lines
    .map(
      (l) =>
        `<text x="${l.x ?? 48}" y="${l.y}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${l.fontSize ?? 28}" font-weight="${l.weight ?? 'normal'}" fill="${opts.fg}">${escapeXml(l.text)}</text>`
    )
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${opts.width}" height="${opts.height}">
  <rect width="100%" height="100%" fill="${opts.bg}"/>
  ${patternLayer}
  ${textEls}
</svg>`;

  let pipe = sharp(Buffer.from(svg));
  if (opts.density) {
    pipe = pipe.withMetadata({ density: opts.density });
  }
  return opts.format === 'jpeg' ? pipe.jpeg({ quality: 90 }).toBuffer() : pipe.png().toBuffer();
}

function makeLine(text: string, confidence: number | null, words: Array<[string, number | null]>, lineIndex: number): OcrLineConfidence {
  return {
    text,
    confidence,
    words: words.map(([wText, wConf]) => ({ text: wText, confidence: wConf, lineIndex }))
  };
}

async function runTests() {
  const originalFetch = globalThis.fetch;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const fetchCalls: string[] = [];
  const loggedChunks: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input));
    throw new Error(`Unexpected external fetch call: ${String(input)}`);
  }) as typeof fetch;

  console.log = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));
  console.warn = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));

  try {
    const SECRET_NAME = 'Hamza Raza';
    const SECRET_CNIC = '35202-1234567-1';
    const SECRET_DOB_RAW = '14 08 1991';
    const SECRET_ISSUE_RAW = '14,08,2021';
    const SECRET_EXPIRY_RAW = '14:08:2031';

    // -------------------------------------------------------------------------
    // 1. Preprocessor exposes all 4 candidates (original, grayscale, enhanced,
    //    fallback) and preserves valid PNG density metadata without inventing it
    // -------------------------------------------------------------------------
    {
      const withDpiBuf = await renderSyntheticCard({
        width: 960,
        height: 600,
        bg: '#dceadf',
        fg: '#1f2b22',
        density: 300,
        pattern: true,
        lines: [{ text: 'PAKISTAN', y: 90, fontSize: 32, weight: 'bold' }]
      });
      const pre = await preprocessImageForOcrVariants(withDpiBuf);
      assert.ok(Buffer.isBuffer(pre.originalBuffer) && pre.originalBuffer.length > 0);
      assert.ok(Buffer.isBuffer(pre.grayscaleBuffer) && pre.grayscaleBuffer.length > 0);
      assert.ok(Buffer.isBuffer(pre.buffer) && pre.buffer.length > 0);
      assert.ok(Buffer.isBuffer(pre.fallbackBuffer) && pre.fallbackBuffer.length > 0);
      assert.equal(pre.density, 300, 'Valid source density must be preserved');
      assert.deepEqual(
        pre.originalBuffer.equals(withDpiBuf),
        true,
        'Upright in-bounds original buffer must remain untouched'
      );

      const grayMeta = await sharp(pre.grayscaleBuffer).metadata();
      const enhMeta = await sharp(pre.buffer).metadata();
      const fallMeta = await sharp(pre.fallbackBuffer).metadata();
      assert.equal(grayMeta.density, 300);
      assert.equal(enhMeta.density, 300);
      assert.equal(fallMeta.density, 300);
      const grayPixels = await sharp(pre.grayscaleBuffer).raw().toBuffer({ resolveWithObject: true });
      const ch = grayPixels.info.channels;
      for (let i = 0; i < grayPixels.data.length; i += ch) {
        if (ch >= 3) {
          assert.equal(grayPixels.data[i], grayPixels.data[i + 1], 'Grayscale candidate must have R === G');
          assert.equal(grayPixels.data[i + 1], grayPixels.data[i + 2], 'Grayscale candidate must have G === B');
        }
      }

      // Source without valid DPI (>= 70) must NOT invent a density value
      const noDpiBuf = await sharp({
        create: { width: 400, height: 240, channels: 3, background: '#ffffff' }
      })
        .png()
        .toBuffer();
      const noDpiPre = await preprocessImageForOcrVariants(noDpiBuf);
      assert.equal(noDpiPre.density, null, 'Must never invent DPI when source lacks valid density');
    }

    // -------------------------------------------------------------------------
    // 2. Pure candidate scoring compares original vs grayscale vs enhanced
    //    without assuming enhanced is best
    // -------------------------------------------------------------------------
    {
      const cleanRaw = `${SECRET_CNIC}\nPresent Address: Model Town Lahore\nPermanent Address: Model Town Lahore`;
      const cleanLines = [
        makeLine(SECRET_CNIC, 95, [[SECRET_CNIC, 95]], 0),
        makeLine('Present Address: Model Town Lahore', 94, [['Present', 94], ['Address:', 94], ['Model', 94], ['Town', 94], ['Lahore', 94]], 1),
        makeLine('Permanent Address: Model Town Lahore', 95, [['Permanent', 95], ['Address:', 95], ['Model', 95], ['Town', 95], ['Lahore', 95]], 2)
      ];
      const cleanParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: cleanRaw,
        confidencePercent: 95,
        side: 'back',
        language: 'eng',
        ocrLines: cleanLines
      });

      const noisyEnhancedRaw = `${SECRET_CNIC}\n~~ || ** == ;;\n### __ // ^^ !!\nPresent ~~~ Address\n| | | | | | |`;
      const noisyEnhancedLines = [
        makeLine(SECRET_CNIC, 52, [[SECRET_CNIC, 52]], 0),
        makeLine('~~ || ** == ;;', 28, [['~~', 28], ['||', 28], ['**', 28], ['==', 28], [';;', 28]], 1),
        makeLine('### __ // ^^ !!', 24, [['###', 24], ['__', 24], ['//', 24], ['^^', 24], ['!!', 24]], 2),
        makeLine('Present ~~~ Address', 41, [['Present', 41], ['~~~', 30], ['Address', 41]], 3),
        makeLine('| | | | | | |', 19, [['|', 19], ['|', 19], ['|', 19]], 4)
      ];
      const noisyParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: noisyEnhancedRaw,
        confidencePercent: 42,
        side: 'back',
        language: 'eng',
        ocrLines: noisyEnhancedLines
      });

      const cleanScore = scoreRawOcrCandidate({
        parsed: cleanParsed,
        rawText: cleanRaw,
        confidencePercent: 95,
        ocrLines: cleanLines
      });
      const noisyScore = scoreRawOcrCandidate({
        parsed: noisyParsed,
        rawText: noisyEnhancedRaw,
        confidencePercent: 42,
        ocrLines: noisyEnhancedLines
      });

      assert.ok(
        cleanScore > noisyScore,
        `Clean original/grayscale (${cleanScore}) must decisively outrank noisy enhanced (${noisyScore})`
      );

      // Even when structured fields = 0 on both candidates, richer readable raw text wins
      const partialUnstructuredText = 'Line A: Some readable text\nLine B: Additional label 12345';
      const partialParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: partialUnstructuredText,
        confidencePercent: 68,
        side: 'front',
        language: 'eng'
      });
      const tinyText = 'x';
      const tinyParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: tinyText,
        confidencePercent: 40,
        side: 'front',
        language: 'eng'
      });
      assert.equal(partialParsed.extractedFieldCount, 0);
      assert.equal(tinyParsed.extractedFieldCount, 0);
      const adopt = shouldAdoptRawOcrCandidate(
        {
          parsed: tinyParsed,
          score: scoreRawOcrCandidate({ parsed: tinyParsed, rawText: tinyText, confidencePercent: 40 }),
          nonWhitespaceChars: 1
        },
        {
          parsed: partialParsed,
          score: scoreRawOcrCandidate({ parsed: partialParsed, rawText: partialUnstructuredText, confidencePercent: 68 }),
          nonWhitespaceChars: partialUnstructuredText.replace(/\s+/g, '').length
        }
      );
      assert.equal(adopt, true, 'Candidate recovering genuinely readable raw text must be adopted even with 0 parsed fields');
    }

    // -------------------------------------------------------------------------
    // 3. Raw text preservation: keeps low-confidence text, exact original text,
    //    unparsed numbers/dates, and NEVER invents missing confidence values
    // -------------------------------------------------------------------------
    {
      const verbatimText = [
        'ISLAMIC REPUBLIC OF PAKISTAN',
        `Name: ${SECRET_NAME}`,
        `Identity Number: ${SECRET_CNIC}`,
        `Date of Birth: ${SECRET_DOB_RAW}`,
        `Date of Issue: ${SECRET_ISSUE_RAW}`,
        `Date of Expiry: ${SECRET_EXPIRY_RAW}`,
        'LowConfToken: UnclearWord99'
      ].join('\n');

      const captureWithNullConf = buildRawOcrPassCapture({
        side: 'front',
        language: 'eng',
        variant: 'original',
        psm: 'AUTO',
        rotationAngle: 0,
        rawText: verbatimText,
        confidencePercent: null,
        durationMs: 123
      });

      assert.equal(captureWithNullConf.rawText, verbatimText, 'Raw text must be preserved verbatim without normalization');
      assert.equal(captureWithNullConf.confidence, null, 'Missing engine confidence must stay null (never invented)');
      assert.equal(captureWithNullConf.lineCount, 7);
      assert.ok(captureWithNullConf.lines.every((l) => l.confidence === null));
      assert.ok(captureWithNullConf.lines.every((l) => l.words.every((w) => w.confidence === null)));
      assert.ok(captureWithNullConf.rawText.includes(SECRET_DOB_RAW), 'Unparsed space-separated date must remain in rawText');
      assert.ok(captureWithNullConf.rawText.includes(SECRET_ISSUE_RAW), 'Unparsed comma-separated date must remain in rawText');
      assert.ok(captureWithNullConf.rawText.includes(SECRET_EXPIRY_RAW), 'Unparsed colon-separated date must remain in rawText');

      // Low-confidence words must NOT be discarded from raw OCR capture
      const lowConfLines = [
        makeLine('UnclearWord99', 22, [['UnclearWord99', 22]], 0),
        makeLine(SECRET_CNIC, 41, [[SECRET_CNIC, 41]], 1)
      ];
      const lowConfCapture = buildRawOcrPassCapture({
        side: 'back',
        language: 'eng',
        variant: 'grayscale',
        psm: 'AUTO',
        rotationAngle: 0,
        rawText: `UnclearWord99\n${SECRET_CNIC}`,
        confidencePercent: 31,
        ocrLines: lowConfLines,
        durationMs: 88
      });
      assert.equal(lowConfCapture.wordCount, 2);
      assert.equal(lowConfCapture.lines[0].words[0].text, 'UnclearWord99');
      assert.equal(lowConfCapture.lines[0].words[0].confidence, 22);
      assert.equal(lowConfCapture.lines[1].words[0].text, SECRET_CNIC);
      assert.equal(lowConfCapture.lines[1].words[0].confidence, 41);
    }

    // -------------------------------------------------------------------------
    // 4. English-first / Urdu-second raw capture separation (mock pass runner)
    //    - Preserves both raw texts separately without overwriting either
    //    - Never discards Urdu raw text when Urdu markers are absent
    //    - Never leaks raw text in diagnostics or JSON.stringify(result)
    // -------------------------------------------------------------------------
    {
      const sampleImg = await renderSyntheticCard({
        width: 800,
        height: 480,
        bg: '#ffffff',
        fg: '#111111',
        lines: [{ text: 'PAKISTAN', y: 90, fontSize: 30, weight: 'bold' }]
      });
      const callOrder: string[] = [];
      const rawEng = `PAKISTAN\nName: ${SECRET_NAME}\nIdentity Number: ${SECRET_CNIC}`;
      // Deliberately omit standard Urdu CNIC markers to verify Phase 7J NEVER discards Urdu raw text.
      const rawUrdNoMarkers = 'علی رضا خان\n۱۲۳۴۵۶';

      const runner: LocalOcrPassRunner = async ({ assets, side, documentType, documentCountry, timeoutBudgetMs }) => {
        callOrder.push(`${side}:${assets.language}`);
        const text = assets.language === 'eng' ? rawEng : rawUrdNoMarkers;
        const conf = assets.language === 'eng' ? 84 : 38;
        const parsed = parseIdentityOcrText({
          documentType,
          documentCountry,
          side,
          language: assets.language,
          rawText: text,
          confidencePercent: conf
        });
        return {
          ...parsed,
          recognizedUrduMarkers: false,
          rawCapture: buildRawOcrPassCapture({
            side,
            language: assets.language,
            variant: assets.language === 'eng' ? 'original' : 'grayscale',
            psm: 'AUTO',
            rotationAngle: 0,
            rawText: text,
            confidencePercent: conf,
            durationMs: 42
          }),
          passDiagnostic: {
            language: assets.language,
            executed: true,
            status: parsed.isUnreadable ? 'UNREADABLE' : 'SUCCESS',
            durationMs: 42,
            budgetMs: timeoutBudgetMs,
            winningPsm: 'AUTO',
            winningRotationAngle: 0,
            recognizedUrduMarkers: false
          }
        };
      };

      const mockExtractor = createLocalTesseractOcrExtractor({
        recognizePassRunner: runner,
        maxConcurrency: 1
      });
      const mockRes = await mockExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: sampleImg
      });

      assert.deepEqual(callOrder, ['front:eng', 'front:urd']);
      assert.ok(mockRes.sides?.primary?.rawCapture, 'In-memory rawCapture must be attached on side result');
      assert.equal(mockRes.sides.primary.rawCapture.primary?.language, 'eng');
      assert.equal(mockRes.sides.primary.rawCapture.primary?.rawText, rawEng);
      assert.equal(mockRes.sides.primary.rawCapture.primary?.confidence, 84);
      assert.equal(mockRes.sides.primary.rawCapture.secondary?.language, 'urd');
      assert.equal(
        mockRes.sides.primary.rawCapture.secondary?.rawText,
        rawUrdNoMarkers,
        'Urdu raw text must be preserved even when Urdu CNIC markers are absent'
      );
      assert.equal(mockRes.sides.primary.rawCapture.secondary?.confidence, 38);

      // Strict privacy: rawCapture is non-enumerable and absent from diagnostics & JSON serialization
      const serializedResult = JSON.stringify(mockRes);
      const serializedDiag = JSON.stringify(mockRes.diagnostics);
      assert.ok(!serializedResult.includes(rawUrdNoMarkers), 'JSON.stringify(result) must NOT leak raw Urdu text');
      assert.ok(!serializedResult.includes('rawCapture'), 'rawCapture must be non-enumerable');
      assert.ok(!serializedDiag.includes(SECRET_NAME), 'diagnostics must NOT leak name');
      assert.ok(!serializedDiag.includes(SECRET_CNIC), 'diagnostics must NOT leak CNIC');
      assert.ok(!serializedDiag.includes(rawUrdNoMarkers), 'diagnostics must NOT leak raw Urdu text');
    }

    // -------------------------------------------------------------------------
    // 4b. Unicode-digit word confidence fidelity & noise-floor adoption guard
    // -------------------------------------------------------------------------
    {
      const mixedDigitLine: OcrLineConfidence = {
        text: '۱١۱٥۱٥٥٢۷ ۱۱۸۷۱۸٠۰۰٢٠٢۰ 42101-70000011',
        confidence: 51,
        words: [
          { text: '۱١۱٥۱٥٥٢۷', confidence: 47, lineIndex: 0 },
          { text: '۱۱۸۷۱۸٠۰۰٢٠٢۰', confidence: 28, lineIndex: 0 },
          { text: '42101-70000011', confidence: 77, lineIndex: 0 }
        ]
      };
      const parsedMixed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: mixedDigitLine.text,
        confidencePercent: 58,
        minFieldConfidence: 0.5,
        side: 'front',
        language: 'urd',
        ocrLines: [mixedDigitLine]
      });
      assert.equal(
        parsedMixed.fields.documentNumber,
        null,
        'Low-confidence (28%) Urdu digit token must not inherit higher line confidence (51%) and pass threshold'
      );
      assert.equal(parsedMixed.fieldOutcomes?.documentNumber, 'LOW_CONFIDENCE');

      const emptyParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: '',
        confidencePercent: 95,
        side: 'front',
        language: 'eng'
      });
      const zeroFieldNoiseParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'a 3 2 = =',
        confidencePercent: 33,
        side: 'front',
        language: 'urd'
      });
      assert.equal(
        shouldAdoptRawOcrCandidate(
          { parsed: emptyParsed, score: 33.25, nonWhitespaceChars: 0, rawConfidence: 95 },
          { parsed: zeroFieldNoiseParsed, score: 28.7, nonWhitespaceChars: 5, rawConfidence: 33 }
        ),
        false,
        'Zero-field low-confidence noise candidate must not replace a zero-text UNREADABLE pass'
      );
      const zeroFieldReadableParsed = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'Government of Pakistan National Identity Card',
        confidencePercent: 68,
        side: 'front',
        language: 'eng'
      });
      assert.equal(
        shouldAdoptRawOcrCandidate(
          { parsed: emptyParsed, score: 33.25, nonWhitespaceChars: 0, rawConfidence: 95 },
          { parsed: zeroFieldReadableParsed, score: 29.0, nonWhitespaceChars: 40, rawConfidence: 68 }
        ),
        true,
        'Genuinely readable text (conf >= 45, score > 15) must still replace a zero-text pass'
      );
    }

    // -------------------------------------------------------------------------
    // 5. Real local Tesseract OCR tests across image candidates
    //    (patterned back, patterned small/low-res multi-column front, low-contrast)
    // -------------------------------------------------------------------------
    const realExtractor = createLocalTesseractOcrExtractor({
      maxConcurrency: 1,
      englishTimeoutMs: 25_000,
      urduTimeoutMs: 18_000
    });

    // 5a. Patterned document back: must evaluate original/grayscale/enhanced and NOT pick noisy enhanced
    const patternedBack = await renderSyntheticCard({
      width: 960,
      height: 600,
      bg: '#dceadf',
      fg: '#1f2b22',
      pattern: true,
      density: 150,
      lines: [
        { text: SECRET_CNIC, x: 80, y: 140, fontSize: 32, weight: 'bold' },
        { text: 'Present Address: Model Town Lahore', x: 80, y: 210, fontSize: 24 },
        { text: 'Permanent Address: Model Town Lahore', x: 80, y: 255, fontSize: 24 }
      ]
    });
    const backRes = await realExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: patternedBack
    });
    const backRaw = backRes.sides?.primary?.rawCapture?.primary;
    assert.ok(backRaw, 'Real OCR must populate in-memory primary rawCapture');
    assert.ok(
      backRaw.candidatesEvaluated.some((c) => c.variant === 'original') &&
        backRaw.candidatesEvaluated.some((c) => c.variant === 'grayscale') &&
        backRaw.candidatesEvaluated.some((c) => c.variant === 'enhanced'),
      `Expected original, grayscale, and enhanced candidates to be evaluated; got ${backRaw.candidatesEvaluated.map((c) => c.variant).join(',')}`
    );
    assert.ok(
      backRaw.variant === 'original' || backRaw.variant === 'grayscale',
      `On patterned back, original or grayscale should beat degraded enhanced; got ${backRaw.variant}`
    );
    assert.ok(backRaw.rawText.includes(SECRET_CNIC), 'Winning raw text must preserve CNIC number');
    assert.ok(backRaw.rawText.includes('Model Town Lahore'), 'Winning raw text must preserve non-parsed address lines');
    assert.ok(backRaw.lineCount >= 3, `Expected >= 3 recognized lines, got ${backRaw.lineCount}`);
    assert.ok(backRaw.confidence !== null && backRaw.confidence >= 80, `Expected high confidence from original/grayscale, got ${backRaw.confidence}`);

    // 5b. Patterned small / low-resolution multi-column front
    const smallPatternedFront = await renderSyntheticCard({
      width: 640,
      height: 400,
      bg: '#dceadf',
      fg: '#1f2b22',
      pattern: true,
      lines: [
        { text: 'PAKISTAN   National Identity Card', x: 40, y: 55, fontSize: 16, weight: 'bold' },
        { text: 'Name', x: 40, y: 120, fontSize: 14 },
        { text: SECRET_NAME, x: 40, y: 150, fontSize: 18, weight: 'bold' },
        { text: 'Gender', x: 40, y: 195, fontSize: 13 },
        { text: 'Country of Stay', x: 200, y: 195, fontSize: 13 },
        { text: 'M', x: 40, y: 222, fontSize: 16 },
        { text: 'Pakistan', x: 200, y: 222, fontSize: 16 },
        { text: 'Identity Number', x: 40, y: 270, fontSize: 13 },
        { text: 'Date of Birth', x: 340, y: 270, fontSize: 13 },
        { text: SECRET_CNIC, x: 40, y: 300, fontSize: 16, weight: 'bold' },
        { text: '14.08.1991', x: 340, y: 300, fontSize: 16 }
      ]
    });
    const smallRes = await realExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: smallPatternedFront
    });
    const smallRaw = smallRes.sides?.primary?.rawCapture?.primary;
    assert.ok(smallRaw, 'Small/low-res patterned card must still preserve raw OCR capture');
    assert.ok(smallRaw.rawText.trim().length > 0, 'Small/low-res card must preserve genuinely readable raw text');
    assert.ok(
      smallRaw.candidatesEvaluated.some((c) => c.variant === 'original') &&
        smallRaw.candidatesEvaluated.some((c) => c.variant === 'grayscale') &&
        smallRaw.candidatesEvaluated.some((c) => c.variant === 'enhanced'),
      'Small/low-res patterned card must compare original, grayscale, and enhanced'
    );
    assert.ok(smallRaw.lineCount >= 3, 'Must retain multiple recognized lines');
    assert.ok(smallRes.sides?.primary?.rawCapture?.secondary !== null, 'Urdu secondary pass rawCapture must be retained separately for PK NATIONAL_ID');
    assert.equal(smallRes.sides?.primary?.rawCapture?.secondary?.language, 'urd');

    // 5c. Multi-line, multi-column clean English card preserves all columns, numbers, and dates
    const multiColFront = await renderSyntheticCard({
      width: 1200,
      height: 760,
      bg: '#ffffff',
      fg: '#111111',
      density: 200,
      lines: [
        { text: 'ISLAMIC REPUBLIC OF PAKISTAN', x: 50, y: 70, fontSize: 28, weight: 'bold' },
        { text: 'Name', x: 50, y: 150, fontSize: 20 },
        { text: SECRET_NAME, x: 50, y: 192, fontSize: 30, weight: 'bold' },
        { text: 'Identity Number', x: 50, y: 270, fontSize: 20 },
        { text: 'Date of Birth', x: 580, y: 270, fontSize: 20 },
        { text: SECRET_CNIC, x: 50, y: 312, fontSize: 28, weight: 'bold' },
        { text: '14.08.1991', x: 580, y: 312, fontSize: 28 },
        { text: 'Date of Issue', x: 50, y: 390, fontSize: 20 },
        { text: 'Date of Expiry', x: 580, y: 390, fontSize: 20 },
        { text: '14.08.2021', x: 50, y: 432, fontSize: 28 },
        { text: '14.08.2031', x: 580, y: 432, fontSize: 28 },
        { text: 'Extra Label: Tracking Ref 778899', x: 50, y: 530, fontSize: 24 }
      ]
    });
    const multiRes = await realExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: multiColFront
    });
    const multiRaw = multiRes.sides?.primary?.rawCapture?.primary;
    assert.ok(multiRaw);
    assert.ok(multiRaw.rawText.includes('ISLAMIC REPUBLIC OF PAKISTAN'));
    assert.ok(multiRaw.rawText.includes(SECRET_NAME));
    assert.ok(multiRaw.rawText.includes(SECRET_CNIC));
    assert.ok(multiRaw.rawText.includes('14.08.1991'));
    assert.ok(multiRaw.rawText.includes('14.08.2021'));
    assert.ok(multiRaw.rawText.includes('14.08.2031'));
    assert.ok(multiRaw.rawText.includes('778899'), 'Non-field numbers must be preserved in raw OCR text');

    // 5d. Low-contrast image still extracts cleanly via comparison with enhanced candidate
    const lowContrastFront = await renderSyntheticCard({
      width: 1200,
      height: 760,
      bg: '#c8c8c8',
      fg: '#8a8a8a',
      lines: [
        { text: 'COUNTRY: PAKISTAN', x: 50, y: 110, fontSize: 30, weight: 'bold' },
        { text: `Name: ${SECRET_NAME}`, x: 50, y: 200, fontSize: 30, weight: 'bold' },
        { text: `Identity Number: ${SECRET_CNIC}`, x: 50, y: 290, fontSize: 30, weight: 'bold' },
        { text: 'Date of Birth: 14.08.1991', x: 50, y: 380, fontSize: 30, weight: 'bold' },
        { text: 'Date of Expiry: 14.08.2031', x: 50, y: 470, fontSize: 30, weight: 'bold' }
      ]
    });
    const lowConRes = await realExtractor.extract({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      frontOrDataPage: lowContrastFront
    });
    assert.equal(lowConRes.status, 'EXTRACTED');
    assert.equal(lowConRes.fields.documentNumber, SECRET_CNIC);
    assert.ok(lowConRes.sides?.primary?.rawCapture?.primary?.rawText.includes(SECRET_CNIC));

    // 5e. Privacy & zero external network assertions
    assert.equal(fetchCalls.length, 0, `Unexpected external fetch calls: ${fetchCalls.join(', ')}`);
    const allLogs = loggedChunks.join('\n');
    assert.ok(!allLogs.includes(SECRET_CNIC), 'Console logs must never contain CNIC');
    assert.ok(!allLogs.includes(SECRET_NAME), 'Console logs must never contain holder name');
    assert.ok(!allLogs.includes('778899'), 'Console logs must never contain raw document text');
    assert.ok(!JSON.stringify(multiRes.diagnostics).includes(SECRET_CNIC), 'Diagnostics must never contain CNIC');
    assert.ok(!JSON.stringify(multiRes.diagnostics).includes(SECRET_NAME), 'Diagnostics must never contain name');
    assert.ok(!JSON.stringify(multiRes.diagnostics).includes('778899'), 'Diagnostics must never contain raw text');
  } finally {
    globalThis.fetch = originalFetch;
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }

  console.log('PASS: tests/rawOcrExtractionPhase7J.test.ts');
}

runTests().catch((err) => {
  console.error('FAIL: tests/rawOcrExtractionPhase7J.test.ts', err);
  process.exit(1);
});
