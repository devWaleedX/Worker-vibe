import assert from 'node:assert/strict';
import sharp from 'sharp';
import type {
  NormalizedIdentityOcrResult,
  OcrFieldSource,
  OcrImageSide,
  OcrMrzFormat,
  OcrSideExtractionResult
} from '../src/server/ocr/types.ts';
import type { DocumentSidePairingPolicy } from '../src/server/ocr/documentSideComparator.ts';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function makeSyntheticTextImage(lines: string[]): Promise<Buffer> {
  const width = 1280;
  const lineHeight = 72;
  const height = Math.max(420, 120 + lines.length * lineHeight);
  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="64" y="${108 + idx * lineHeight}" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" font-weight="bold" fill="#000000">${escapeXml(line)}</text>`
    )
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${textEls}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function buildSide(params: {
  side: OcrImageSide;
  status?: OcrSideExtractionResult['status'];
  confidence?: number | null;
  source?: OcrFieldSource;
  mrzFormat?: OcrMrzFormat | null;
  mrzStatus?: 'VALID' | 'INVALID' | 'NOT_FOUND';
  checkDigitValidated?: boolean;
  isUnreadable?: boolean;
  fields?: Partial<NormalizedIdentityOcrResult['fields']>;
  fieldSources?: Partial<Record<string, OcrFieldSource>>;
  fieldConfidences?: Partial<Record<string, number | null>>;
  fieldCheckDigits?: Partial<Record<string, boolean>>;
}): OcrSideExtractionResult {
  const status = params.status ?? 'EXTRACTED';
  if (status !== 'EXTRACTED') {
    return {
      side: params.side,
      status,
      result: null,
      reason: `Side ${params.side} failed (${status}).`
    };
  }
  const f = params.fields ?? {};
  const conf = params.confidence === undefined ? 0.9 : params.confidence;
  const defaultSource: OcrFieldSource = params.source ?? 'labeled_text';
  const prov: NonNullable<NormalizedIdentityOcrResult['provenance']> = {};

  const attach = <K extends keyof NonNullable<NormalizedIdentityOcrResult['provenance']>>(
    key: K,
    val: string | 'M' | 'F' | 'X' | null | undefined
  ) => {
    if (typeof val !== 'string') return;
    const entry = {
      value: val,
      source: params.fieldSources?.[key] ?? defaultSource,
      confidence:
        params.fieldConfidences && key in params.fieldConfidences
          ? params.fieldConfidences[key] ?? null
          : conf,
      side: params.side,
      ...(params.fieldCheckDigits && key in params.fieldCheckDigits
        ? { checkDigitValidated: params.fieldCheckDigits[key] }
        : params.checkDigitValidated !== undefined
          ? { checkDigitValidated: params.checkDigitValidated }
          : {})
    };
    (prov as Record<string, unknown>)[key] = entry;
  };

  attach('legalFullName', f.legalFullName);
  attach('dateOfBirth', f.dateOfBirth);
  attach('documentNumber', f.documentNumber);
  attach('expiryDate', f.expiryDate);
  attach('documentCountry', f.documentCountry);
  attach('nationality', f.nationality);
  attach('sex', f.sex);

  return {
    side: params.side,
    status: 'EXTRACTED',
    result: {
      fields: {
        legalFullName: f.legalFullName ?? null,
        dateOfBirth: f.dateOfBirth ?? null,
        documentNumber: f.documentNumber ?? null,
        expiryDate: f.expiryDate ?? null,
        documentCountry: f.documentCountry ?? null,
        ...(f.nationality !== undefined ? { nationality: f.nationality } : {}),
        ...(f.sex !== undefined ? { sex: f.sex } : {}),
        confidence: conf
      },
      provenance: prov,
      ...(params.mrzFormat !== undefined ? { detectedMrzFormat: params.mrzFormat } : {}),
      ...(params.mrzStatus !== undefined ? { mrzStatus: params.mrzStatus } : {}),
      isUnreadable: params.isUnreadable ?? false
    }
  };
}

