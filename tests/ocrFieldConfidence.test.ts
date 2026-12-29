import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-ocr-conf-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

function makeWord(text: string, confidence: number | null | undefined, lineIndex: number) {
  return { text, confidence: confidence as number | null, lineIndex };
}

function mrzCheckDigit(field: string): string {
  const weights = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    const v =
      ch >= '0' && ch <= '9'
        ? ch.charCodeAt(0) - 48
        : ch >= 'A' && ch <= 'Z'
          ? ch.charCodeAt(0) - 55
          : 0;
    sum += v * weights[i % 3];
  }
  return String(sum % 10);
}

function buildTd3MrzLines(params: {
  country: string;
  surname: string;
  given: string;
  passportNumber: string;
  dobYyMmDd: string;
  expiryYyMmDd: string;
}): [string, string] {
  const country = params.country.toUpperCase().padEnd(3, '<').slice(0, 3);
  const namePart = `${params.surname.toUpperCase()}<<${params.given.toUpperCase().replace(/\s+/g, '<')}`;
  const line1 = `P<${country}${namePart}`.padEnd(44, '<').slice(0, 44);
  const docField = params.passportNumber.toUpperCase().padEnd(9, '<').slice(0, 9);
  const optionalData = '<'.repeat(14);
  const docAndCheck = `${docField}${mrzCheckDigit(docField)}`;
  const dobAndCheck = `${params.dobYyMmDd}${mrzCheckDigit(params.dobYyMmDd)}`;
  const expAndCheck = `${params.expiryYyMmDd}${mrzCheckDigit(params.expiryYyMmDd)}`;
  const optAndCheck = `${optionalData}${mrzCheckDigit(optionalData)}`;
  const composite = mrzCheckDigit(`${docAndCheck}${dobAndCheck}${expAndCheck}${optAndCheck}`);
  const line2 = `${docAndCheck}${country}${dobAndCheck}M${expAndCheck}${optAndCheck}${composite}`;
  return [line1, line2];
}

