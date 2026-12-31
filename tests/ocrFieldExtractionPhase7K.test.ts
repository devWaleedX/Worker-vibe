import assert from 'node:assert/strict';
import {
  cleanExtractedName,
  mergeBilingualSideResults,
  parseIdentityOcrText,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';

function mkWord(text: string, confidence: number, lineIndex: number) {
  return { text, confidence, lineIndex };
}

function runTests() {
  // 1. Name extraction: strips OCR edge quotes/symbols, splits trailing column noise,
  //    and strictly rejects labels, country names, and guardian lines.
  {
    assert.equal(cleanExtractedName('“Saif Ullah™'), 'Saif Ullah');
    assert.equal(cleanExtractedName('—Ayesha Khan—'), 'Ayesha Khan');
    assert.equal(cleanExtractedName('Pakistan'), null);
    assert.equal(cleanExtractedName('National Identity Card'), null);
    assert.equal(cleanExtractedName('Holder Signature'), null);
    assert.equal(cleanExtractedName('Country of Stay'), null);

    const parsedName = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN National Identity Card',
        'Name',
        '“Tariq Mahmood™',
        'Father Name',
        'Rashid Mahmood'
      ].join('\n'),
      confidencePercent: 88,
      side: 'front',
      language: 'eng'
    });
    assert.equal(parsedName.fields.legalFullName, 'Tariq Mahmood');
    assert.equal(parsedName.fields.documentCountry, 'PK');

    const parsedColName = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nName: Sana Tariq | ###',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(parsedColName.fields.legalFullName, 'Sana Tariq');

    const fatherOnly = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nFather Name\nRashid Mahmood',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(fatherOnly.fields.legalFullName, null);
  }

  // 2. Date identification: handles collapsed/minor-typo labels and stacked header blocks
  //    with 1-char noise line; NEVER assigns bare dates without explicit labels or bad order.
  {
    const colDates = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Dateofissue | Date of Expiry',
        '12.06.2013              12.06.2020'
      ].join('\n'),
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(colDates.fields.issueDate, '2013-06-12');
    assert.equal(colDates.fields.expiryDate, '2020-06-12');

    const stackedDates = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Date of issue',
        '“Tate of Expiry',
        'o',
        '12.06.2013',
        '12.06.2020'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(stackedDates.fields.issueDate, '2013-06-12');
    assert.equal(stackedDates.fields.expiryDate, '2020-06-12');

    // Bare dates without labels must NOT be guessed by order.
    const bareDates = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\n12.06.2013\n12.06.2020',
      confidencePercent: 95,
      side: 'front',
      language: 'eng'
    });
    assert.equal(bareDates.fields.dateOfBirth, null);
    assert.equal(bareDates.fields.issueDate ?? null, null);
    assert.equal(bareDates.fields.expiryDate, null);

    // Reversed chronological stacked block must be rejected entirely.
    const reversedStacked = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Date of Issue',
        'Date of Expiry',
        '12.06.2025',
        '12.06.2020'
      ].join('\n'),
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(reversedStacked.fields.issueDate ?? null, null);
    assert.equal(reversedStacked.fields.expiryDate, null);
  }

  // 3. CNIC confidence attribution: exact single-word and contiguous span matching only;
  //    never pulls confidence from neighbor words and never inflates genuinely low confidence.
  {
    const neighborLine: OcrLineConfidence = {
      text: '35202-1234567-1 | 10.11.1987',
      confidence: 60,
      words: [
        mkWord('35202-1234567-1', 91, 1),
        mkWord('|', 56, 1),
        mkWord('10.11.1987', 40, 1)
      ]
    };
    const exactMatch = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: `PAKISTAN\n${neighborLine.text}`,
      confidencePercent: 80,
      side: 'front',
      language: 'eng',
      ocrLines: [
        { text: 'PAKISTAN', confidence: 95, words: [mkWord('PAKISTAN', 95, 0)] },
        neighborLine
      ]
    });
    assert.equal(exactMatch.fields.documentNumber, '35202-1234567-1');
    assert.equal(exactMatch.provenance.documentNumber?.confidence, 0.91);

    // Split across contiguous words keeps the true minimum of those contiguous words only.
    const splitLine: OcrLineConfidence = {
      text: 'Identity No: 35202 - 1234567 - 1',
      confidence: 88,
      words: [
        mkWord('Identity', 80, 1),
        mkWord('No:', 80, 1),
        mkWord('35202', 89, 1),
        mkWord('-', 95, 1),
        mkWord('1234567', 84, 1),
        mkWord('-', 95, 1),
        mkWord('1', 92, 1)
      ]
    };
    const splitMatch = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: `PAKISTAN\n${splitLine.text}`,
      confidencePercent: 88,
      side: 'front',
      language: 'eng',
      ocrLines: [
        { text: 'PAKISTAN', confidence: 95, words: [mkWord('PAKISTAN', 95, 0)] },
        splitLine
      ]
    });
    assert.equal(splitMatch.fields.documentNumber, '35202-1234567-1');
    assert.equal(splitMatch.provenance.documentNumber?.confidence, 0.84);

    // Genuinely low-confidence 13-digit word (23%) must stay LOW_CONFIDENCE.
    const lowConfLine: OcrLineConfidence = {
      text: '3840393463961 | 10.11.1987',
      confidence: 52,
      words: [
        mkWord('3840393463961', 23, 1),
        mkWord('|', 56, 1),
        mkWord('10.11.1987', 78, 1)
      ]
    };
    const lowConfRes = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: `PAKISTAN\n${lowConfLine.text}`,
      confidencePercent: 59,
      side: 'front',
      language: 'eng',
      ocrLines: [
        { text: 'PAKISTAN', confidence: 95, words: [mkWord('PAKISTAN', 95, 0)] },
        lowConfLine
      ]
    });
    assert.equal(lowConfRes.fields.documentNumber, null);
    assert.equal(lowConfRes.fieldOutcomes?.documentNumber, 'LOW_CONFIDENCE');
  }

  // 4. English-only result remains intact when secondary pass is unreadable/empty.
  {
    const eng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Name: Bilal Ahmed',
        'Identity Number: 42101-5556667-3',
        'Date of Birth: 10.10.1990',
        'Date of Issue: 10.10.2020',
        'Date of Expiry: 10.10.2030'
      ].join('\n'),
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    const emptyUrd = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: '',
      confidencePercent: 0,
      side: 'front',
      language: 'urd'
    });
    const merged = mergeBilingualSideResults(eng, emptyUrd, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: false
    });
    assert.equal(merged.fields.legalFullName, 'Bilal Ahmed');
    assert.equal(merged.fields.documentNumber, '42101-5556667-3');
    assert.equal(merged.fields.dateOfBirth, '1990-10-10');
    assert.equal(merged.fields.issueDate, '2020-10-10');
    assert.equal(merged.fields.expiryDate, '2030-10-10');
    assert.equal(merged.conflictingFields, undefined);
  }

  // 5. Weak marker-less Urdu OCR (< 0.55 page confidence) must NOT cause false conflicts
  //    against strong English fields.
  {
    const strongEng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Name: Amina Tariq',
        'Identity Number: 42101-7000001-1',
        'Date of Birth: 15.03.1994'
      ].join('\n'),
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    const weakNoiseUrd = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: '1386200121103',
      confidencePercent: 30,
      minFieldConfidence: 0.2,
      side: 'front',
      language: 'urd'
    });
    const merged = mergeBilingualSideResults(strongEng, weakNoiseUrd, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: false
    });
    assert.equal(merged.fields.documentNumber, '42101-7000001-1');
    assert.equal(merged.fields.dateOfBirth, '1994-03-15');
    assert.equal(merged.conflictingFields, undefined);
    assert.equal(merged.fieldOutcomes?.documentNumber, 'FOUND');
  }

  // 6. Genuine bilingual conflict (Urdu WITH markers and reliable confidence) must clear
  //    the conflicting field and record CROSS_SCRIPT_CONFLICT.
  {
    const eng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nIdentity Number: 42101-7000001-1\nDate of Birth: 15.03.1994',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    const genuineUrdConflict = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\nشناختی نمبر: 35202-9999999-9\nتاریخ پیدائش: 15.03.1994',
      confidencePercent: 88,
      side: 'front',
      language: 'urd'
    });
    const mergedConflict = mergeBilingualSideResults(eng, genuineUrdConflict, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: true
    });
    assert.equal(mergedConflict.fields.documentNumber, null);
    assert.ok(mergedConflict.conflictingFields?.includes('documentNumber'));
    assert.equal(mergedConflict.fieldOutcomes?.documentNumber, 'CROSS_SCRIPT_CONFLICT');
    assert.equal(mergedConflict.fields.dateOfBirth, '1994-03-15');
  }

  console.log('PASS: tests/ocrFieldExtractionPhase7K.test.ts');
}

runTests();