async function runTests() {
  const { compareDocumentSides, resolveDocumentSidePairingPolicy } = await import(
    '../src/server/ocr/documentSideComparator.ts'
  );
  const ocrMod = await import('../src/server/localOcr.ts');

  // 1. Same full document number on both sides with compatible shared fields -> STRONG_MATCH
  const strongRes = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'Pakistan',
    primary: buildSide({
      side: 'front',
      fields: {
        documentNumber: '42101-7654321-2',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK'
      }
    }),
    back: buildSide({
      side: 'back',
      fields: {
        documentNumber: '4210176543212', // normalized separator equivalence
        expiryDate: '2032-03-15',
        documentCountry: 'PAK' // canonical ISO-2 equivalence
      }
    })
  });
  assert.equal(strongRes.outcome, 'STRONG_MATCH');
  assert.equal(strongRes.canonicalCountry, 'PK');
  assert.deepEqual(strongRes.matchedStrongFields, ['documentNumber']);
  assert.deepEqual(strongRes.conflictingFields, []);
  assert.equal(strongRes.comparisonPerformed, true);
  assert.match(strongRes.reason, /does not verify physical card authenticity/i);

  // Full document number compared (same last 4 digits with different prefix MUST MISMATCH!)
  const sameLast4Res = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: { documentNumber: '42101-1114321-2', legalFullName: 'Amina Tariq' }
    }),
    back: buildSide({
      side: 'back',
      fields: { documentNumber: '35202-9994321-2', legalFullName: 'Amina Tariq' }
    })
  });
  assert.equal(sameLast4Res.outcome, 'MISMATCH');
  assert.deepEqual(sameLast4Res.conflictingFields, ['documentNumber']);

  // 2. Different document numbers -> MISMATCH
  const diffDocNum = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({ side: 'front', fields: { documentNumber: '42101-7654321-2' } }),
    back: buildSide({ side: 'back', fields: { documentNumber: '35202-1122334-5' } })
  });
  assert.equal(diffDocNum.outcome, 'MISMATCH');
  assert.equal(diffDocNum.reasonCode, 'CONFLICTING_SHARED_FIELDS');
  assert.deepEqual(diffDocNum.conflictingFields, ['documentNumber']);

  // 3. Different DOB values reliably extracted from both sides -> MISMATCH (even if doc number matches!)
  const diffDob = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: { documentNumber: '42101-7654321-2', dateOfBirth: '1994-03-15' }
    }),
    back: buildSide({
      side: 'back',
      fields: { documentNumber: '42101-7654321-2', dateOfBirth: '1992-07-04' }
    })
  });
  assert.equal(diffDob.outcome, 'MISMATCH');
  assert.deepEqual(diffDob.conflictingFields, ['dateOfBirth']);

  // 4. Different names reliably extracted from both sides -> MISMATCH
  const diffName = compareDocumentSides({
    documentType: 'DRIVERS_LICENSE',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: { documentNumber: 'DL-998877', legalFullName: 'Amina Tariq' }
    }),
    back: buildSide({
      side: 'back',
      fields: { documentNumber: 'DL-998877', legalFullName: 'Omar Farooq' }
    })
  });
  assert.equal(diffName.outcome, 'MISMATCH');
  assert.deepEqual(diffName.conflictingFields, ['legalFullName']);

  // Different expiry, issuing country, nationality, and sex also trigger MISMATCH
  const multiConflict = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: {
        documentNumber: '42101-7654321-2',
        expiryDate: '2032-03-15',
        documentCountry: 'PK',
        nationality: 'PK',
        sex: 'F'
      }
    }),
    back: buildSide({
      side: 'back',
      fields: {
        documentNumber: '42101-7654321-2',
        expiryDate: '2035-01-01',
        documentCountry: 'GB',
        nationality: 'US',
        sex: 'M'
      }
    })
  });
  assert.equal(multiConflict.outcome, 'MISMATCH');
  assert.deepEqual(
    multiConflict.conflictingFields.sort(),
    ['documentCountry', 'expiryDate', 'nationality', 'sex']
  );

  // Issuing country and nationality MUST NEVER be treated as interchangeable!
  const dualNatRes = compareDocumentSides({
    documentType: 'PASSPORT',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'data_page',
      fields: {
        documentNumber: 'AB1234567',
        documentCountry: 'PK',
        nationality: 'GB'
      }
    }),
    back: buildSide({
      side: 'back',
      fields: {
        documentNumber: 'AB1234567',
        documentCountry: 'PK',
        nationality: 'GB'
      }
    })
  });
  assert.equal(dualNatRes.outcome, 'STRONG_MATCH');

  // 5. Matching name alone -> INCONCLUSIVE (NEVER STRONG_MATCH)
  const nameOnly = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: { legalFullName: 'Amina Tariq', documentNumber: '42101-7654321-2' }
    }),
    back: buildSide({
      side: 'back',
      fields: { legalFullName: 'Amina Tariq' }
    })
  });
  assert.equal(nameOnly.outcome, 'INCONCLUSIVE');
  assert.equal(nameOnly.reasonCode, 'WEAK_EVIDENCE_ONLY');
  assert.deepEqual(nameOnly.matchedWeakFields, ['legalFullName']);
  assert.deepEqual(nameOnly.matchedStrongFields, []);

  // 6. No strong shared identifier (e.g., only country + expiry on back) -> INCONCLUSIVE
  const noSharedId = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: {
        documentNumber: '42101-7654321-2',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK'
      }
    }),
    back: buildSide({
      side: 'back',
      fields: {
        expiryDate: '2032-03-15',
        documentCountry: 'PK'
      }
    })
  });
  assert.equal(noSharedId.outcome, 'INCONCLUSIVE');
  assert.equal(noSharedId.reasonCode, 'WEAK_EVIDENCE_ONLY');

  // 7. Missing fields not expected on both sides -> NOT automatically MISMATCH
  assert.equal(noSharedId.conflictingFields.length, 0);
  const missingBackFields = noSharedId.fieldComparisons.find((f) => f.field === 'dateOfBirth');
  assert.equal(missingBackFields?.status, 'MISSING_BACK');
  const missingPrimaryExpiry = noSharedId.fieldComparisons.find((f) => f.field === 'expiryDate');
  assert.equal(missingPrimaryExpiry?.status, 'MISSING_PRIMARY');

  // 8. Unicode digits matching ASCII digits -> STRONG_MATCH
  const unicodeMatch = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: {
        documentNumber: '42101-7654321-2',
        dateOfBirth: '1994-03-15',
        expiryDate: '2032-03-15'
      }
    }),
    back: buildSide({
      side: 'back',
      fields: {
        documentNumber: '۴۲۱۰۱–٧٦٥٤٣٢١–२',
        dateOfBirth: '١٥/٠٣/١٩٩٤',
        expiryDate: '२०३२-०३-१५'
      }
    })
  });
  assert.equal(unicodeMatch.outcome, 'STRONG_MATCH');
  assert.deepEqual(unicodeMatch.matchedStrongFields, ['documentNumber']);
  assert.equal(
    unicodeMatch.fieldComparisons.find((f) => f.field === 'documentNumber')?.matchDetail,
    'NORMALIZED'
  );

  // 9. Different Unicode document numbers -> MISMATCH
  const unicodeMismatch = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({ side: 'front', fields: { documentNumber: '42101-7654321-2' } }),
    back: buildSide({ side: 'back', fields: { documentNumber: '۴۲۱۰۱-۹۹۹۹۹۹۹-۱' } })
  });
  assert.equal(unicodeMismatch.outcome, 'MISMATCH');
  assert.deepEqual(unicodeMismatch.conflictingFields, ['documentNumber']);

  // 10. Valid MRZ check-digit evidence bypasses low page confidence and yields STRONG_MATCH
  const validMrzRes = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      confidence: 0.9,
      fields: { documentNumber: '42101-7654321-2', dateOfBirth: '1994-03-15' }
    }),
    back: buildSide({
      side: 'back',
      confidence: 0.3, // below 0.5 threshold, bypassed ONLY by checkDigitValidated=true + mrzStatus=VALID
      source: 'mrz_td1',
      mrzFormat: 'TD1',
      mrzStatus: 'VALID',
      fieldCheckDigits: { documentNumber: true, dateOfBirth: true },
      fields: { documentNumber: '4210176543212', dateOfBirth: '1994-03-15' }
    })
  });
  assert.equal(validMrzRes.outcome, 'STRONG_MATCH');
  assert.deepEqual(
    validMrzRes.fieldComparisons.find((f) => f.field === 'documentNumber')?.mrzCheckDigitValidated,
    { primary: false, back: true }
  );

  // 11. Invalid MRZ check digits -> NEVER treated as strong matching evidence
  const invalidMrzRes = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'front',
      fields: { documentNumber: '42101-7654321-2' }
    }),
    back: buildSide({
      side: 'back',
      source: 'mrz_td1',
      mrzFormat: 'TD1',
      mrzStatus: 'INVALID',
      fieldCheckDigits: { documentNumber: true },
      fields: { documentNumber: '4210176543212' }
    })
  });
  assert.equal(invalidMrzRes.outcome, 'INCONCLUSIVE');
  assert.equal(invalidMrzRes.invalidMrzDetected, true);
  assert.deepEqual(invalidMrzRes.matchedStrongFields, []);
  assert.deepEqual(invalidMrzRes.unreliableFields, ['documentNumber']);

  // Confirmed cross-document-type mismatch (valid TD1 MRZ on PASSPORT back) -> MISMATCH
  const docTypeConflictRes = compareDocumentSides({
    documentType: 'PASSPORT',
    documentCountry: 'PK',
    primary: buildSide({
      side: 'data_page',
      source: 'mrz_td3',
      mrzFormat: 'TD3',
      mrzStatus: 'VALID',
      fields: { documentNumber: 'AB1234567' }
    }),
    back: buildSide({
      side: 'back',
      source: 'mrz_td1',
      mrzFormat: 'TD1',
      mrzStatus: 'VALID',
      fields: { documentNumber: 'AB1234567' }
    })
  });
  assert.equal(docTypeConflictRes.outcome, 'MISMATCH');
  assert.equal(docTypeConflictRes.reasonCode, 'DOCUMENT_TYPE_CONFLICT');
  assert.equal(docTypeConflictRes.documentTypeConflict, true);

  // 12. Unreadable or failed back image -> INCONCLUSIVE
  const unreadableBack = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({ side: 'front', fields: { documentNumber: '42101-7654321-2' } }),
    back: buildSide({ side: 'back', status: 'UNREADABLE' })
  });
  assert.equal(unreadableBack.outcome, 'INCONCLUSIVE');
  assert.equal(unreadableBack.reasonCode, 'BACK_SIDE_UNREADABLE');

  const failedBack = compareDocumentSides({
    documentType: 'DRIVERS_LICENSE',
    documentCountry: 'PK',
    primary: buildSide({ side: 'front', fields: { documentNumber: 'DL-998877' } }),
    back: buildSide({ side: 'back', status: 'FAILED' })
  });
  assert.equal(failedBack.outcome, 'INCONCLUSIVE');
  assert.equal(failedBack.reasonCode, 'BACK_SIDE_UNREADABLE');

  // 13. Country-specific custom policy overrides wildcard fallback cleanly
  const customPolicies: DocumentSidePairingPolicy[] = [
    {
      id: 'de-national-id-test',
      countries: ['DE'],
      documentTypes: ['NATIONAL_ID'],
      strongIdentifiers: ['documentNumber'],
      backRequired: true,
      allowsWeakPairing: false
    }
  ];
  assert.equal(
    resolveDocumentSidePairingPolicy({
      documentType: 'NATIONAL_ID',
      documentCountry: 'Germany',
      customPolicies
    }).id,
    'de-national-id-test'
  );
  assert.equal(
    resolveDocumentSidePairingPolicy({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      customPolicies
    }).id,
    'pk-national-id-cnic'
  );
  // Unknown/invalid country never matches a country-specific profile
  const unknownCountryPolicy = resolveDocumentSidePairingPolicy({
    documentType: 'NATIONAL_ID',
    documentCountry: 'Narnia',
    customPolicies
  });
  assert.equal(unknownCountryPolicy.id, 'default-national-id');

  // 14. Passport data page without optional back image remains unaffected (INCONCLUSIVE, not performed)
  const passportNoBack = compareDocumentSides({
    documentType: 'PASSPORT',
    documentCountry: 'PK',
    primary: buildSide({ side: 'data_page', fields: { documentNumber: 'AB1234567' } })
  });
  assert.equal(passportNoBack.outcome, 'INCONCLUSIVE');
  assert.equal(passportNoBack.reasonCode, 'OPTIONAL_BACK_NOT_PROVIDED');
  assert.equal(passportNoBack.comparisonPerformed, false);

  // Missing required back image for NATIONAL_ID -> BACK_IMAGE_MISSING
  const idNoBack = compareDocumentSides({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    primary: buildSide({ side: 'front', fields: { documentNumber: '42101-7654321-2' } })
  });
  assert.equal(idNoBack.outcome, 'INCONCLUSIVE');
  assert.equal(idNoBack.reasonCode, 'BACK_IMAGE_MISSING');

  // 15. Privacy: ZERO sensitive document values or raw text appear anywhere in result JSON
  const allSerialized = JSON.stringify([
    strongRes,
    sameLast4Res,
    diffDocNum,
    diffDob,
    diffName,
    multiConflict,
    dualNatRes,
    nameOnly,
    noSharedId,
    unicodeMatch,
    unicodeMismatch,
    validMrzRes,
    invalidMrzRes,
    docTypeConflictRes,
    unreadableBack,
    failedBack,
    passportNoBack,
    idNoBack
  ]);
  for (const sensitive of [
    '42101-7654321-2',
    '4210176543212',
    '35202-1122334-5',
    '42101-1114321-2',
    '35202-9994321-2',
    '۴۲۱۰۱',
    'DL-998877',
    'AB1234567',
    'Amina Tariq',
    'Omar Farooq',
    '1994-03-15',
    '1992-07-04',
    '2032-03-15',
    '2035-01-01'
  ]) {
    assert.equal(allSerialized.includes(sensitive), false, `Comparator result leaked: ${sensitive}`);
  }

  // 16. End-to-end compatibility with Phase 6B independent extraction results
  const extractor = ocrMod.createLocalTesseractOcrExtractor();
  const realFront = await makeSyntheticTextImage([
    'PAKISTAN',
    'Name: Amina Tariq',
    'Identity Number: 42101-7654321-2',
    'Date of Birth: 15.03.1994',
    'Date of Expiry: 15.03.2032'
  ]);
  const realMatchingBack = await makeSyntheticTextImage([
    'PAKISTAN',
    'Identity Number: 42101-7654321-2',
    'Date of Expiry: 15.03.2032'
  ]);
  const realMismatchedBack = await makeSyntheticTextImage([
    'PAKISTAN',
    'Identity Number: 35202-1122334-5',
    'Date of Expiry: 04.07.2033'
  ]);

  const realMatchOcr = await extractor.extract({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    frontOrDataPage: realFront,
    backImage: realMatchingBack
  });
  assert.equal(realMatchOcr.status, 'EXTRACTED');
  if (realMatchOcr.status === 'EXTRACTED' && realMatchOcr.sides?.back) {
    const cmp = compareDocumentSides({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      primary: realMatchOcr.sides.primary,
      back: realMatchOcr.sides.back
    });
    assert.equal(cmp.outcome, 'STRONG_MATCH');
  }

  const realMismatchOcr = await extractor.extract({
    documentType: 'NATIONAL_ID',
    documentCountry: 'PK',
    frontOrDataPage: realFront,
    backImage: realMismatchedBack
  });
  assert.equal(realMismatchOcr.status, 'EXTRACTED');
  if (realMismatchOcr.status === 'EXTRACTED' && realMismatchOcr.sides?.back) {
    const cmp = compareDocumentSides({
      documentType: 'NATIONAL_ID',
      documentCountry: 'PK',
      primary: realMismatchOcr.sides.primary,
      back: realMismatchOcr.sides.back
    });
    assert.equal(cmp.outcome, 'MISMATCH');
    assert.equal(cmp.conflictingFields.includes('documentNumber'), true);
    assert.equal(JSON.stringify(cmp).includes('42101-7654321-2'), false);
    assert.equal(JSON.stringify(cmp).includes('35202-1122334-5'), false);
  }

  console.log('PASS: documentSideComparator tests');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
