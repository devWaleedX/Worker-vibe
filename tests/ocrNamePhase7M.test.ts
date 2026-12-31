import assert from 'node:assert/strict';
import {
  mergeBilingualSideResults,
  parseIdentityOcrText,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';

function mkWord(text: string, confidence: number, lineIndex: number) {
  return { text, confidence, lineIndex };
}

function runTests() {
  // 1. Holder name with clear English label variants (including Holder's Name, Cardholder Name, Narne).
  {
    const standard = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: "PAKISTAN\nHolder's Name: Amina Tariq",
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(standard.fields.legalFullName, 'Amina Tariq');

    const cardholder = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nCardholder Name\nBilal Ahmed',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(cardholder.fields.legalFullName, 'Bilal Ahmed');

    const ocrVariant = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nNarne: Sana Tariq',
      confidencePercent: 88,
      side: 'front',
      language: 'eng'
    });
    assert.equal(ocrVariant.fields.legalFullName, 'Sana Tariq');
  }

  // 2. Holder name with supported Urdu labels (including RTL value-before-label order).
  {
    const urdInline = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\nکارڈ ہولڈر کا نام: علی رضا',
      confidencePercent: 88,
      side: 'front',
      language: 'urd'
    });
    assert.equal(urdInline.fields.legalFullName, 'علی رضا');

    const urdRtl = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\nسلمان خان :نام',
      confidencePercent: 88,
      side: 'front',
      language: 'urd'
    });
    assert.equal(urdRtl.fields.legalFullName, 'سلمان خان');
  }

  // 3. Name positioned separately from its label (below across 1-char noise line & above label).
  {
    const belowWithNoise = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nName\n|\nAyesha Khan',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(belowWithNoise.fields.legalFullName, 'Ayesha Khan');

    const aboveLabel = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nHamza Malik\nName\nFather Name\nTariq Malik',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(aboveLabel.fields.legalFullName, 'Hamza Malik');
  }

  // 4. Father / husband / mother / guardian name rejection (including Father Narne, نام والد, above-label guard).
  {
    const guardianOnly = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Father Narne',
        'Ghulam Hussain',
        'Husband Name: Imran Ali',
        'Mother Name: Fatima Bibi',
        'Guardian Name: Usman Khan',
        'نام والد: رشید احمد'
      ].join('\n'),
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    assert.equal(guardianOnly.fields.legalFullName, null);
    assert.equal(guardianOnly.fieldOutcomes?.legalFullName, 'MISSING');

    // Above-label lookup must NEVER steal the father's name line immediately following Father Name.
    const noStealFather = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nFather Name\nGhulam Hussain\nName\nGender: M',
      confidencePercent: 90,
      side: 'front',
      language: 'eng'
    });
    assert.equal(noStealFather.fields.legalFullName, null);
  }

  // 5. Address, district/province, and document heading rejection (English & Urdu).
  {
    const addressHeader = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'Name: Islamic Republic of Pakistan',
        'Name: District Lahore Punjab',
        'Name: House Street Model Town',
        'Name: ضلع لاہور صوبہ پنجاب',
        'Name: محلہ اسلام آباد'
      ].join('\n'),
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    assert.equal(addressHeader.fields.legalFullName, null);
  }

  // 6. Conflicting bilingual same-script holder names must clear legalFullName & record CROSS_SCRIPT_CONFLICT.
  {
    const eng = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN\nName: Saif Ullah',
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    const urdSameScriptConflict = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'پاکستان\nName: Usman Farooq',
      confidencePercent: 90,
      side: 'front',
      language: 'urd'
    });
    const merged = mergeBilingualSideResults(eng, urdSameScriptConflict, {
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      side: 'front',
      secondaryHasExpectedMarkers: true
    });
    assert.equal(merged.fields.legalFullName, null);
    assert.ok(merged.conflictingFields?.includes('legalFullName'));
    assert.equal(merged.fieldOutcomes?.legalFullName, 'CROSS_SCRIPT_CONFLICT');
  }

  // 7. Unlabeled high-confidence name (like dummy image raw output) and low-confidence labeled name remain MISSING.
  {
    const unlabeled = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: 'PAKISTAN National Identity Card\npn\nSaif Ullah\nCountry: Pakistan',
      confidencePercent: 92,
      side: 'front',
      language: 'eng'
    });
    assert.equal(unlabeled.fields.legalFullName, null);
    assert.equal(unlabeled.fieldOutcomes?.legalFullName, 'MISSING');

    const lowConfLines: OcrLineConfidence[] = [
      { text: 'PAKISTAN', confidence: 95, words: [mkWord('PAKISTAN', 95, 0)] },
      { text: 'Name: Saif Ullah', confidence: 40, words: [mkWord('Name:', 80, 1), mkWord('Saif', 35, 1), mkWord('Ullah', 40, 1)] }
    ];
    const lowConf = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: lowConfLines.map((l) => l.text).join('\n'),
      confidencePercent: 55,
      side: 'front',
      language: 'eng',
      ocrLines: lowConfLines
    });
    assert.equal(lowConf.fields.legalFullName, null);
    assert.equal(lowConf.fieldOutcomes?.legalFullName, 'LOW_CONFIDENCE');
  }

  console.log('PASS: tests/ocrNamePhase7M.test.ts');
}

runTests();
