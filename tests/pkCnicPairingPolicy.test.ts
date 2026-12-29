import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { OcrSideExtractionResult } from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-pk-cnic-pairing-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_HMAC_SECRET = 'test-pk-cnic-pairing-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);

function makeSide(
  side: 'front' | 'data_page' | 'back',
  overrides: {
    status?: OcrSideExtractionResult['status'];
    fields?: Partial<NonNullable<OcrSideExtractionResult['result']>['fields']>;
    provenance?: NonNullable<OcrSideExtractionResult['result']>['provenance'];
    isUnreadable?: boolean;
    mrzStatus?: NonNullable<OcrSideExtractionResult['result']>['mrzStatus'];
    detectedMrzFormat?: NonNullable<OcrSideExtractionResult['result']>['detectedMrzFormat'];
    conflictingFields?: NonNullable<OcrSideExtractionResult['result']>['conflictingFields'];
    permanentDocument?: boolean;
  } = {}
): OcrSideExtractionResult {
  const status = overrides.status ?? 'EXTRACTED';
  if (status !== 'EXTRACTED') {
    return { side, status, result: null };
  }
  const fields = {
    legalFullName: null,
    dateOfBirth: null,
    documentNumber: null,
    expiryDate: null,
    documentCountry: null,
    confidence: 0.9,
    ...overrides.fields
  };
  return {
    side,
    status: 'EXTRACTED',
    result: {
      fields,
      provenance: overrides.provenance ?? {},
      isUnreadable: overrides.isUnreadable ?? false,
      ...(overrides.mrzStatus ? { mrzStatus: overrides.mrzStatus } : {}),
      ...(overrides.detectedMrzFormat ? { detectedMrzFormat: overrides.detectedMrzFormat } : {}),
      ...(overrides.conflictingFields ? { conflictingFields: overrides.conflictingFields } : {}),
      ...(overrides.permanentDocument ? { permanentDocument: overrides.permanentDocument } : {})
    }
  };
}

function prov(
  value: string,
  side: 'front' | 'data_page' | 'back',
  confidence: number | null,
  source: 'country_pattern' | 'labeled_text' | 'mrz_td1' | 'mrz_td3' = 'country_pattern',
  checkDigitValidated?: boolean
) {
  return {
    value,
    side,
    source,
    confidence,
    ...(checkDigitValidated !== undefined ? { checkDigitValidated } : {})
  };
}