async function runTests() {
  try {
    const ocrMod = await import('../src/server/localOcr.ts');
    const compMod = await import('../src/server/ocr/documentSideComparator.ts');

    // -------------------------------------------------------------------------
    // 1. Low whole-page confidence (32%) with high-confidence document number (93%)
    // -------------------------------------------------------------------------
    {
      const rawText = [
        'NOISY GARBAGE ### @@@ %%% ***',
        'Name: Tariq Mahmood',
        'Identity Number: 35202-1234567-1',
        'Date of Birth: 14.08.1991',
        'Date of Expiry: 14.08.2031'
      ].join('\n');
      const ocrLines = [
        { text: 'NOISY GARBAGE ### @@@ %%% ***', confidence: 12, words: [makeWord('NOISY', 12, 0)] },
        {
          text: 'Name: Tariq Mahmood',
          confidence: 35,
          words: [makeWord('Name:', 35, 1), makeWord('Tariq', 34, 1), makeWord('Mahmood', 31, 1)]
        },
        {
          text: 'Identity Number: 35202-1234567-1',
          confidence: 62,
          words: [
            makeWord('Identity', 40, 2),
            makeWord('Number:', 42, 2),
            makeWord('35202-1234567-1', 93, 2)
          ]
        },
        {
          text: 'Date of Birth: 14.08.1991',
          confidence: 30,
          words: [
            makeWord('Date', 25, 3),
            makeWord('of', 25, 3),
            makeWord('Birth:', 28, 3),
            makeWord('14.08.1991', 33, 3)
          ]
        },
        {
          text: 'Date of Expiry: 14.08.2031',
          confidence: 29,
          words: [
            makeWord('Date', 25, 4),
            makeWord('of', 25, 4),
            makeWord('Expiry:', 28, 4),
            makeWord('14.08.2031', 29, 4)
          ]
        }
      ];

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText,
        confidencePercent: 32,
        side: 'front',
        ocrLines
      });

      assert.equal(res.isUnreadable, false, 'High-confidence doc number must prevent blank unreadable discard');
      assert.equal(res.fields.documentNumber, '35202-1234567-1');
      assert.equal(res.provenance.documentNumber?.confidence, 0.93);
      assert.equal(res.provenance.documentNumber?.side, 'front');
      assert.equal(res.fields.legalFullName, null, 'Low-confidence name must remain null');
      assert.equal(res.fields.dateOfBirth, null, 'Low-confidence DOB must remain null');
      assert.equal(res.fields.expiryDate, null, 'Low-confidence expiry must remain null');
      assert.equal(res.provenance.legalFullName, undefined);
      assert.equal(res.provenance.dateOfBirth, undefined);
      assert.equal(res.provenance.expiryDate, undefined);
    }

    // -------------------------------------------------------------------------
    // 2. Low whole-page confidence (28%) with high-confidence DOB (89%)
    // -------------------------------------------------------------------------
    {
      const rawText = [
        'COUNTRY: PAKISTAN',
        'Identity Number: 35202-1234567-1',
        'Date of Birth: 14.08.1991'
      ].join('\n');
      const ocrLines = [
        {
          text: 'COUNTRY: PAKISTAN',
          confidence: 22,
          words: [makeWord('COUNTRY:', 20, 0), makeWord('PAKISTAN', 22, 0)]
        },
        {
          text: 'Identity Number: 35202-1234567-1',
          confidence: 26,
          words: [
            makeWord('Identity', 24, 1),
            makeWord('Number:', 24, 1),
            makeWord('35202-1234567-1', 28, 1)
          ]
        },
        {
          text: 'Date of Birth: 14.08.1991',
          confidence: 55,
          words: [
            makeWord('Date', 30, 2),
            makeWord('of', 30, 2),
            makeWord('Birth:', 34, 2),
            makeWord('14.08.1991', 89, 2)
          ]
        }
      ];

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText,
        confidencePercent: 28,
        side: 'front',
        ocrLines
      });

      assert.equal(res.isUnreadable, false);
      assert.equal(res.fields.dateOfBirth, '1991-08-14');
      assert.equal(res.provenance.dateOfBirth?.confidence, 0.89);
      assert.equal(res.fields.documentNumber, null);
      assert.equal(res.fields.documentCountry, null);
    }

    // -------------------------------------------------------------------------
    // 3. High whole-page confidence (86%) with individually low-confidence fields
    // -------------------------------------------------------------------------
    {
      const rawText = [
        'COUNTRY: PAKISTAN',
        'Name: Ayesha Khan',
        'Identity Number: 61101-7654321-2',
        'Date of Birth: 05.03.1995',
        'Date of Expiry: 05.03.2035'
      ].join('\n');
      const ocrLines = [
        {
          text: 'COUNTRY: PAKISTAN',
          confidence: 92,
          words: [makeWord('COUNTRY:', 92, 0), makeWord('PAKISTAN', 92, 0)]
        },
        {
          text: 'Name: Ayesha Khan',
          confidence: 91,
          words: [makeWord('Name:', 93, 1), makeWord('Ayesha', 91, 1), makeWord('Khan', 88, 1)]
        },
        {
          text: 'Identity Number: 61101-7654321-2',
          confidence: 94,
          words: [makeWord('Identity', 94, 2), makeWord('Number:', 94, 2), makeWord('61101-7654321-2', 94, 2)]
        },
        {
          text: 'Date of Birth: 05.03.1995',
          confidence: 45,
          words: [makeWord('Date', 85, 3), makeWord('of', 85, 3), makeWord('Birth:', 85, 3), makeWord('05.03.1995', 38, 3)]
        },
        {
          text: 'Date of Expiry: 05.03.2035',
          confidence: 50,
          words: [makeWord('Date', 85, 4), makeWord('of', 85, 4), makeWord('Expiry:', 85, 4), makeWord('05.03.2035', 42, 4)]
        }
      ];

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText,
        confidencePercent: 86,
        side: 'front',
        ocrLines
      });

      assert.equal(res.fields.documentNumber, '61101-7654321-2');
      assert.equal(res.provenance.documentNumber?.confidence, 0.94);
      assert.equal(res.fields.legalFullName, 'Ayesha Khan');
      assert.equal(res.provenance.legalFullName?.confidence, 0.88, 'Name confidence must be min across value tokens');
      assert.equal(res.fields.documentCountry, 'PK');
      assert.equal(res.provenance.documentCountry?.confidence, 0.92);
      assert.equal(res.fields.dateOfBirth, null, 'Low-confidence DOB must NOT inherit high page confidence');
      assert.equal(res.fields.expiryDate, null, 'Low-confidence expiry must NOT inherit high page confidence');
      assert.equal(res.provenance.dateOfBirth, undefined);
      assert.equal(res.provenance.expiryDate, undefined);
    }

    // -------------------------------------------------------------------------
    // 4. Name confidence: one garbled surname token must NOT pass on high average
    //    and Father's Name must never be picked as holder Name
    // -------------------------------------------------------------------------
    {
      const rawText = [
        'Name: Usman Qureshi',
        'Father Name: Kamran Qureshi',
        'Identity Number: 35202-1111222-3'
      ].join('\n');
      const ocrLines = [
        {
          text: 'Name: Usman Qureshi',
          confidence: 70,
          words: [makeWord('Name:', 95, 0), makeWord('Usman', 95, 0), makeWord('Qureshi', 41, 0)]
        },
        {
          text: 'Father Name: Kamran Qureshi',
          confidence: 96,
          words: [makeWord('Father', 96, 1), makeWord('Name:', 96, 1), makeWord('Kamran', 96, 1), makeWord('Qureshi', 96, 1)]
        },
        {
          text: 'Identity Number: 35202-1111222-3',
          confidence: 90,
          words: [makeWord('Identity', 90, 2), makeWord('Number:', 90, 2), makeWord('35202-1111222-3', 90, 2)]
        }
      ];

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText,
        confidencePercent: 85,
        ocrLines
      });
      assert.equal(res.fields.legalFullName, null, 'Garbled surname (41%) must fail name confidence even with 95% first name');
      assert.equal(res.fields.documentNumber, '35202-1111222-3');
    }

    // -------------------------------------------------------------------------
    // 5. Conflicting candidate values must NEVER silently pick the first match
    // -------------------------------------------------------------------------
    {
      const conflictText = [
        'COUNTRY: PAKISTAN',
        'COUNTRY: INDIA',
        'Name: Tariq Mahmood',
        'Name: Salman Raza',
        'Identity Number: 35202-1234567-1',
        'ID Number: 35202-9999999-5',
        'Date of Birth: 14.08.1991',
        'DOB: 22.11.1989',
        'Date of Expiry: 14.08.2031',
        'Expiry Date: 01.01.2030'
      ].join('\n');

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: conflictText,
        confidencePercent: 92
      });

      assert.equal(res.fields.documentNumber, null);
      assert.equal(res.fields.legalFullName, null);
      assert.equal(res.fields.dateOfBirth, null);
      assert.equal(res.fields.expiryDate, null);
      assert.equal(res.fields.documentCountry, null);
      assert.ok(res.conflictingFields?.includes('documentNumber'));
      assert.ok(res.conflictingFields?.includes('legalFullName'));
      assert.ok(res.conflictingFields?.includes('dateOfBirth'));
      assert.ok(res.conflictingFields?.includes('expiryDate'));
      assert.ok(res.conflictingFields?.includes('documentCountry'));
      assert.deepEqual(res.normalizedResult.conflictingFields?.sort(), [
        'dateOfBirth',
        'documentCountry',
        'documentNumber',
        'expiryDate',
        'legalFullName'
      ]);
      // Even with zero accepted fields, conflicts remain readable (not masked as noise)
      assert.equal(res.isUnreadable, false);

      // Equivalent repeated doc numbers (dashed vs plain) are NOT a conflict
      const equivText = [
        'Identity Number: 35202-1234567-1',
        'ID Number: 3520212345671'
      ].join('\n');
      const equivLines = [
        {
          text: 'Identity Number: 35202-1234567-1',
          confidence: 78,
          words: [makeWord('Identity', 75, 0), makeWord('Number:', 75, 0), makeWord('35202-1234567-1', 78, 0)]
        },
        {
          text: 'ID Number: 3520212345671',
          confidence: 95,
          words: [makeWord('ID', 95, 1), makeWord('Number:', 95, 1), makeWord('3520212345671', 95, 1)]
        }
      ];
      const equivRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: equivText,
        confidencePercent: 86,
        ocrLines: equivLines
      });
      assert.equal(equivRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(equivRes.provenance.documentNumber?.confidence, 0.95);
      assert.equal(equivRes.conflictingFields, undefined);
    }

    // -------------------------------------------------------------------------
    // 6. Missing word-level & line-level confidence: NEVER invent values
    // -------------------------------------------------------------------------
    {
      const blocks = [
        {
          paragraphs: [
            {
              lines: [
                {
                  text: 'Identity Number: 35202-1234567-1',
                  confidence: undefined,
                  words: [
                    { text: 'Identity', confidence: 90 },
                    { text: 'Number:', confidence: Number.NaN },
                    { text: '35202-1234567-1', confidence: null }
                  ]
                },
                {
                  text: 'Date of Birth: 14.08.1991',
                  confidence: 84,
                  words: [
                    { text: 'Date', confidence: 84 },
                    { text: 'of', confidence: 84 },
                    { text: 'Birth:', confidence: 84 },
                    { text: '14.08.1991', confidence: undefined }
                  ]
                }
              ]
            }
          ]
        }
      ];
      const parsedLines = ocrMod.extractOcrLinesFromTesseractBlocks(blocks);
      assert.equal(parsedLines.length, 2);
      assert.equal(parsedLines[0].confidence, null);
      assert.equal(parsedLines[0].words[2].confidence, null);
      assert.equal(parsedLines[1].confidence, 84);
      assert.equal(parsedLines[1].words[3].confidence, null);

      // Invalid/missing block inputs safely return empty array
      assert.deepEqual(ocrMod.extractOcrLinesFromTesseractBlocks(null), []);
      assert.deepEqual(ocrMod.extractOcrLinesFromTesseractBlocks(undefined), []);
      assert.deepEqual(ocrMod.extractOcrLinesFromTesseractBlocks({}), []);

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Identity Number: 35202-1234567-1\nDate of Birth: 14.08.1991',
        confidencePercent: 90,
        ocrLines: parsedLines
      });
      // Word AND line confidence missing for docNumber -> must NOT invent 0.90!
      assert.equal(res.fields.documentNumber, null);
      assert.equal(res.provenance.documentNumber, undefined);
      // Word missing, explicit line confidence present (84%) -> uses 0.84
      assert.equal(res.fields.dateOfBirth, '1991-08-14');
      assert.equal(res.provenance.dateOfBirth?.confidence, 0.84);

      // Valid check-digit-verified MRZ with missing line confidence retains null (never invents)
      const [mrz1, mrz2] = buildTd3MrzLines({
        country: 'PAK',
        surname: 'KHAN',
        given: 'BILAL',
        passportNumber: 'AB1234567',
        dobYyMmDd: '920415',
        expiryYyMmDd: '320415'
      });
      const mrzRes = ocrMod.parseIdentityOcrText({
        documentType: 'PASSPORT',
        rawText: `${mrz1}\n${mrz2}`,
        confidencePercent: 30,
        ocrLines: [
          { text: mrz1, confidence: null, words: [makeWord(mrz1, null, 0)] },
          { text: mrz2, confidence: null, words: [makeWord(mrz2, null, 1)] }
        ]
      });
      assert.equal(mrzRes.mrzStatus, 'VALID');
      assert.equal(mrzRes.fields.documentNumber, 'AB1234567');
      assert.equal(mrzRes.provenance.documentNumber?.checkDigitValidated, true);
      assert.equal(mrzRes.provenance.documentNumber?.confidence, null, 'Must never invent MRZ confidence');
    }

    // -------------------------------------------------------------------------
    // 7. Narrow numeric OCR corrections (strictly inside numeric-expected fields)
    // -------------------------------------------------------------------------
    {
      // Numeric dates with narrow confusables
      assert.equal(ocrMod.parseOcrDateToIso('14.O8.199l', 'dob'), '1991-08-14');
      assert.equal(ocrMod.parseOcrDateToIso('14/08/2O3l', 'expiry'), '2031-08-14');
      assert.equal(ocrMod.parseOcrDateToIso('15 OCT 1994', 'dob'), '1994-10-15');
      // Reject excessive substitutions and invalid dates
      assert.equal(ocrMod.parseOcrDateToIso('OO.OO.OOOO', 'dob'), null);
      assert.equal(ocrMod.parseOcrDateToIso('SO.OB.IQSI', 'dob'), null);

      // Dashed numeric NATIONAL_ID with 2 OCR confusables (O -> 0, l -> 1): no false conflict!
      const cnicOcrRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Identity Number: 352O2-1234567-l',
        confidencePercent: 80,
        ocrLines: [
          {
            text: 'Identity Number: 352O2-1234567-l',
            confidence: 80,
            words: [
              makeWord('Identity', 70, 0),
              makeWord('Number:', 70, 0),
              makeWord('352O2-1234567-l', 82, 0)
            ]
          }
        ]
      });
      assert.equal(cnicOcrRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(cnicOcrRes.provenance.documentNumber?.confidence, 0.82);
      assert.equal(cnicOcrRes.conflictingFields, undefined);

      // Excessive letters in dashed ID must NOT be coerced
      const badDashed = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Identity Number: ABCDE-1234567-1',
        confidencePercent: 90
      });
      assert.ok(badDashed.fields.documentNumber !== '18003-1234567-1');

      // Alphanumeric PASSPORT & DRIVERS_LICENSE numbers must NOT be mutated
      const passportAlpha = ocrMod.parseIdentityOcrText({
        documentType: 'PASSPORT',
        rawText: 'Passport Number: ABOS12345',
        confidencePercent: 90
      });
      assert.equal(passportAlpha.fields.documentNumber, 'ABOS12345');

      const dlAlpha = ocrMod.parseIdentityOcrText({
        documentType: 'DRIVERS_LICENSE',
        rawText: 'License Number: DL-SO-98765',
        confidencePercent: 90
      });
      assert.equal(dlAlpha.fields.documentNumber, 'DL-SO-98765');
    }

    // -------------------------------------------------------------------------
    // 8. Split multi-word document number confidence (uses min across parts)
    // -------------------------------------------------------------------------
    {
      const rawText = 'Identity Number: 35202-1234567-1';
      const splitLines = [
        {
          text: 'Identity Number: 35202-1234567-1',
          confidence: 80,
          words: [
            makeWord('Identity', 90, 0),
            makeWord('Number:', 90, 0),
            makeWord('35202', 95, 0),
            makeWord('-', 95, 0),
            makeWord('1234567', 40, 0),
            makeWord('-', 95, 0),
            makeWord('1', 96, 0)
          ]
        }
      ];
      const splitRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText,
        confidencePercent: 85,
        ocrLines: splitLines
      });
      assert.equal(splitRes.fields.documentNumber, null, 'Low-confidence middle segment (40%) must reject split doc number');
    }

    // -------------------------------------------------------------------------
    // 9. Independent front/back provenance + Phase 6C comparator integration
    // -------------------------------------------------------------------------
    {
      const front = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Name: Tariq Mahmood\nIdentity Number: 35202-1234567-1\nDate of Birth: 14.08.1991',
        confidencePercent: 40,
        side: 'front',
        ocrLines: [
          { text: 'Name: Tariq Mahmood', confidence: 90, words: [makeWord('Name:', 90, 0), makeWord('Tariq', 91, 0), makeWord('Mahmood', 89, 0)] },
          { text: 'Identity Number: 35202-1234567-1', confidence: 92, words: [makeWord('Identity', 50, 1), makeWord('Number:', 50, 1), makeWord('35202-1234567-1', 94, 1)] },
          { text: 'Date of Birth: 14.08.1991', confidence: 35, words: [makeWord('Date', 35, 2), makeWord('of', 35, 2), makeWord('Birth:', 35, 2), makeWord('14.08.1991', 35, 2)] }
        ]
      });
      const back = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Identity Number: 35202-1234567-1\nDate of Expiry: 14.08.2031',
        confidencePercent: 88,
        side: 'back',
        ocrLines: [
          { text: 'Identity Number: 35202-1234567-1', confidence: 91, words: [makeWord('Identity', 88, 0), makeWord('Number:', 88, 0), makeWord('35202-1234567-1', 91, 0)] },
          { text: 'Date of Expiry: 14.08.2031', confidence: 90, words: [makeWord('Date', 90, 1), makeWord('of', 90, 1), makeWord('Expiry:', 90, 1), makeWord('14.08.2031', 90, 1)] }
        ]
      });

      assert.equal(front.provenance.documentNumber?.side, 'front');
      assert.equal(front.provenance.documentNumber?.confidence, 0.94);
      assert.equal(back.provenance.documentNumber?.side, 'back');
      assert.equal(back.provenance.documentNumber?.confidence, 0.91);
      assert.equal(front.fields.dateOfBirth, null);

      const cmp = compMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        primary: { side: 'front', status: 'EXTRACTED', result: front.normalizedResult },
        back: { side: 'back', status: 'EXTRACTED', result: back.normalizedResult }
      });
      assert.equal(cmp.outcome, 'STRONG_MATCH');

      // Now verify a low-confidence back doc number produces INCONCLUSIVE (never fake STRONG_MATCH)
      const weakBack = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        rawText: 'Identity Number: 35202-1234567-1\nDate of Expiry: 14.08.2031',
        confidencePercent: 88,
        side: 'back',
        ocrLines: [
          { text: 'Identity Number: 35202-1234567-1', confidence: 40, words: [makeWord('Identity', 90, 0), makeWord('Number:', 90, 0), makeWord('35202-1234567-1', 42, 0)] },
          { text: 'Date of Expiry: 14.08.2031', confidence: 90, words: [makeWord('Date', 90, 1), makeWord('of', 90, 1), makeWord('Expiry:', 90, 1), makeWord('14.08.2031', 90, 1)] }
        ]
      });
      assert.equal(weakBack.fields.documentNumber, null);
      const weakCmp = compMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        primary: { side: 'front', status: 'EXTRACTED', result: front.normalizedResult },
        back: { side: 'back', status: 'EXTRACTED', result: weakBack.normalizedResult }
      });
      assert.equal(weakCmp.outcome, 'INCONCLUSIVE');
    }

    // -------------------------------------------------------------------------
    // 10. Real Tesseract.js v7 end-to-end word/line confidence integration
    // -------------------------------------------------------------------------
    {
      const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="1560" height="860" fill="none" stroke="#111111" stroke-width="4"/>
  <text x="80" y="160" font-family="DejaVu Sans Mono, monospace" font-size="38" font-weight="700" fill="#111111">COUNTRY: PAKISTAN</text>
  <text x="80" y="280" font-family="DejaVu Sans Mono, monospace" font-size="38" font-weight="700" fill="#111111">Name: Tariq Mahmood</text>
  <text x="80" y="400" font-family="DejaVu Sans Mono, monospace" font-size="38" font-weight="700" fill="#111111">Identity Number: 35202-1234567-1</text>
  <text x="80" y="520" font-family="DejaVu Sans Mono, monospace" font-size="38" font-weight="700" fill="#111111">Date of Birth: 14.08.1991</text>
  <text x="80" y="640" font-family="DejaVu Sans Mono, monospace" font-size="38" font-weight="700" fill="#111111">Date of Expiry: 14.08.2031</text>
  <text x="80" y="760" font-family="DejaVu Sans Mono, monospace" font-size="18" fill="#aaaaaa">~~~ ### @@@ %%% *** ??? ===</text>
</svg>`;
      const cardBuf = await sharp(Buffer.from(svg)).png().toBuffer();

      const originalFetch = globalThis.fetch;
      const fetchCalls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        fetchCalls.push(String(input));
        throw new Error(`Unexpected external fetch call: ${String(input)}`);
      }) as typeof fetch;

      const logged: string[] = [];
      const origLog = console.log;
      const origWarn = console.warn;
      const origError = console.error;
      console.log = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.warn = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.error = (...a: unknown[]) => logged.push(a.map(String).join(' '));

      try {
        const extractor = ocrMod.createLocalTesseractOcrExtractor({
          jobTimeoutMs: 25_000,
          maxConcurrency: 1
        });
        const res = await extractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: cardBuf
        });
        assert.equal(res.status, 'EXTRACTED');
        assert.equal(res.fields.documentNumber, '35202-1234567-1');
        assert.equal(res.fields.dateOfBirth, '1991-08-14');
        assert.equal(res.fields.expiryDate, '2031-08-14');
        assert.equal(res.fields.documentCountry, 'PK');
        // Real per-field confidence from Tesseract blocks/words must be populated
        const docConf = res.provenance?.documentNumber?.confidence;
        const dobConf = res.provenance?.dateOfBirth?.confidence;
        assert.ok(typeof docConf === 'number' && docConf >= 0.65 && docConf <= 1, `Expected real docNum word conf, got ${String(docConf)}`);
        assert.ok(typeof dobConf === 'number' && dobConf >= 0.6 && dobConf <= 1, `Expected real DOB word conf, got ${String(dobConf)}`);
        assert.equal(res.provenance?.documentNumber?.side, 'front');
        assert.equal(fetchCalls.length, 0, 'Must make zero external fetch calls');
        const allLogs = logged.join('\n');
        assert.ok(!allLogs.includes('35202-1234567-1'), 'Must never log document number');
        assert.ok(!allLogs.includes('Tariq Mahmood'), 'Must never log extracted name');
      } finally {
        globalThis.fetch = originalFetch;
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }
    }

    console.log('PASS: tests/ocrFieldConfidence.test.ts');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL: tests/ocrFieldConfidence.test.ts', err);
  process.exit(1);
});
