import assert from 'node:assert/strict';
import {
  mergeBilingualSideResults,
  parseIdentityOcrText,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';
import {
  inspectPakistanCnicToken,
  lineHasAmbiguousOrRejectedCnicToken,
  normalizePakistanCnicNumber,
  textHasUrduPakistanCnicMarkers
} from '../src/server/ocr/profiles/pkNationalId.ts';

function mkWord(text: string, confidence: number, lineIndex: number) {
  return { text, confidence, lineIndex };
}

function runTests() {
  // 1. English label spelling variations observed on real CNIC Tesseract output.
  {
    const parsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN National Identity Card',
        'Mdentity Number, | Date of Girth',
        '38403-9346396-1 | 10.11.1987',
        'Dateofissue | Tate of Expiry',
        '12.06.2013 | 12.06.2020',
        'Coimiry of Stay',
        'Pakistan'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(parsed.fields.documentNumber, '38403-9346396-1');
    assert.equal(parsed.fields.dateOfBirth, '1987-11-10');
    assert.equal(parsed.fields.issueDate, '2013-06-12');
    assert.equal(parsed.fields.expiryDate, '2020-06-12');
    assert.equal(parsed.fields.documentCountry, 'PK');

    const entityLabel = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'entity Number   "Date of Birth',
        '38403-9346396-1 | 10.11.1987',
        'Identity Novbe',
        '38403-9346396-1'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(entityLabel.fields.documentNumber, '38403-9346396-1');
    assert.equal(entityLabel.fields.dateOfBirth, '1987-11-10');
  }

  // 2. Correct label-to-value association: noise line between stacked date headers
  //    must NOT cause expiryDate to steal issueDate (12.06.2013).
  {
    const fallbackSparse = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN National identity Card',
        'entity Number   "Date of Birth',
        '38403-93463%-1',
        '10.11.1987',
        'Date of issue',
        'ots castioe Bh',
        '"Date of Expiry',
        '©',
        '12.06.2013',
        '12.06.2020'
      ].join('\n'),
      confidencePercent: 70,
      side: 'front',
      language: 'eng'
    });
    assert.equal(fallbackSparse.fields.issueDate, '2013-06-12');
    assert.equal(fallbackSparse.fields.expiryDate, '2020-06-12');
    assert.equal(fallbackSparse.fields.documentNumber, null);
    assert.equal(fallbackSparse.fieldOutcomes?.documentNumber, 'PARSE_REJECTED');

    // Also guard non-chronological stacked dates: never assign wrong single value.
    const badOrder = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Date of issue',
        'noise gap',
        'Date of Expiry',
        '12.06.2025',
        '12.06.2015'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(badOrder.fields.issueDate ?? null, null);
    assert.equal(badOrder.fields.expiryDate, null);
  }

  // 3. Safe CNIC digit normalization: narrow 1-to-1 confusables, Urdu digits, Unicode dash;
  //    reject longer fused tokens and >2 substitutions.
  {
    assert.equal(normalizePakistanCnicNumber('384O3-9346396-l'), '38403-9346396-1');
    assert.equal(normalizePakistanCnicNumber('۳۸۴۰۳–۹۳۴۶۳۹۶–۱'), '38403-9346396-1');
    assert.equal(normalizePakistanCnicNumber('38403-9346396-1'), '38403-9346396-1');
    assert.equal(normalizePakistanCnicNumber('384OO-I346396-1'), null); // 3 confusables > 2
    assert.equal(normalizePakistanCnicNumber('8738403-0346396-1'), null); // fused leading digits
    assert.equal(normalizePakistanCnicNumber('38403-934639-1'), null); // only 12 digits

    const parsedFused = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\n8738403-0346396-1',
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(parsedFused.fields.documentNumber, null);
  }

  // 4. Ambiguous CNIC symbol rejection and PARSE_REJECTED diagnostic without a label.
  {
    assert.equal(inspectPakistanCnicToken('38403-93463%-1').status, 'AMBIGUOUS_SYMBOL');
    assert.equal(inspectPakistanCnicToken('38403-93463%6-1').status, 'AMBIGUOUS_SYMBOL');
    assert.equal(lineHasAmbiguousOrRejectedCnicToken('38403-93463%6-1 = 10.11.1987'), true);
    assert.equal(lineHasAmbiguousOrRejectedCnicToken('38403-93463%-1'), true);
    assert.equal(lineHasAmbiguousOrRejectedCnicToken('38403-9346396-1'), false);

    const noLabelAmbiguous = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\n38403-93463%6-1',
      confidencePercent: 80,
      side: 'front',
      language: 'eng'
    });
    assert.equal(noLabelAmbiguous.fields.documentNumber, null);
    assert.equal(noLabelAmbiguous.fieldOutcomes?.documentNumber, 'PARSE_REJECTED');
  }

  // 5. Urdu label recognition with bidi marks, izafat kasra, tatweel, Arabic variants,
  //    ki-tarikh forms, and RTL value-before-label ordering across all CNIC fields.
  {
    const urdText = [
      '\u200Fاسلامی جمہوریہ پاکستان',
      '\u200Fسیف اللہ :\u200Fنام',
      '\u200Fغلام حسین :نام والد',
      '\u200F۳۸۴۰۳-۹۳۴۶۳۹۶-۱ :شناختی كـارڈ نمبر',
      '\u200F۱۰.۱۱.۱۹۸۷ :تاریخِ پیدائش',
      '\u200F۱۲.۰۶.۲۰۱۳ :اجراء کی تاریخ',
      '\u200F۱۲.۰۶.۲۰۲۰ :تنسیخ کی تاریخ'
    ].join('\n');

    assert.equal(textHasUrduPakistanCnicMarkers(urdText), true);
    const parsedUrd = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: urdText,
      confidencePercent: 88,
      side: 'front',
      language: 'urd'
    });
    assert.equal(parsedUrd.fields.legalFullName, 'سیف اللہ');
    assert.equal(parsedUrd.fields.documentNumber, '38403-9346396-1');
    assert.equal(parsedUrd.fields.dateOfBirth, '1987-11-10');
    assert.equal(parsedUrd.fields.issueDate, '2013-06-12');
    assert.equal(parsedUrd.fields.expiryDate, '2020-06-12');
    assert.equal(parsedUrd.fields.documentCountry, 'PK');

    // Guardian label with bidi + kasra must never leak into holder name.
    const fatherOnlyUrd = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\n\u200Fوالد كا نام: غلام حسین',
      confidencePercent: 90,
      side: 'front',
      language: 'urd'
    });
    assert.equal(fatherOnlyUrd.fields.legalFullName, null);
    assert.equal(fatherOnlyUrd.fieldOutcomes?.legalFullName, 'MISSING');
  }

  // 6. Weak marker-less Urdu output (e.g. conf=64% matching real high-res dummy output)
  //    must NOT overwrite English, introduce wrong CNIC digits, trigger false conflict,
  //    or pollute primary fieldOutcomes.
  {
    const engLines: OcrLineConfidence[] = [
      { text: 'PAKISTAN', confidence: 95, words: [mkWord('PAKISTAN', 95, 0)] },
      { text: 'Name: Saif Ullah', confidence: 94, words: [mkWord('Name:', 92, 1), mkWord('Saif', 94, 1), mkWord('Ullah', 95, 1)] },
      { text: 'Identity Number: 38403-9346396-1', confidence: 92, words: [mkWord('Identity', 90, 2), mkWord('Number:', 92, 2), mkWord('38403-9346396-1', 92, 2)] },
      { text: 'Date of Birth: 10.11.1987', confidence: 95, words: [mkWord('Date', 95, 3), mkWord('of', 95, 3), mkWord('Birth:', 95, 3), mkWord('10.11.1987', 95, 3)] }
    ];
    const strongEng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: engLines.map((l) => l.text).join('\n'),
      confidencePercent: 86,
      side: 'front',
      language: 'eng',
      ocrLines: engLines
    });
    const weakMarkerlessUrd = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: '38403-4346306-1\nName: Wrong Noise\nDate of Expiry: 01.01.2025\nDate of Expiry: 02.02.2026',
      confidencePercent: 64,
      side: 'front',
      language: 'urd'
    });
    const merged = mergeBilingualSideResults(strongEng, weakMarkerlessUrd, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: false
    });
    assert.equal(merged.fields.legalFullName, 'Saif Ullah');
    assert.equal(merged.provenance.legalFullName?.language, 'eng');
    assert.equal(merged.fields.documentNumber, '38403-9346396-1');
    assert.equal(merged.provenance.documentNumber?.language, 'eng');
    assert.equal(merged.fields.dateOfBirth, '1987-11-10');
    assert.equal(merged.fields.expiryDate, null);
    assert.equal(merged.conflictingFields ?? undefined, undefined);
    // Primary fieldOutcomes must not be polluted by weak marker-less Urdu INTRA_SIDE_CONFLICT
    assert.equal(merged.fieldOutcomes?.expiryDate, 'MISSING');
  }

  // 7. Genuine high-confidence bilingual conflicts MUST remain inconclusive (cleared +
  //    CROSS_SCRIPT_CONFLICT), while agreeing fields preserve highest-confidence provenance.
  {
    const eng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nIdentity Number: 38403-9346396-1\nDate of Birth: 10.11.1987',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    const urdConflict = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\nشناختی کارڈ نمبر: ۳۸۴۰۳-۰۳۴۶۳۹۶-۱\nتاریخ پیدائش: ۱۰.۱۱.۱۹۸۷',
      confidencePercent: 92,
      side: 'front',
      language: 'urd'
    });
    const merged = mergeBilingualSideResults(eng, urdConflict, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: true
    });
    assert.equal(merged.fields.documentNumber, null);
    assert.ok(merged.conflictingFields?.includes('documentNumber'));
    assert.equal(merged.fieldOutcomes?.documentNumber, 'CROSS_SCRIPT_CONFLICT');
    assert.equal(merged.fields.dateOfBirth, '1987-11-10');
    assert.equal(merged.provenance.dateOfBirth?.language, 'urd');
    assert.equal(merged.provenance.dateOfBirth?.confidence, 0.92);
  }

  console.log('PASS: tests/ocrPhase7N.test.ts');
}

runTests();