async function makeValidSelfie(): Promise<Buffer> {
  const width = 400;
  const height = 400;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const stripe = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) * 110;
      raw[idx] = Math.round((x * 200) / width) + 20;
      raw[idx + 1] = Math.round((y * 200) / height) + 20;
      raw[idx + 2] = 40 + stripe;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function makeSyntheticDocImage(text: string): Promise<Buffer> {
  const lines = text.split('\n');
  const height = Math.max(420, 140 + lines.length * 64);
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="1360" height="${height - 40}" fill="none" stroke="#111111" stroke-width="4"/>
  ${lines
    .map(
      (line, idx) =>
        `<text x="60" y="${96 + idx * 62}" font-family="DejaVu Sans Mono, monospace" font-size="32" font-weight="700" fill="#111111">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`
    )
    .join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function runTests() {
  try {
    const pkMod = await import('../src/server/ocr/profiles/pkNationalId.ts');
    const cmpMod = await import('../src/server/ocr/documentSideComparator.ts');
    const ocrMod = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const CNIC_A = '35202-1234567-1';
    const CNIC_A_COMPACT = '3520212345671';
    const CNIC_A_UNICODE = '٣٥٢٠٢-١٢٣٤٥٦٧-١';
    const CNIC_A_CONFUSABLE = '352O2-1234567-l';
    const CNIC_B = '42101-7654321-2';
    const CNIC_SAME_LAST4 = '61101-9994567-1';

    // -------------------------------------------------------------------------
    // 1. normalizePakistanCnicNumber() unit tests
    // -------------------------------------------------------------------------
    {
      assert.equal(pkMod.normalizePakistanCnicNumber(CNIC_A), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber(CNIC_A_COMPACT), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber(CNIC_A_UNICODE), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber(CNIC_A_CONFUSABLE), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber('35202 - 1234567 - 1'), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber('  35202-1234567-1  '), CNIC_A);
      assert.equal(pkMod.normalizePakistanCnicNumber('35202-123456S-B'), '35202-1234565-8');

      // Invalid lengths, formats, alphanumeric, >2 OCR confusables, empty/null
      assert.equal(pkMod.normalizePakistanCnicNumber('35202-123456-1'), null); // 12 digits
      assert.equal(pkMod.normalizePakistanCnicNumber('35202-12345678-1'), null); // 14 digits
      assert.equal(pkMod.normalizePakistanCnicNumber('352021234567'), null); // 12 compact
      assert.equal(pkMod.normalizePakistanCnicNumber('35202123456719'), null); // 14 compact
      assert.equal(pkMod.normalizePakistanCnicNumber('AB1234567'), null);
      assert.equal(pkMod.normalizePakistanCnicNumber('35202-AB34567-1'), null);
      assert.equal(pkMod.normalizePakistanCnicNumber('OOSBI-1234567-1'), null); // >2 confusables
      assert.equal(pkMod.normalizePakistanCnicNumber('35202_1234567_1'), null); // invalid separator
      assert.equal(pkMod.normalizePakistanCnicNumber('35202/1234567/1'), null);
      assert.equal(pkMod.normalizePakistanCnicNumber('35202-1234-567-1'), null);
      assert.equal(pkMod.normalizePakistanCnicNumber(''), null);
      assert.equal(pkMod.normalizePakistanCnicNumber(null), null);
      assert.equal(pkMod.normalizePakistanCnicNumber(undefined), null);
    }

    // -------------------------------------------------------------------------
    // 2. Policy resolution: PK + NATIONAL_ID vs other countries/doc types
    // -------------------------------------------------------------------------
    {
      for (const alias of ['PK', 'pk', 'PAK', 'Pakistan', 'Islamic Republic of Pakistan']) {
        const policy = cmpMod.resolveDocumentSidePairingPolicy({
          documentType: 'NATIONAL_ID',
          documentCountry: alias
        });
        assert.equal(policy.id, 'pk-national-id-cnic');
        assert.deepEqual(policy.strongIdentifiers, ['documentNumber']);
        assert.equal(policy.backRequired, true);
        assert.equal(policy.allowsWeakPairing, false);
      }

      for (const other of ['IN', 'DE', 'US', 'Narnia']) {
        const policy = cmpMod.resolveDocumentSidePairingPolicy({
          documentType: 'NATIONAL_ID',
          documentCountry: other
        });
        assert.equal(policy.id, 'default-national-id');
      }

      assert.equal(
        cmpMod.resolveDocumentSidePairingPolicy({
          documentType: 'PASSPORT',
          documentCountry: 'PK'
        }).id,
        'default-passport'
      );
      assert.equal(
        cmpMod.resolveDocumentSidePairingPolicy({
          documentType: 'DRIVERS_LICENSE',
          documentCountry: 'PK'
        }).id,
        'default-drivers-license'
      );
    }

    // -------------------------------------------------------------------------
    // 3. Matching normalized 13-digit CNIC numbers -> STRONG_MATCH
    // -------------------------------------------------------------------------
    {
      const variants: Array<[string, string, 'EXACT' | 'NORMALIZED']> = [
        [CNIC_A, CNIC_A, 'EXACT'],
        [CNIC_A, CNIC_A_COMPACT, 'NORMALIZED'],
        [CNIC_A, CNIC_A_UNICODE, 'NORMALIZED'],
        [CNIC_A_CONFUSABLE, CNIC_A, 'NORMALIZED']
      ];

      for (const [frontVal, backVal, expectedDetail] of variants) {
        const res = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: makeSide('front', {
            fields: { documentNumber: frontVal, documentCountry: 'PK' },
            provenance: { documentNumber: prov(frontVal, 'front', 0.92) }
          }),
          back: makeSide('back', {
            fields: { documentNumber: backVal, documentCountry: 'PK' },
            provenance: { documentNumber: prov(backVal, 'back', 0.89) }
          })
        });

        assert.equal(res.policyId, 'pk-national-id-cnic');
        assert.equal(res.outcome, 'STRONG_MATCH');
        assert.equal(res.reasonCode, 'STRONG_SHARED_IDENTIFIER_MATCH');
        assert.deepEqual(res.matchedStrongFields, ['documentNumber']);
        assert.deepEqual(res.conflictingFields, []);
        assert.equal(
          res.fieldComparisons.find((f) => f.field === 'documentNumber')?.matchDetail,
          expectedDetail
        );
        assert.match(res.reason, /does not verify physical card authenticity/i);
        assert.ok(!res.reason.includes(CNIC_A));
        assert.ok(!res.reason.includes(frontVal));
        assert.ok(!res.reason.includes(backVal));
      }
    }

    // -------------------------------------------------------------------------
    // 4. Different valid CNIC numbers (full mismatch & same last 4 digits) -> MISMATCH
    // -------------------------------------------------------------------------
    {
      for (const backVal of [CNIC_B, CNIC_SAME_LAST4]) {
        const res = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: makeSide('front', {
            fields: { documentNumber: CNIC_A, legalFullName: 'Tariq Mahmood' },
            provenance: {
              documentNumber: prov(CNIC_A, 'front', 0.93),
              legalFullName: prov('Tariq Mahmood', 'front', 0.9, 'labeled_text')
            }
          }),
          back: makeSide('back', {
            fields: { documentNumber: backVal, legalFullName: 'Tariq Mahmood' },
            provenance: {
              documentNumber: prov(backVal, 'back', 0.91),
              legalFullName: prov('Tariq Mahmood', 'back', 0.9, 'labeled_text')
            }
          })
        });

        assert.equal(res.policyId, 'pk-national-id-cnic');
        assert.equal(res.outcome, 'MISMATCH');
        assert.equal(res.reasonCode, 'CONFLICTING_SHARED_FIELDS');
        assert.deepEqual(res.conflictingFields, ['documentNumber']);
        const serialized = JSON.stringify(res);
        assert.ok(!serialized.includes(CNIC_A));
        assert.ok(!serialized.includes(backVal));
      }
    }

    // -------------------------------------------------------------------------
    // 5. Missing values, missing back image, name-only match -> INCONCLUSIVE
    // -------------------------------------------------------------------------
    {
      // Missing front CNIC
      const missFront = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', { fields: { documentNumber: null } }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.92) }
        })
      });
      assert.equal(missFront.outcome, 'INCONCLUSIVE');
      assert.equal(missFront.reasonCode, 'NO_SHARED_IDENTIFIER');

      // Missing back CNIC
      const missBack = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.92) }
        }),
        back: makeSide('back', { fields: { documentNumber: null } })
      });
      assert.equal(missBack.outcome, 'INCONCLUSIVE');
      assert.equal(missBack.reasonCode, 'NO_SHARED_IDENTIFIER');

      // Missing both CNICs
      const missBoth = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', { fields: { documentNumber: null } }),
        back: makeSide('back', { fields: { documentNumber: null } })
      });
      assert.equal(missBoth.outcome, 'INCONCLUSIVE');
      assert.equal(missBoth.reasonCode, 'NO_SHARED_IDENTIFIER');

      // Missing back image completely
      const noBack = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.95) }
        })
      });
      assert.equal(noBack.outcome, 'INCONCLUSIVE');
      assert.equal(noBack.reasonCode, 'BACK_IMAGE_MISSING');

      // Name, DOB, country, expiry all match, but back CNIC missing -> MUST BE INCONCLUSIVE
      const nameOnly = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: {
            documentNumber: CNIC_A,
            legalFullName: 'Ayesha Siddiqui',
            dateOfBirth: '1995-03-05',
            expiryDate: '2032-03-05',
            documentCountry: 'PK'
          },
          provenance: {
            documentNumber: prov(CNIC_A, 'front', 0.95),
            legalFullName: prov('Ayesha Siddiqui', 'front', 0.95, 'labeled_text'),
            dateOfBirth: prov('1995-03-05', 'front', 0.95, 'labeled_text'),
            expiryDate: prov('2032-03-05', 'front', 0.95, 'labeled_text'),
            documentCountry: prov('PK', 'front', 0.95)
          }
        }),
        back: makeSide('back', {
          fields: {
            documentNumber: null,
            legalFullName: 'Ayesha Siddiqui',
            dateOfBirth: '1995-03-05',
            expiryDate: '2032-03-05',
            documentCountry: 'PK'
          },
          provenance: {
            legalFullName: prov('Ayesha Siddiqui', 'back', 0.95, 'labeled_text'),
            dateOfBirth: prov('1995-03-05', 'back', 0.95, 'labeled_text'),
            expiryDate: prov('2032-03-05', 'back', 0.95, 'labeled_text'),
            documentCountry: prov('PK', 'back', 0.95)
          }
        })
      });
      assert.equal(nameOnly.outcome, 'INCONCLUSIVE');
      assert.equal(nameOnly.reasonCode, 'WEAK_EVIDENCE_ONLY');
      assert.deepEqual(nameOnly.matchedStrongFields, []);
    }

    // -------------------------------------------------------------------------
    // 6. Low confidence, missing confidence, OCR ambiguity, invalid CNIC, unreadable side
    // -------------------------------------------------------------------------
    {
      // Low-confidence front CNIC
      const lowFront = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.42) }
        }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.92) }
        })
      });
      assert.equal(lowFront.outcome, 'INCONCLUSIVE');
      assert.ok(lowFront.unreliableFields.includes('documentNumber'));

      // Low-confidence back CNIC (even with matching name)
      const lowBack = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A, legalFullName: 'Bilal Ahmed' },
          provenance: {
            documentNumber: prov(CNIC_A, 'front', 0.92),
            legalFullName: prov('Bilal Ahmed', 'front', 0.95, 'labeled_text')
          }
        }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_B, legalFullName: 'Bilal Ahmed' },
          provenance: {
            documentNumber: prov(CNIC_B, 'back', 0.45),
            legalFullName: prov('Bilal Ahmed', 'back', 0.95, 'labeled_text')
          }
        })
      });
      assert.equal(lowBack.outcome, 'INCONCLUSIVE');
      assert.ok(lowBack.unreliableFields.includes('documentNumber'));

      // Missing (null) confidence with no page fallback
      const nullConf = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A, confidence: null },
          provenance: { documentNumber: prov(CNIC_A, 'front', null) }
        }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A, confidence: 0.95 },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.95) }
        })
      });
      assert.equal(nullConf.outcome, 'INCONCLUSIVE');
      assert.ok(nullConf.unreliableFields.includes('documentNumber'));

      // Ambiguous OCR candidates (conflictingFields includes documentNumber)
      const ambiguousFront = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.95) },
          conflictingFields: ['documentNumber']
        }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.95) }
        })
      });
      assert.equal(ambiguousFront.outcome, 'INCONCLUSIVE');
      assert.ok(ambiguousFront.unreliableFields.includes('documentNumber'));

      const ambiguousBack = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.95) }
        }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.95) },
          conflictingFields: ['documentNumber']
        })
      });
      assert.equal(ambiguousBack.outcome, 'INCONCLUSIVE');
      assert.ok(ambiguousBack.unreliableFields.includes('documentNumber'));

      // Invalid / non-13-digit / alphanumeric / >2 confusables -> INCONCLUSIVE (never STRONG_MATCH or MISMATCH)
      for (const bad of ['35202-123456-1', '35202-12345678-1', 'AB1234567', 'OOSBI-1234567-1']) {
        const resSame = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: makeSide('front', {
            fields: { documentNumber: bad },
            provenance: { documentNumber: prov(bad, 'front', 0.95) }
          }),
          back: makeSide('back', {
            fields: { documentNumber: bad },
            provenance: { documentNumber: prov(bad, 'back', 0.95) }
          })
        });
        assert.equal(resSame.outcome, 'INCONCLUSIVE', `Expected INCONCLUSIVE for invalid CNIC "${bad}"`);
        assert.ok(resSame.unreliableFields.includes('documentNumber'));

        const resVsValid = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: makeSide('front', {
            fields: { documentNumber: CNIC_A },
            provenance: { documentNumber: prov(CNIC_A, 'front', 0.95) }
          }),
          back: makeSide('back', {
            fields: { documentNumber: bad },
            provenance: { documentNumber: prov(bad, 'back', 0.95) }
          })
        });
        assert.equal(resVsValid.outcome, 'INCONCLUSIVE', `Expected INCONCLUSIVE when back has invalid CNIC "${bad}"`);
        assert.ok(resVsValid.unreliableFields.includes('documentNumber'));
      }

      // Unreadable or failed side
      const unreadPrimary = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', { isUnreadable: true }),
        back: makeSide('back', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'back', 0.95) }
        })
      });
      assert.equal(unreadPrimary.outcome, 'INCONCLUSIVE');
      assert.equal(unreadPrimary.reasonCode, 'PRIMARY_SIDE_UNREADABLE');

      const failedBack = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        primary: makeSide('front', {
          fields: { documentNumber: CNIC_A },
          provenance: { documentNumber: prov(CNIC_A, 'front', 0.95) }
        }),
        back: makeSide('back', { status: 'FAILED' })
      });
      assert.equal(failedBack.outcome, 'INCONCLUSIVE');
      assert.equal(failedBack.reasonCode, 'BACK_SIDE_UNREADABLE');
    }

    // -------------------------------------------------------------------------
    // 7. Regression: passports, driving licenses, and non-PK national IDs unchanged
    // -------------------------------------------------------------------------
    {
      // Passport without optional back
      const passportNoBack = cmpMod.compareDocumentSides({
        documentType: 'PASSPORT',
        documentCountry: 'PK',
        primary: makeSide('data_page', {
          fields: { documentNumber: 'AB1234567' },
          provenance: { documentNumber: prov('AB1234567', 'data_page', 0.95, 'mrz_td3', true) },
          mrzStatus: 'VALID',
          detectedMrzFormat: 'TD3'
        })
      });
      assert.equal(passportNoBack.policyId, 'default-passport');
      assert.equal(passportNoBack.outcome, 'INCONCLUSIVE');
      assert.equal(passportNoBack.reasonCode, 'OPTIONAL_BACK_NOT_PROVIDED');

      // Passport with matching alphanumeric doc number across data page & back
      const passportPair = cmpMod.compareDocumentSides({
        documentType: 'PASSPORT',
        documentCountry: 'PK',
        primary: makeSide('data_page', {
          fields: { documentNumber: 'AB1234567' },
          provenance: { documentNumber: prov('AB1234567', 'data_page', 0.95, 'mrz_td3', true) },
          mrzStatus: 'VALID',
          detectedMrzFormat: 'TD3'
        }),
        back: makeSide('back', {
          fields: { documentNumber: 'AB-1234567' },
          provenance: { documentNumber: prov('AB-1234567', 'back', 0.92, 'labeled_text') }
        })
      });
      assert.equal(passportPair.policyId, 'default-passport');
      assert.equal(passportPair.outcome, 'STRONG_MATCH');

      // Driving license alphanumeric matching
      const dlPair = cmpMod.compareDocumentSides({
        documentType: 'DRIVERS_LICENSE',
        documentCountry: 'GB',
        primary: makeSide('front', {
          fields: { documentNumber: 'DL-9988-XY' },
          provenance: { documentNumber: prov('DL-9988-XY', 'front', 0.9, 'labeled_text') }
        }),
        back: makeSide('back', {
          fields: { documentNumber: 'DL9988XY' },
          provenance: { documentNumber: prov('DL9988XY', 'back', 0.9, 'labeled_text') }
        })
      });
      assert.equal(dlPair.policyId, 'default-drivers-license');
      assert.equal(dlPair.outcome, 'STRONG_MATCH');

      // Non-PK National ID still accepts alphanumeric IDs under global policy
      const dePair = cmpMod.compareDocumentSides({
        documentType: 'NATIONAL_ID',
        documentCountry: 'DE',
        primary: makeSide('front', {
          fields: { documentNumber: 'T22000129' },
          provenance: { documentNumber: prov('T22000129', 'front', 0.94, 'mrz_td1', true) },
          mrzStatus: 'VALID',
          detectedMrzFormat: 'TD1'
        }),
        back: makeSide('back', {
          fields: { documentNumber: 'T22000129' },
          provenance: { documentNumber: prov('T22000129', 'back', 0.94, 'mrz_td1', true) },
          mrzStatus: 'VALID',
          detectedMrzFormat: 'TD1'
        })
      });
      assert.equal(dePair.policyId, 'default-national-id');
      assert.equal(dePair.outcome, 'STRONG_MATCH');
    }

    // -------------------------------------------------------------------------
    // 8. End-to-end approval gate via submitWorkerIdentityVerification()
    // -------------------------------------------------------------------------
    {
      const db = await dbMod.getDb();
      const storage = new storageMod.LocalEncryptedIdentityStorage({
        baseDir: path.join(tmpDir, 'private_storage', 'identity'),
        workspaceRoot: tmpDir,
        encryptionKey: TEST_ENC_KEY
      });
      const now = new Date('2026-12-29T08:00:00.000Z');
      const paidAt = '2026-12-20T08:00:00.000Z';
      const deadlineAt = '2027-01-19T08:00:00.000Z';

      const seedWorker = (id: string) => {
        db.run(
          `INSERT INTO users (
            id, email, password_hash, full_name, role, country,
            email_verified, phone_verified, is_legacy_account, onboarding_status,
            registration_fee_status, registration_fee_mode,
            registration_fee_paid_at, onboarding_deadline_at,
            created_at, updated_at
          ) VALUES (?, ?, 'hash', ?, 'USER', 'PK', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING',
                    'PAID', 'LIVE', ?, ?, ?, ?)`,
          [id, `${id}@example.test`, id, paidAt, deadlineAt, paidAt, paidAt]
        );
      };

      const frontImg = await makeSyntheticDocImage('PK CNIC FRONT SAMPLE');
      const backImg = await makeSyntheticDocImage('PK CNIC BACK SAMPLE');
      const selfieImg = await makeValidSelfie();

      const submitWithSides = async (
        userId: string,
        docNum: string,
        backDocNum: string | null,
        backName: string | null = 'Tariq Mahmood'
      ) => {
        seedWorker(userId);
        return idvMod.submitWorkerIdentityVerification({
          db,
          userId,
          metadataInput: {
            documentType: 'NATIONAL_ID',
            legalFullName: 'Tariq Mahmood',
            dateOfBirth: '1991-08-14',
            documentCountry: 'PK',
            documentNumber: docNum
          },
          uploadedFiles: [
            { fieldName: 'DOCUMENT_FRONT', originalFileName: 'front.png', declaredMimeType: 'image/png', buffer: frontImg },
            { fieldName: 'DOCUMENT_BACK', originalFileName: 'back.png', declaredMimeType: 'image/png', buffer: backImg },
            { fieldName: 'SELFIE', originalFileName: 'selfie.png', declaredMimeType: 'image/png', buffer: selfieImg }
          ],
          deps: {
            storage,
            hmacSecret: TEST_HMAC_SECRET,
            now: () => now,
            ocrExtractor: {
              engineName: 'stub-pk-pairing-gate',
              async extract() {
                return {
                  status: 'EXTRACTED',
                  engine: 'stub-pk-pairing-gate',
                  fields: {
                    legalFullName: 'Tariq Mahmood',
                    dateOfBirth: '1991-08-14',
                    documentNumber: docNum,
                    expiryDate: '2031-08-14',
                    documentCountry: 'PK',
                    ocrProfileId: 'pk-national-id-cnic',
                    confidence: 0.93
                  },
                  sides: {
                    primary: makeSide('front', {
                      fields: {
                        legalFullName: 'Tariq Mahmood',
                        dateOfBirth: '1991-08-14',
                        documentNumber: docNum,
                        expiryDate: '2031-08-14',
                        documentCountry: 'PK',
                        confidence: 0.93
                      },
                      provenance: {
                        legalFullName: prov('Tariq Mahmood', 'front', 0.93, 'labeled_text'),
                        dateOfBirth: prov('1991-08-14', 'front', 0.93, 'labeled_text'),
                        documentNumber: prov(docNum, 'front', 0.93),
                        expiryDate: prov('2031-08-14', 'front', 0.93, 'labeled_text'),
                        documentCountry: prov('PK', 'front', 0.93)
                      }
                    }),
                    back: makeSide('back', {
                      fields: {
                        legalFullName: backName,
                        dateOfBirth: null,
                        documentNumber: backDocNum,
                        expiryDate: null,
                        documentCountry: 'PK',
                        confidence: 0.91
                      },
                      provenance: {
                        ...(backName ? { legalFullName: prov(backName, 'back', 0.91, 'labeled_text') } : {}),
                        ...(backDocNum ? { documentNumber: prov(backDocNum, 'back', 0.91) } : {}),
                        documentCountry: prov('PK', 'back', 0.91)
                      }
                    })
                  }
                };
              }
            }
          }
        });
      };

      // Matching CNIC -> PASS -> APPROVED
      const okRes = await submitWithSides('pk-gate-match', CNIC_A, CNIC_A_COMPACT);
      assert.equal(okRes.ok, true);
      if (okRes.ok) {
        assert.equal(okRes.data.verification.status, 'APPROVED');
        const pairCheck = okRes.data.checks.find((c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK');
        assert.equal(pairCheck?.outcome, 'PASS');
        assert.ok(!pairCheck?.reason?.includes(CNIC_A));
      }

      // Different CNIC -> FAIL -> RESUBMISSION_REQUIRED (use distinct front CNIC from pk-gate-match)
      const CNIC_GATE_FRONT_2 = '37405-1122334-6';
      const mismatchRes = await submitWithSides('pk-gate-mismatch', CNIC_GATE_FRONT_2, CNIC_B);
      assert.equal(mismatchRes.ok, true);
      if (mismatchRes.ok) {
        assert.equal(mismatchRes.data.verification.status, 'RESUBMISSION_REQUIRED');
        const pairCheck = mismatchRes.data.checks.find((c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK');
        assert.equal(pairCheck?.outcome, 'FAIL');
        assert.ok(!pairCheck?.reason?.includes(CNIC_GATE_FRONT_2));
        assert.ok(!pairCheck?.reason?.includes(CNIC_B));
      }

      // Missing back CNIC with matching name -> INCONCLUSIVE -> RESUBMISSION_REQUIRED
      const CNIC_GATE_FRONT_3 = '33100-4455667-9';
      const missBackRes = await submitWithSides('pk-gate-name-only', CNIC_GATE_FRONT_3, null, 'Tariq Mahmood');
      assert.equal(missBackRes.ok, true);
      if (missBackRes.ok) {
        assert.equal(missBackRes.data.verification.status, 'RESUBMISSION_REQUIRED');
        const pairCheck = missBackRes.data.checks.find((c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK');
        assert.equal(pairCheck?.outcome, 'INCONCLUSIVE');
      }
    }

    // -------------------------------------------------------------------------
    // 9. Real local Tesseract OCR end-to-end independent front/back CNIC pairing + privacy check
    // -------------------------------------------------------------------------
    {
      const logged: string[] = [];
      const origLog = console.log;
      const origWarn = console.warn;
      const origError = console.error;
      console.log = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.warn = (...a: unknown[]) => logged.push(a.map(String).join(' '));
      console.error = (...a: unknown[]) => logged.push(a.map(String).join(' '));

      try {
        const frontBuf = await makeSyntheticDocImage([
          'ISLAMIC REPUBLIC OF PAKISTAN',
          'Name: Tariq Mahmood',
          `Identity Number: ${CNIC_A}`,
          'Date of Birth: 14.08.1991',
          'Date of Expiry: 14.08.2031'
        ].join('\n'));
        const backSameBuf = await makeSyntheticDocImage([
          'PAKISTAN NATIONAL IDENTITY CARD',
          `Identity Number: ${CNIC_A}`,
          'Permanent Address: Model Town Lahore'
        ].join('\n'));
        const backDiffBuf = await makeSyntheticDocImage([
          'PAKISTAN NATIONAL IDENTITY CARD',
          `Identity Number: ${CNIC_B}`,
          'Permanent Address: Clifton Karachi'
        ].join('\n'));

        const extractor = ocrMod.createLocalTesseractOcrExtractor({
          jobTimeoutMs: 25_000,
          maxConcurrency: 1
        });

        const sameOcr = await extractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: frontBuf,
          backImage: backSameBuf
        });
        assert.ok(sameOcr.sides?.primary && sameOcr.sides?.back);
        const samePair = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: sameOcr.sides.primary,
          back: sameOcr.sides.back
        });
        assert.equal(samePair.policyId, 'pk-national-id-cnic');
        assert.equal(samePair.outcome, 'STRONG_MATCH');

        const diffOcr = await extractor.extract({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          frontOrDataPage: frontBuf,
          backImage: backDiffBuf
        });
        assert.ok(diffOcr.sides?.primary && diffOcr.sides?.back);
        const diffPair = cmpMod.compareDocumentSides({
          documentType: 'NATIONAL_ID',
          documentCountry: 'PK',
          primary: diffOcr.sides.primary,
          back: diffOcr.sides.back
        });
        assert.equal(diffPair.policyId, 'pk-national-id-cnic');
        assert.equal(diffPair.outcome, 'MISMATCH');
        assert.deepEqual(diffPair.conflictingFields, ['documentNumber']);

        const allLogs = logged.join('\n');
        assert.ok(!allLogs.includes(CNIC_A), 'Must never log raw CNIC A');
        assert.ok(!allLogs.includes(CNIC_B), 'Must never log raw CNIC B');
      } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }
    }

    console.log('PASS: tests/pkCnicPairingPolicy.test.ts');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL: tests/pkCnicPairingPolicy.test.ts', err);
  process.exit(1);
});
