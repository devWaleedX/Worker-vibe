import assert from 'node:assert/strict';
import {
  parseIdentityOcrText,
  scoreRawOcrCandidate,
  type OcrLineConfidence
} from '../src/server/localOcr.ts';
import {
  inspectPakistanCnicToken,
  normalizePakistanCnicNumber
} from '../src/server/ocr/profiles/pkNationalId.ts';

function mkWord(text: string, confidence: number, lineIndex: number) {
  return { text, confidence, lineIndex };
}

function runTests() {
  // 1. DOB extraction across interleaved noisy / CNIC lines between label and date.
  {
    const lines: OcrLineConfidence[] = [
      { text: 'PAKISTAN', confidence: 96, words: [mkWord('PAKISTAN', 96, 0)] },
      { text: 'Identity Number', confidence: 47, words: [mkWord('Identity', 36, 1), mkWord('Number', 59, 1)] },
      { text: 'ora 16 brag ls', confidence: 19, words: [mkWord('ora', 5, 2), mkWord('16', 25, 2), mkWord('brag', 22, 2), mkWord('ls', 23, 2)] },
      { text: '"Date of Birth', confidence: 71, words: [mkWord('"Date', 32, 3), mkWord('of', 96, 3), mkWord('Birth', 87, 3)] },
      { text: '38403-93463%-1', confidence: 58, words: [mkWord('38403-93463%-1', 58, 4)] },
      { text: 'ans ou Gee BE', confidence: 37, words: [mkWord('ans', 39, 5), mkWord('ou', 38, 5), mkWord('Gee', 40, 5), mkWord('BE', 31, 5)] },
      { text: '10.11.1987', confidence: 92, words: [mkWord('10.11.1987', 92, 6)] },
      { text: 'Date of issue', confidence: 82, words: [mkWord('Date', 95, 7), mkWord('of', 96, 7), mkWord('issue', 56, 7)] },
      { text: '“Tate of Expiry', confidence: 63, words: [mkWord('“Tate', 31, 8), mkWord('of', 95, 8), mkWord('Expiry', 62, 8)] },
      { text: 'o', confidence: 0, words: [mkWord('o', 0, 9)] },
      { text: '12.06.2013', confidence: 91, words: [mkWord('12.06.2013', 91, 10)] },
      { text: '12.06.2020', confidence: 92, words: [mkWord('12.06.2020', 92, 11)] }
    ];
    const parsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: lines.map((l) => l.text).join('\n'),
      confidencePercent: 51,
      side: 'front',
      language: 'eng',
      ocrLines: lines
    });
    assert.equal(parsed.fields.dateOfBirth, '1987-11-10');
    assert.equal(parsed.provenance.dateOfBirth?.confidence, 0.92);
    assert.equal(parsed.fields.issueDate, '2013-06-12');
    assert.equal(parsed.fields.expiryDate, '2020-06-12');
    assert.equal(parsed.fields.documentNumber, null);
    assert.equal(parsed.fieldOutcomes?.documentNumber, 'PARSE_REJECTED');
  }

  // 2. DOB lookahead must stop immediately at issue/expiry labels and never steal those dates.
  {
    const stoppedAtIssue = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Date of Birth',
        'noisy token',
        'Date of Issue',
        '12.06.2013'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(stoppedAtIssue.fields.dateOfBirth, null);
    assert.equal(stoppedAtIssue.fields.issueDate, '2013-06-12');

    const stoppedAtExpiry = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Date of Birth',
        'Date of Expiry',
        '12.06.2020'
      ].join('\n'),
      confidencePercent: 85,
      side: 'front',
      language: 'eng'
    });
    assert.equal(stoppedAtExpiry.fields.dateOfBirth, null);
    assert.equal(stoppedAtExpiry.fields.expiryDate, '2020-06-12');
  }

  // 3. Previously successful DOB extraction (inline and 2-column AUTO row) stays intact.
  {
    const twoCol = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: [
        'PAKISTAN',
        'Identity Number Date of Birth',
        '3840393463961 | 10.11.1987'
      ].join('\n'),
      confidencePercent: 80,
      side: 'front',
      language: 'eng'
    });
    assert.equal(twoCol.fields.dateOfBirth, '1987-11-10');
    assert.equal(twoCol.fields.documentNumber, '38403-9346396-1');
  }

  // 4. Narrow 1-to-1 digit-confusable correction works cleanly without modifying raw text.
  {
    const inspected = inspectPakistanCnicToken('352O2-1234567-l');
    assert.equal(inspected.status, 'VALID');
    assert.equal(inspected.normalized, '35202-1234567-1');
    assert.equal(inspected.rawToken, '352O2-1234567-l');
    assert.equal(normalizePakistanCnicNumber('352O2-1234567-l'), '35202-1234567-1');
  }

  // 5. Ambiguous '%' CNIC tokens (both 12-char and 13-char) are rejected — never guessed.
  {
    const twelveCharPct = inspectPakistanCnicToken('38403-93463%-1');
    assert.equal(twelveCharPct.status, 'AMBIGUOUS_SYMBOL');
    assert.equal(twelveCharPct.normalized, null);
    assert.equal(twelveCharPct.rawToken, '38403-93463%-1');

    const thirteenCharPct = inspectPakistanCnicToken('38403-93463%6-1');
    assert.equal(thirteenCharPct.status, 'AMBIGUOUS_SYMBOL');
    assert.equal(thirteenCharPct.normalized, null);
    assert.equal(thirteenCharPct.rawToken, '38403-93463%6-1');

    assert.equal(normalizePakistanCnicNumber('38403-93463%-1'), null);
    assert.equal(normalizePakistanCnicNumber('38403-93463%6-1'), null);
  }

  // 6. Too many confusables or missing digits never invent a 13-digit CNIC.
  {
    const tooMany = inspectPakistanCnicToken('352OO-I234567-1');
    assert.equal(tooMany.status, 'INVALID');
    assert.equal(tooMany.reason, 'TOO_MANY_CONFUSABLES');
    assert.equal(tooMany.normalized, null);

    const shortToken = inspectPakistanCnicToken('38403-934639-1');
    assert.equal(shortToken.status, 'INVALID');
    assert.equal(shortToken.normalized, null);
  }

  // 7. Candidate selection does not choose noisier longer SPARSE_TEXT over cleaner AUTO with DOB.
  {
    const cleanAutoText = 'PAKISTAN\nDate of Birth: 10.11.1987\nCountry: Pakistan';
    const cleanAutoParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: cleanAutoText,
      confidencePercent: 72,
      side: 'front',
      language: 'eng'
    });
    const noisySparseText = [
      'PAKISTAN',
      'pn acs ee ?',
      'Country: Pakistan',
      'ora 16 brag ls',
      'ans ou Gee BE'
    ].join('\n');
    const noisySparseParsed = parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      rawText: noisySparseText,
      confidencePercent: 48,
      side: 'front',
      language: 'eng'
    });
    const autoScore = scoreRawOcrCandidate({
      parsed: cleanAutoParsed,
      rawText: cleanAutoText,
      confidencePercent: 72
    });
    const sparseScore = scoreRawOcrCandidate({
      parsed: noisySparseParsed,
      rawText: noisySparseText,
      confidencePercent: 48
    });
    assert.ok(
      autoScore > sparseScore,
      `Expected clean AUTO with DOB (${autoScore}) to beat noisier longer SPARSE_TEXT without DOB (${sparseScore})`
    );
  }

  console.log('PASS: tests/ocrPhase7L.test.ts');
}

runTests();
