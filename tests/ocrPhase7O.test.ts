import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  computeOcrTargetDimensions,
  LOCAL_OCR_LOW_RES_LONG_EDGE,
  LOCAL_OCR_MAX_DIMENSION,
  LOCAL_OCR_MAX_INPUT_BYTES,
  LOCAL_OCR_MAX_PREPROCESSED_PIXELS,
  LOCAL_OCR_MIN_COUNTRY_CONFIDENCE,
  LOCAL_OCR_MIN_DATE_CONFIDENCE,
  LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE,
  LOCAL_OCR_MIN_FIELD_CONFIDENCE,
  LOCAL_OCR_MIN_NAME_CONFIDENCE,
  LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE,
  parseIdentityOcrText,
  preprocessImageForOcrVariants,
  reconcileSameLanguageCandidateFields,
  scoreRawOcrCandidate,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';

function makeLine(text: string, confidence: number): OcrLineConfidence {
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ text: w, confidence, lineIndex: 0 }));
  return { text, confidence, words };
}

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  };

  // 1. Small-image upscaling behavior (conservative bounds & existing contract preserved)
  await test('Small-image upscaling respects conservative bounds and preserves computeOcrTargetDimensions', async () => {
    const legacy = computeOcrTargetDimensions(500, 300, 1);
    assert.equal(legacy.targetWidth, 1000);
    assert.equal(legacy.targetHeight, 600);
    assert.equal(legacy.resized, true);

    const lowResBuf = await sharp({
      create: { width: 358, height: 226, channels: 4, background: { r: 220, g: 235, b: 220, alpha: 1 } }
    })
      .withMetadata({ density: 144 })
      .png()
      .toBuffer();

    const prep = await preprocessImageForOcrVariants(lowResBuf);
    assert.equal(prep.sourceWidth, 358);
    assert.equal(prep.sourceHeight, 226);
    assert.equal(prep.width, 716);
    assert.equal(prep.height, 452);
    assert.ok(prep.upscaledBuffer, 'expected upscaledBuffer for longEdge < 800 px');
    assert.ok(prep.upscaledNormBuffer, 'expected upscaledNormBuffer for longEdge < 800 px');

    const upMeta = await sharp(prep.upscaledBuffer!).metadata();
    assert.equal(upMeta.width, 895);
    assert.equal(upMeta.height, 565);
    assert.equal(upMeta.density, 144);

    const normMeta = await sharp(prep.upscaledNormBuffer!).metadata();
    assert.equal(normMeta.width, 1074);
    assert.equal(normMeta.height, 678);
    assert.equal(normMeta.density, 144);

    // Larger low-res image (700x440) must cap at LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE (1600 px)
    const capBuf = await sharp({
      create: { width: 700, height: 440, channels: 3, background: { r: 240, g: 240, b: 240 } }
    })
      .png()
      .toBuffer();
    const capPrep = await preprocessImageForOcrVariants(capBuf);
    assert.ok(capPrep.upscaledBuffer && capPrep.upscaledNormBuffer);
    const capUpMeta = await sharp(capPrep.upscaledBuffer!).metadata();
    const capNormMeta = await sharp(capPrep.upscaledNormBuffer!).metadata();
    assert.ok(Math.max(capUpMeta.width!, capUpMeta.height!) <= LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE);
    assert.ok(Math.max(capNormMeta.width!, capNormMeta.height!) <= LOCAL_OCR_UPSCALE_TARGET_LONG_EDGE);
    assert.ok(capUpMeta.width! * capUpMeta.height! <= LOCAL_OCR_MAX_PREPROCESSED_PIXELS);
    assert.ok(capNormMeta.width! * capNormMeta.height! <= LOCAL_OCR_MAX_PREPROCESSED_PIXELS);
  });

  // 2. Original image preservation
  await test('Original image bytes remain untouched for upright in-bounds low-resolution inputs', async () => {
    const lowResBuf = await sharp({
      create: { width: 358, height: 226, channels: 4, background: { r: 210, g: 225, b: 210, alpha: 1 } }
    })
      .png()
      .toBuffer();

    const prep = await preprocessImageForOcrVariants(lowResBuf);
    assert.ok(prep.originalBuffer.equals(lowResBuf), 'originalBuffer must be identical bytes');
    const origMeta = await sharp(prep.originalBuffer).metadata();
    assert.equal(origMeta.width, 358);
    assert.equal(origMeta.height, 226);
    assert.equal(origMeta.channels, 4);
  });

  // 3. Enhanced candidate generation threshold & grayscale output
  await test('Low-res threshold generates unsharpened grayscale candidates only below 800 px long edge', async () => {
    const belowThreshold = await sharp({
      create: { width: LOCAL_OCR_LOW_RES_LONG_EDGE - 1, height: 500, channels: 3, background: { r: 200, g: 200, b: 200 } }
    })
      .png()
      .toBuffer();
    const belowPrep = await preprocessImageForOcrVariants(belowThreshold);
    assert.ok(belowPrep.upscaledBuffer);
    assert.ok(belowPrep.upscaledNormBuffer);
    const upMeta = await sharp(belowPrep.upscaledBuffer!).metadata();
    const normMeta = await sharp(belowPrep.upscaledNormBuffer!).metadata();
    assert.equal(upMeta.space, 'b-w');
    assert.equal(normMeta.space, 'b-w');

    const atThreshold = await sharp({
      create: { width: LOCAL_OCR_LOW_RES_LONG_EDGE, height: 500, channels: 3, background: { r: 200, g: 200, b: 200 } }
    })
      .png()
      .toBuffer();
    const atPrep = await preprocessImageForOcrVariants(atThreshold);
    assert.equal(atPrep.upscaledBuffer, undefined);
    assert.equal(atPrep.upscaledNormBuffer, undefined);
  });

  // 4. Candidate selection and safe non-conflicting field preservation
  await test('Candidate scoring prefers structured high-confidence reads and preserves non-conflicting fields', () => {
    const noisyText = '### *** @@@ ~~ ' + 'x'.repeat(240) + ' !!! ??? ///';
    const noisyLines = [makeLine(noisyText, 28)];
    const noisyParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: noisyText,
      confidencePercent: 28,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: noisyLines
    });

    const cleanWinnerText = [
      'Identity Number',
      '38403-9346396-1',
      'Date of Birth',
      '10.11.1987',
      'Date of Issue',
      '12.06.2013',
      'Date of Expiry',
      '12.06.2020',
      'Country of Stay',
      'Pakistan'
    ].join('\n');
    const cleanWinnerLines = [
      makeLine('Identity Number', 90),
      makeLine('38403-9346396-1', 74),
      makeLine('Date of Birth', 92),
      makeLine('10.11.1987', 91),
      makeLine('Date of Issue', 90),
      makeLine('12.06.2013', 95),
      makeLine('Date of Expiry', 90),
      makeLine('12.06.2020', 85),
      makeLine('Country of Stay', 88),
      makeLine('Pakistan', 88)
    ];
    const cleanWinnerParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: cleanWinnerText,
      confidencePercent: 78,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: cleanWinnerLines
    });

    const noisyScore = scoreRawOcrCandidate({
      parsed: noisyParsed,
      rawText: noisyText,
      confidencePercent: 28,
      ocrLines: noisyLines
    });
    const cleanScore = scoreRawOcrCandidate({
      parsed: cleanWinnerParsed,
      rawText: cleanWinnerText,
      confidencePercent: 78,
      ocrLines: cleanWinnerLines
    });
    assert.ok(cleanScore > noisyScore, 'clean structured candidate must outscore longer noisy text');
    assert.equal(cleanWinnerParsed.fields.legalFullName, null);

    // Donor candidate from same language and orientation recovers Name cleanly above threshold.
    const donorText = ['Name', 'Saif Ullah', 'Country of Stay', 'Pakistan'].join('\n');
    const donorLines = [
      makeLine('Name', 90),
      makeLine('Saif Ullah', 96),
      makeLine('Country of Stay', 90),
      makeLine('Pakistan', 92)
    ];
    const donorParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: donorText,
      confidencePercent: 80,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: donorLines
    });

    // Rotated candidate with a different name must be ignored (same orientation only).
    const rotatedDonorParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'Name\nWrong Person',
      confidencePercent: 85,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: [makeLine('Name', 90), makeLine('Wrong Person', 90)]
    });

    // Low-confidence donor field below threshold must NOT be merged.
    const lowConfDonorParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'Date of Birth\n01.01.1999',
      confidencePercent: 50,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: [makeLine('Date of Birth', 80), makeLine('01.01.1999', 45)]
    });

    const reconciled = reconcileSameLanguageCandidateFields(
      cleanWinnerParsed,
      [
        { parsed: cleanWinnerParsed, rotationAngle: 0 },
        { parsed: donorParsed, rotationAngle: 0 },
        { parsed: rotatedDonorParsed, rotationAngle: 180 },
        { parsed: lowConfDonorParsed, rotationAngle: 0 }
      ],
      {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rotationAngle: 0
      }
    );

    assert.equal(reconciled.fields.legalFullName, 'Saif Ullah');
    assert.equal(reconciled.provenance.legalFullName?.confidence, 0.96);
    assert.equal(reconciled.fields.documentNumber, '38403-9346396-1');
    assert.equal(reconciled.fields.dateOfBirth, '1987-11-10');
    assert.equal(reconciled.fields.issueDate, '2013-06-12');
    assert.equal(reconciled.fields.expiryDate, '2020-06-12');
    assert.equal(reconciled.fields.documentCountry, 'PK');
    assert.equal(reconciled.fieldOutcomes?.legalFullName, 'FOUND');
    assert.equal(reconciled.conflictingFields, undefined);
    // Verify thresholds remain strict and unchanged.
    assert.equal(LOCAL_OCR_MIN_DOCUMENT_NUMBER_CONFIDENCE, 0.65);
    assert.equal(LOCAL_OCR_MIN_DATE_CONFIDENCE, 0.6);
    assert.equal(LOCAL_OCR_MIN_NAME_CONFIDENCE, 0.6);
    assert.equal(LOCAL_OCR_MIN_COUNTRY_CONFIDENCE, 0.55);
  });

  // 5. No degradation of high-resolution image processing
  await test('High-resolution CNIC regression image stays untouched with no upscaled variants', async () => {
    const hiResPath = path.resolve(
      'public/assets/aistudio/Pakistani_National_Identity_Card_Close-Up_656812ba.png'
    );
    const hiResBuf = fs.readFileSync(hiResPath);
    const prep = await preprocessImageForOcrVariants(hiResBuf);
    assert.equal(prep.sourceWidth, 1592);
    assert.equal(prep.sourceHeight, 988);
    assert.equal(prep.width, 1592);
    assert.equal(prep.height, 988);
    assert.equal(prep.upscaledBuffer, undefined);
    assert.equal(prep.upscaledNormBuffer, undefined);
    assert.ok(prep.originalBuffer.equals(hiResBuf));
  });

  // 6. CNIC ambiguity & cross-candidate conflict safety
  await test('Corrupted CNIC tokens stay rejected and disagreeing candidates flag INTRA_SIDE_CONFLICT', () => {
    for (const badToken of ['38403-93463%-1', '38403-93463%6-1']) {
      const parsedBad = parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: `Identity Number\n${badToken}`,
        confidencePercent: 80,
        minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
        side: 'front',
        language: 'eng',
        ocrLines: [makeLine('Identity Number', 90), makeLine(badToken, 70)]
      });
      assert.equal(parsedBad.fields.documentNumber, null, `must reject ${badToken}`);
      assert.equal(parsedBad.fieldOutcomes?.documentNumber, 'PARSE_REJECTED');
    }

    const candA = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'Identity Number\n38403-9346396-1\nDate of Birth\n10.11.1987',
      confidencePercent: 80,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: [
        makeLine('Identity Number', 92),
        makeLine('38403-9346396-1', 78),
        makeLine('Date of Birth', 90),
        makeLine('10.11.1987', 90)
      ]
    });
    const candB = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'Identity Number\n38403-9346398-1',
      confidencePercent: 75,
      minFieldConfidence: LOCAL_OCR_MIN_FIELD_CONFIDENCE,
      side: 'front',
      language: 'eng',
      ocrLines: [makeLine('Identity Number', 90), makeLine('38403-9346398-1', 72)]
    });

    const conflicted = reconcileSameLanguageCandidateFields(
      candA,
      [
        { parsed: candA, rotationAngle: 0 },
        { parsed: candB, rotationAngle: 0 }
      ],
      {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rotationAngle: 0
      }
    );
    assert.equal(conflicted.fields.documentNumber, null);
    assert.equal(conflicted.fieldOutcomes?.documentNumber, 'INTRA_SIDE_CONFLICT');
    assert.ok(conflicted.conflictingFields?.includes('documentNumber'));
    assert.equal(conflicted.fields.dateOfBirth, '1987-11-10');
  });

  // 7. Image size and memory limits
  await test('Preprocessing enforces empty-buffer, max-byte, and max-dimension/pixel limits', async () => {
    await assert.rejects(() => preprocessImageForOcrVariants(Buffer.alloc(0)));
    await assert.rejects(() =>
      preprocessImageForOcrVariants(Buffer.alloc(LOCAL_OCR_MAX_INPUT_BYTES + 1))
    );

    const oversized = await sharp({
      create: { width: 4200, height: 2800, channels: 3, background: { r: 230, g: 230, b: 230 } }
    })
      .png()
      .toBuffer();
    const prep = await preprocessImageForOcrVariants(oversized);
    assert.ok(Math.max(prep.width, prep.height) <= LOCAL_OCR_MAX_DIMENSION);
    assert.ok(prep.width * prep.height <= LOCAL_OCR_MAX_PREPROCESSED_PIXELS + 10_000);
    assert.equal(prep.upscaledBuffer, undefined);
    assert.equal(prep.upscaledNormBuffer, undefined);
  });

  console.log(`\nALL ${passed} PHASE 7O TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
