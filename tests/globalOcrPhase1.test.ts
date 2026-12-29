import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { GlobalOcrExtractRequest } from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-global-ocr-p1-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-global-ocr-p1-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-global-ocr-p1-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

async function makeValidImage(format: 'jpeg' | 'png' | 'webp', seed = 0): Promise<Buffer> {
  const width = 420;
  const height = 300;
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const checker = ((Math.floor((x + seed) / 20) + Math.floor(y / 20)) % 2) * 120;
      raw[idx] = (x * 255) / width;
      raw[idx + 1] = (y * 255) / height;
      raw[idx + 2] = 40 + checker;
    }
  }
  const base = sharp(raw, { raw: { width, height, channels } });
  if (format === 'jpeg') return base.jpeg({ quality: 88 }).toBuffer();
  if (format === 'png') return base.png().toBuffer();
  return base.webp({ quality: 88 }).toBuffer();
}

async function runTests() {
  try {
    const registry = await import('../src/server/ocr/countryRegistry.ts');
    const ocrMod = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    // 1. Complete ISO-3166-1 catalog integrity (exact 249 countries, zero duplicates)
    assert.equal(registry.ISO_3166_1_COUNTRIES.length, 249, 'Must contain exactly 249 ISO-3166-1 countries');
    const seenIso2 = new Set<string>();
    const seenIso3 = new Set<string>();
    for (const c of registry.ISO_3166_1_COUNTRIES) {
      assert.match(c.iso2, /^[A-Z]{2}$/);
      assert.match(c.iso3, /^[A-Z]{3}$/);
      assert.equal(seenIso2.has(c.iso2), false, `Duplicate iso2: ${c.iso2}`);
      assert.equal(seenIso3.has(c.iso3), false, `Duplicate iso3: ${c.iso3}`);
      seenIso2.add(c.iso2);
      seenIso3.add(c.iso3);
      assert.equal(registry.normalizeCountryCodeOrNull(c.iso2), c.iso2);
      assert.equal(registry.normalizeCountryCodeOrNull(c.iso3), c.iso2);
      assert.equal(registry.normalizeCountryCodeOrNull(c.name), c.iso2);
    }

    // 2. Pakistan, PK, PAK and aliases canonicalize identically
    for (const pkInput of ['PK', 'pk', 'PAK', 'pak', 'Pakistan', '  pakistan  ', 'Islamic Republic of Pakistan']) {
      const res = registry.resolveCanonicalCountry(pkInput);
      assert.equal(res.ok, true, `Expected ${pkInput} to resolve`);
      if (res.ok) assert.equal(res.country.iso2, 'PK');
      assert.equal(ocrMod.normalizeCountryCodeOrName(pkInput), 'PK');
    }

    // 3. Global ISO-2, ISO-3, accented & alias coverage
    const aliasPairs: Array<[string, string]> = [
      ['USA', 'US'],
      ['United States of America', 'US'],
      ['GBR', 'GB'],
      ['UK', 'GB'],
      ['Great Britain', 'GB'],
      ['DEU', 'DE'],
      ['Deutschland', 'DE'],
      ['FRA', 'FR'],
      ['ESP', 'ES'],
      ['España', 'ES'],
      ['JPN', 'JP'],
      ['BRA', 'BR'],
      ['Brasil', 'BR'],
      ['KOR', 'KR'],
      ['South Korea', 'KR'],
      ['PRK', 'KP'],
      ['North Korea', 'KP'],
      ['COD', 'CD'],
      ['DR Congo', 'CD'],
      ['COG', 'CG'],
      ['Republic of the Congo', 'CG'],
      ['ARE', 'AE'],
      ['UAE', 'AE'],
      ['SAU', 'SA'],
      ['KSA', 'SA'],
      ['TUR', 'TR'],
      ['Türkiye', 'TR'],
      ['IND', 'IN'],
      ['IDN', 'ID'],
      ['MYS', 'MY'],
      ['NGA', 'NG'],
      ['EGY', 'EG'],
      ['ZAF', 'ZA'],
      ['AUS', 'AU'],
      ['CAN', 'CA']
    ];
    for (const [input, expected] of aliasPairs) {
      assert.equal(
        registry.normalizeCountryCodeOrNull(input),
        expected,
        `Expected ${input} -> ${expected}`
      );
    }

    // 4. Invalid and ambiguous country values are strictly rejected
    const invalidInputs = [
      '',
      '   ',
      'XX',
      'ZZZ',
      'Atlantis',
      'Unknown',
      'Global',
      'Europe',
      'EU',
      'N/A',
      '12345',
      'Korea',
      'Congo',
      'Virgin Islands',
      'Saint Martin'
    ];
    for (const bad of invalidInputs) {
      const res = registry.resolveCanonicalCountry(bad);
      assert.equal(res.ok, false, `Expected ${JSON.stringify(bad)} to be rejected`);
      assert.equal(ocrMod.normalizeCountryCodeOrName(bad), null);
    }
    assert.equal(registry.resolveCanonicalCountry('Korea').ok, false);
    if (!registry.resolveCanonicalCountry('Korea').ok) {
      assert.equal(
        (registry.resolveCanonicalCountry('Korea') as { ok: false; reason: string }).reason,
        'AMBIGUOUS'
      );
    }

    // Metadata validation rejects invalid/ambiguous country and canonicalizes valid ones
    const validMeta = idvMod.validateAndNormalizeIdentityMetadata({
      documentType: 'NATIONAL_ID',
      legalFullName: 'Ayesha Khan',
      dateOfBirth: '1994-05-12',
      documentCountry: 'Pakistan',
      documentNumber: '42101-1234567-1'
    });
    assert.equal(validMeta.ok, true);
    if (validMeta.ok) assert.equal(validMeta.data.documentCountry, 'PK');

    const ambigMeta = idvMod.validateAndNormalizeIdentityMetadata({
      documentType: 'PASSPORT',
      legalFullName: 'Min Jun Park',
      dateOfBirth: '1994-05-12',
      documentCountry: 'Korea',
      documentNumber: 'M12345678'
    });
    assert.equal(ambigMeta.ok, false);

    const unknownMeta = idvMod.validateAndNormalizeIdentityMetadata({
      documentType: 'PASSPORT',
      legalFullName: 'Test User',
      dateOfBirth: '1994-05-12',
      documentCountry: 'Wakanda',
      documentNumber: 'W12345678'
    });
    assert.equal(unknownMeta.ok, false);

    // OCR text boundary lookup prefers longest unambiguous name
    assert.equal(registry.findCountryInOcrText('REPUBLIC OF SOUTH SUDAN PASSPORT'), 'SS');
    assert.equal(registry.findCountryInOcrText('DOMINICAN REPUBLIC IDENTITY CARD'), 'DO');
    assert.equal(registry.findCountryInOcrText('ISLAMIC REPUBLIC OF PAKISTAN'), 'PK');
    assert.equal(registry.findCountryInOcrText('KINGDOM OF SPAIN ESPANA'), 'ES');
    assert.equal(registry.findCountryInOcrText('NO COUNTRY HERE 12345'), null);

    // 5. Unicode name extraction & comparison
    assert.equal(ocrMod.cleanExtractedName('José García'), 'José García');
    assert.equal(ocrMod.cleanExtractedName('François Müller'), 'François Müller');
    assert.equal(ocrMod.cleanExtractedName('Łukasz Zieliński'), 'Łukasz Zieliński');
    assert.equal(ocrMod.cleanExtractedName('محمد علی'), 'محمد علی');
    assert.equal(ocrMod.cleanExtractedName('عائشہ خان'), 'عائشہ خان');
    assert.equal(ocrMod.cleanExtractedName('Иван Петров'), 'Иван Петров');
    assert.equal(ocrMod.cleanExtractedName('राम कुमार'), 'राम कुमार');
    assert.equal(ocrMod.cleanExtractedName('佐藤 太郎'), '佐藤 太郎');
    assert.equal(ocrMod.cleanExtractedName('123456'), null);
    assert.equal(ocrMod.cleanExtractedName('---'), null);
    assert.equal(ocrMod.cleanExtractedName('A'), null);

    // Exact & diacritic-folded Latin matches
    assert.equal(ocrMod.compareIdentityNames('José García', 'José García').matched, true);
    assert.equal(ocrMod.compareIdentityNames('José García', 'JOSE GARCIA').matched, true);
    assert.equal(ocrMod.compareIdentityNames('François Müller', 'FRANCOIS MULLER').matched, true);
    assert.equal(ocrMod.compareIdentityNames('José', 'Josi').matched, false);
    assert.equal(ocrMod.compareIdentityNames('Müller', 'Miller').matched, false);

    // NFD vs NFC equivalence
    assert.equal(
      ocrMod.compareIdentityNames('José'.normalize('NFD'), 'José'.normalize('NFC')).matched,
      true
    );

    // Arabic, Urdu, Cyrillic & Devanagari
    assert.equal(ocrMod.compareIdentityNames('مُحَمَّد عَلِي', 'محمد علي').matched, true);
    assert.equal(ocrMod.compareIdentityNames('عائشہ خان', 'عائشہ خان').matched, true);
    assert.equal(ocrMod.compareIdentityNames('Иван Петров', 'Иван Петров').matched, true);
    assert.equal(ocrMod.compareIdentityNames('Иван Петров', 'Пётр Иванов').matched, false);
    // Indic vowel marks (matras) MUST remain distinct
    assert.equal(ocrMod.compareIdentityNames('राम', 'रोम').matched, false);

    // Empty / punctuation-only names must NEVER match
    assert.equal(ocrMod.compareIdentityNames('', '').matched, false);
    assert.equal(ocrMod.compareIdentityNames('   ', '   ').matched, false);
    assert.equal(ocrMod.compareIdentityNames('---', '---').matched, false);
    assert.equal(ocrMod.compareIdentityNames('!!!', '???').matched, false);
    assert.equal(ocrMod.compareIdentityNames('A', 'A').matched, false);

    // Safe name-order variations
    assert.equal(ocrMod.compareIdentityNames('Ali Khan', 'Khan Ali').matched, true);
    assert.equal(ocrMod.compareIdentityNames('José García', 'García José').matched, true);
    assert.equal(ocrMod.compareIdentityNames('محمد علی', 'علی محمد').matched, true);
    assert.equal(ocrMod.compareIdentityNames('Иван Петров', 'Петров Иван').matched, true);
    // Reject extra/dropped/different tokens
    assert.equal(ocrMod.compareIdentityNames('Ali Khan', 'Ali Ahmed Khan').matched, false);
    assert.equal(ocrMod.compareIdentityNames('Ali Khan', 'Ali Raza').matched, false);
    assert.equal(ocrMod.compareIdentityNames('John Smith', 'Jane Smith').matched, false);

    // Unicode-aware readability count in parseIdentityOcrText
    const nonLatinParsed = ocrMod.parseIdentityOcrText({
      documentType: 'NATIONAL_ID',
      rawText: 'الاسم: محمد علی',
      confidencePercent: 85
    });
    assert.equal(nonLatinParsed.isUnreadable, false);
    assert.equal(nonLatinParsed.extractedFieldCount, 0); // no Arabic label parser yet in Phase 1

    // 6. Duplicate hashing consistency + backward compatibility with legacy pre-Phase-1 hashes
    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const fixedNow = new Date('2026-12-27T12:00:00.000Z');
    const paidAt = '2026-12-20T12:00:00.000Z';
    const deadlineAt = '2027-01-19T12:00:00.000Z';
    const seedWorker = (id: string) => {
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          identity_verification_status, created_at, updated_at
        ) VALUES (?, ?, 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, 'NOT_STARTED', ?, ?)`,
        [id, `${id}@example.test`, paidAt, deadlineAt, paidAt, paidAt]
      );
    };

    const frontImg = await makeValidImage('jpeg', 1);
    const backImg = await makeValidImage('png', 9);
    const selfieImg = await makeValidImage('webp', 19);

    // Worker 1 submits with "Pakistan" -> stored canonically as "PK"
    seedWorker('w-pk-name');
    seedWorker('w-pk-iso3');
    seedWorker('w-legacy-owner');
    seedWorker('w-legacy-dup');
    seedWorker('w-country-hint');

    const s1 = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-pk-name',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-05-12',
        documentCountry: 'Pakistan',
        documentNumber: '42101-1111222-3'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.jpg', declaredMimeType: 'image/jpeg', buffer: frontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 's.webp', declaredMimeType: 'image/webp', buffer: selfieImg }
      ],
      deps: {
        storage,
        hmacSecret: TEST_HMAC_SECRET,
        now: () => fixedNow
      }
    });
    assert.equal(s1.ok, true);
    if (s1.ok) {
      assert.equal(s1.data.verification.documentCountry, 'PK');
    }

    // Worker 2 tries same document with "PAK" -> MUST be blocked with DUPLICATE_CNIC!
    const s2 = await idvMod.upsertWorkerIdentityDraft(
      db,
      'w-pk-iso3',
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Duplicate User',
        dateOfBirth: '1992-01-01',
        documentCountry: 'PAK',
        documentNumber: '4210111112223'
      },
      { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
    );
    assert.equal(s2.ok, false);
    if (!s2.ok) assert.equal(s2.code, 'DUPLICATE_CNIC');

    // Backward compatibility: pre-Phase-1 record hashed under raw "PAKISTAN"
    const legacyHash = idvMod.hashDocumentNumber(
      TEST_HMAC_SECRET,
      'PAKISTAN',
      'NATIONAL_ID',
      '3520299988877'
    );
    const canonicalHash = idvMod.hashDocumentNumber(
      TEST_HMAC_SECRET,
      'PK',
      'NATIONAL_ID',
      '3520299988877'
    );
    assert.notEqual(legacyHash, canonicalHash, 'Pre-Phase-1 hash differs from canonical ISO-2 hash');

    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        resubmission_count, max_resubmissions, review_reason, submitted_at, created_at, updated_at
      ) VALUES ('idver-leg', 'w-legacy-owner', 'RESUBMISSION_REQUIRED', 'NATIONAL_ID', 'José García', '1993-04-10', 'PAKISTAN', ?, '8877', 0, 5, 'Resubmit.', ?, ?, ?)`,
      [legacyHash, paidAt, paidAt, paidAt]
    );
    db.run(
      `INSERT INTO identity_document_registry (
        id, document_number_hash, document_type, document_country,
        owner_user_id, status, first_registered_at, last_seen_at
      ) VALUES ('idreg-leg', ?, 'NATIONAL_ID', 'PAKISTAN', 'w-legacy-owner', 'ACTIVE', ?, ?)`,
      [legacyHash, paidAt, paidAt]
    );

    // Another Worker submitting canonical "PK" for the SAME legacy document MUST be blocked!
    const dupLegacyRes = await idvMod.upsertWorkerIdentityDraft(
      db,
      'w-legacy-dup',
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Dup Attempt',
        dateOfBirth: '1991-01-01',
        documentCountry: 'PK',
        documentNumber: '35202-9998887-7'
      },
      { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
    );
    assert.equal(dupLegacyRes.ok, false);
    if (!dupLegacyRes.ok) assert.equal(dupLegacyRes.code, 'DUPLICATE_CNIC');

    // Owning Worker submitting against legacy hash with canonical country hint + accented name -> matches!
    let capturedCountryHint: string | null | undefined;
    const hintSpyOcr = {
      engineName: 'spy-ocr',
      async extract(req: GlobalOcrExtractRequest) {
        capturedCountryHint = req.documentCountry;
        const fields = {
          legalFullName: 'JOSE GARCIA',
          dateOfBirth: '1993-04-10',
          documentNumber: '35202-9998887-7',
          documentCountry: 'PAK',
          expiryDate: '2032-04-10',
          confidence: 0.91
        };
        return {
          status: 'EXTRACTED' as const,
          engine: 'spy-ocr',
          fields,
          sides: {
            primary: {
              side: 'front' as const,
              status: 'EXTRACTED' as const,
              result: {
                fields,
                provenance: {},
                mrzStatus: 'NOT_FOUND' as const,
                detectedMrzFormat: null,
                isUnreadable: false
              }
            },
            back: {
              side: 'back' as const,
              status: 'EXTRACTED' as const,
              result: {
                fields: {
                  legalFullName: null,
                  dateOfBirth: null,
                  documentNumber: '35202-9998887-7',
                  expiryDate: null,
                  documentCountry: 'PK',
                  confidence: 0.9
                },
                provenance: {},
                mrzStatus: 'NOT_FOUND' as const,
                detectedMrzFormat: null,
                isUnreadable: false
              }
            }
          }
        };
      }
    };

    const legacyOwnerResubmit = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-legacy-owner',
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.jpg', declaredMimeType: 'image/jpeg', buffer: frontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 's.webp', declaredMimeType: 'image/webp', buffer: selfieImg }
      ],
      deps: {
        storage,
        hmacSecret: TEST_HMAC_SECRET,
        ocrExtractor: hintSpyOcr,
        now: () => fixedNow
      }
    });
    assert.equal(capturedCountryHint, 'PK', 'Canonical ISO-2 documentCountry must be passed to OCR extractor');
    assert.equal(legacyOwnerResubmit.ok, true);
    if (legacyOwnerResubmit.ok) {
      assert.equal(legacyOwnerResubmit.data.status, 'APPROVED');
      const cmp = legacyOwnerResubmit.data.checks.find((c) => c.check === 'EXTRACTED_DETAILS_COMPARISON');
      assert.equal(cmp?.outcome, 'PASS');
      for (const providerCheck of idvMod.PAID_PROVIDER_CHECK_NAMES) {
        assert.equal(
          legacyOwnerResubmit.data.checks.find((c) => c.check === providerCheck)?.outcome,
          'PROVIDER_NOT_CONFIGURED'
        );
      }
      assert.equal(JSON.stringify(legacyOwnerResubmit.data).includes('35202-9998887-7'), false);
    }

    // 7. New submission with "PAK" also passes canonical ISO-2 hint & never weakens unconfigured checks
    let hint2: string | null | undefined;
    await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-country-hint',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'François Müller',
        dateOfBirth: '1992-08-20',
        documentCountry: 'DEU',
        documentNumber: 'C01X00T47'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'p.jpg', declaredMimeType: 'image/jpeg', buffer: frontImg },
        { fieldName: 'SELFIE', originalFileName: 's.webp', declaredMimeType: 'image/webp', buffer: selfieImg }
      ],
      deps: {
        storage,
        hmacSecret: TEST_HMAC_SECRET,
        now: () => fixedNow,
        ocrExtractor: {
          engineName: 'spy-ocr-2',
          async extract(req: GlobalOcrExtractRequest) {
            hint2 = req.documentCountry;
            return { status: 'UNAVAILABLE', reason: 'Not configured for test.' };
          }
        }
      }
    });
    assert.equal(hint2, 'DE');

    console.log('PASS: globalOcrPhase1 tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
