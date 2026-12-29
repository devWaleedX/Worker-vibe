import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-pk-cnic-profile-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_HMAC_SECRET = 'test-pk-cnic-profile-hmac-secret-minimum-32-chars-ok';
const TEST_ENC_KEY = crypto.randomBytes(32);

function makeWord(text: string, confidence: number | null, lineIndex: number) {
  return { text, confidence, lineIndex };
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
    const profilesMod = await import('../src/server/ocr/documentProfiles.ts');
    const ocrMod = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    // -------------------------------------------------------------------------
    // 1. Modular profile resolution via canonical ISO-2 registry
    // -------------------------------------------------------------------------
    {
      for (const alias of ['PK', 'pk', 'PAK', 'Pakistan', 'Islamic Republic of Pakistan']) {
        const profile = profilesMod.resolveDocumentProfile({
          documentType: 'NATIONAL_ID',
          documentCountry: alias
        });
        assert.ok(profile, `Expected PK profile for alias "${alias}"`);
        assert.equal(profile.id, 'pk-national-id-cnic');
        assert.equal(profile.config.countryIso2, 'PK');
        assert.equal(profile.config.expiryPolicy, 'OPTIONAL_WHEN_PERMANENT');
        assert.deepEqual(profile.config.ocrLanguages, ['eng', 'urd']);
      }

      // Passports, driving licenses, and other countries fall back to generic parser
      assert.equal(
        profilesMod.resolveDocumentProfile({ documentType: 'PASSPORT', documentCountry: 'PK' }),
        null
      );
      assert.equal(
        profilesMod.resolveDocumentProfile({ documentType: 'DRIVERS_LICENSE', documentCountry: 'PK' }),
        null
      );
      assert.equal(
        profilesMod.resolveDocumentProfile({ documentType: 'NATIONAL_ID', documentCountry: 'IN' }),
        null
      );
      assert.equal(
        profilesMod.resolveDocumentProfile({ documentType: 'NATIONAL_ID', documentCountry: 'DE' }),
        null
      );
      assert.equal(
        profilesMod.resolveDocumentProfile({ documentType: 'NATIONAL_ID', documentCountry: 'INVALID_XYZ' }),
        null
      );

      assert.equal(profilesMod.isPermanentExpiryAllowed('NATIONAL_ID', 'PK'), true);
      assert.equal(profilesMod.isPermanentExpiryAllowed('NATIONAL_ID', 'Pakistan'), true);
      assert.equal(profilesMod.isPermanentExpiryAllowed('NATIONAL_ID', 'US'), false);
      assert.equal(profilesMod.isPermanentExpiryAllowed('PASSPORT', 'PK'), false);
      assert.equal(profilesMod.isPermanentExpiryAllowed('DRIVERS_LICENSE', 'PK'), false);
      assert.equal(profilesMod.isPermanentExpiryAllowed('NATIONAL_ID', null), false);
    }

    // -------------------------------------------------------------------------
    // 2. Pakistani CNIC multi-line & inline extraction (Name, CNIC, DOB, Issue, Expiry)
    // -------------------------------------------------------------------------
    {
      const multiLine = [
        'ISLAMIC REPUBLIC OF PAKISTAN',
        'National Identity Card',
        'Name',
        'Tariq Mahmood',
        'Father Name',
        'Muhammad Akram',
        'Gender: M',
        'Country of Stay',
        'Pakistan',
        'Identity Number',
        '35202-1234567-1',
        'Date of Birth',
        '14.08.1991',
        'Date of Issue',
        '14.08.2021',
        'Date of Expiry',
        '14.08.2031'
      ].join('\n');

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: multiLine,
        confidencePercent: 88,
        side: 'front'
      });

      assert.equal(res.fields.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(res.normalizedResult.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(res.fields.legalFullName, 'Tariq Mahmood');
      assert.equal(res.fields.documentNumber, '35202-1234567-1');
      assert.equal(res.fields.dateOfBirth, '1991-08-14');
      assert.equal(res.fields.issueDate, '2021-08-14');
      assert.equal(res.fields.expiryDate, '2031-08-14');
      assert.equal(res.fields.documentCountry, 'PK');
      assert.equal(res.fields.permanentDocument, undefined);
      assert.equal(res.provenance.issueDate?.side, 'front');
      assert.equal(res.provenance.documentNumber?.side, 'front');
      assert.equal(res.provenance.documentNumber?.source, 'country_pattern');
    }

    // -------------------------------------------------------------------------
    // 3. Column-based Pakistani Smart CNIC layouts (wide spacing & collapsed spacing)
    // -------------------------------------------------------------------------
    {
      const colLayout = [
        'PAKISTAN',
        'Name              Father Name',
        'Ayesha Siddiqui   Imran Siddiqui',
        'Identity Number   Date of Birth',
        '61101-7654321-2   05.03.1995',
        'Date of Issue     Date of Expiry',
        '05.03.2022        05.03.2032'
      ].join('\n');

      const res = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PAK',
        rawText: colLayout,
        confidencePercent: 86,
        side: 'front'
      });

      assert.equal(res.fields.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(res.fields.legalFullName, 'Ayesha Siddiqui');
      assert.equal(res.fields.documentNumber, '61101-7654321-2');
      assert.equal(res.fields.dateOfBirth, '1995-03-05');
      assert.equal(res.fields.issueDate, '2022-03-05');
      assert.equal(res.fields.expiryDate, '2032-03-05');
      assert.equal(res.fields.documentCountry, 'PK');

      // 3-column date row with collapsed single spacing and explicit Lifetime expiry
      const collapsed3Col = [
        'NADRA',
        'Name: Bilal Ahmed',
        'Identity Number: 42101-5556667-3',
        'Date of Birth Date of Issue Date of Expiry',
        '10.10.1980 10.10.2020 Lifetime'
      ].join('\n');

      const res3 = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: collapsed3Col,
        confidencePercent: 84,
        side: 'front'
      });

      assert.equal(res3.fields.legalFullName, 'Bilal Ahmed');
      assert.equal(res3.fields.documentNumber, '42101-5556667-3');
      assert.equal(res3.fields.dateOfBirth, '1980-10-10');
      assert.equal(res3.fields.issueDate, '2020-10-10');
      assert.equal(res3.fields.expiryDate, null);
      assert.equal(res3.fields.permanentDocument, true);
      assert.equal(res3.normalizedResult.permanentDocument, true);

      // Mismatched column count must NOT guess or swap DOB/expiry
      const badCol = [
        'PAKISTAN',
        'Date of Birth   Date of Issue   Date of Expiry',
        '10.10.1980      10.10.2020'
      ].join('\n');
      const resBadCol = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: badCol,
        confidencePercent: 90
      });
      assert.equal(resBadCol.fields.dateOfBirth, null);
      assert.equal(resBadCol.fields.issueDate, undefined);
      assert.equal(resBadCol.fields.expiryDate, null);

      // Inline multi-label row on one line
      const inlineMulti = [
        'PAKISTAN',
        'Name: Sana Tariq   Identity Number: 37405-1122334-6',
        'Date of Birth: 12.01.1993 | Date of Issue: 12.01.2023 | Date of Expiry: 12.01.2033'
      ].join('\n');
      const resInline = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: inlineMulti,
        confidencePercent: 90
      });
      assert.equal(resInline.fields.legalFullName, 'Sana Tariq');
      assert.equal(resInline.fields.documentNumber, '37405-1122334-6');
      assert.equal(resInline.fields.dateOfBirth, '1993-01-12');
      assert.equal(resInline.fields.issueDate, '2023-01-12');
      assert.equal(resInline.fields.expiryDate, '2033-01-12');
    }

    // -------------------------------------------------------------------------
    // 4. Multiple label occurrences: identical repeats OK, conflicts rejected
    // -------------------------------------------------------------------------
    {
      const sameRepeat = [
        'PAKISTAN',
        'Identity Number: 35202-1234567-1',
        'CNIC No: 3520212345671',
        'Date of Birth: 14.08.1991',
        'DOB: 14-08-1991'
      ].join('\n');
      const resSame = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: sameRepeat,
        confidencePercent: 85,
        ocrLines: [
          { text: 'PAKISTAN', confidence: 90, words: [makeWord('PAKISTAN', 90, 0)] },
          { text: 'Identity Number: 35202-1234567-1', confidence: 76, words: [makeWord('Identity', 70, 1), makeWord('Number:', 70, 1), makeWord('35202-1234567-1', 76, 1)] },
          { text: 'CNIC No: 3520212345671', confidence: 94, words: [makeWord('CNIC', 92, 2), makeWord('No:', 92, 2), makeWord('3520212345671', 94, 2)] },
          { text: 'Date of Birth: 14.08.1991', confidence: 78, words: [makeWord('Date', 78, 3), makeWord('of', 78, 3), makeWord('Birth:', 78, 3), makeWord('14.08.1991', 78, 3)] },
          { text: 'DOB: 14-08-1991', confidence: 92, words: [makeWord('DOB:', 90, 4), makeWord('14-08-1991', 92, 4)] }
        ]
      });
      assert.equal(resSame.fields.documentNumber, '35202-1234567-1');
      assert.equal(resSame.provenance.documentNumber?.confidence, 0.94);
      assert.equal(resSame.fields.dateOfBirth, '1991-08-14');
      assert.equal(resSame.provenance.dateOfBirth?.confidence, 0.92);
      assert.equal(resSame.conflictingFields, undefined);

      // Conflicting CNIC numbers
      const conflictCnic = [
        'PAKISTAN',
        'Identity Number: 35202-1234567-1',
        'CNIC Number: 61101-7654321-2'
      ].join('\n');
      const resConflict = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: conflictCnic,
        confidencePercent: 90
      });
      assert.equal(resConflict.fields.documentNumber, null);
      assert.ok(resConflict.conflictingFields?.includes('documentNumber'));

      // Conflicting expiry date vs Lifetime marker
      const conflictExpiry = [
        'PAKISTAN',
        'Date of Expiry: 14.08.2031',
        'Validity: Lifetime'
      ].join('\n');
      const resExpConflict = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: conflictExpiry,
        confidencePercent: 90
      });
      assert.equal(resExpConflict.fields.expiryDate, null);
      assert.equal(resExpConflict.fields.permanentDocument, undefined);
      assert.ok(resExpConflict.conflictingFields?.includes('expiryDate'));

      // Impossible date order: expiry before DOB must NOT pass
      const badOrder = [
        'PAKISTAN',
        'Date of Birth: 14.08.1995',
        'Date of Issue: 14.08.2020',
        'Date of Expiry: 14.08.1990'
      ].join('\n');
      const resBadOrder = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: badOrder,
        confidencePercent: 90
      });
      assert.equal(resBadOrder.fields.expiryDate, null);
      assert.ok(resBadOrder.conflictingFields?.includes('expiryDate'));
    }

    // -------------------------------------------------------------------------
    // 5. CNIC narrow digit-confusable normalization (and non-CNIC protection)
    // -------------------------------------------------------------------------
    {
      const cnicOcr = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'PAKISTAN\nIdentity Number: 352O2-1234567-l\nDate of Birth: 14.O8.199l',
        confidencePercent: 85,
        ocrLines: [
          { text: 'PAKISTAN', confidence: 90, words: [makeWord('PAKISTAN', 90, 0)] },
          { text: 'Identity Number: 352O2-1234567-l', confidence: 86, words: [makeWord('Identity', 80, 1), makeWord('Number:', 80, 1), makeWord('352O2-1234567-l', 86, 1)] },
          { text: 'Date of Birth: 14.O8.199l', confidence: 84, words: [makeWord('Date', 80, 2), makeWord('of', 80, 2), makeWord('Birth:', 80, 2), makeWord('14.O8.199l', 84, 2)] }
        ]
      });
      assert.equal(cnicOcr.fields.documentNumber, '35202-1234567-1');
      assert.equal(cnicOcr.fields.dateOfBirth, '1991-08-14');
      assert.equal(cnicOcr.provenance.documentNumber?.confidence, 0.86);
      assert.equal(cnicOcr.conflictingFields, undefined);

      // Too many substitutions in CNIC must NOT be coerced
      const tooNoisy = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'PAKISTAN\nIdentity Number: OOSBI-1234567-1',
        confidencePercent: 90
      });
      assert.ok(tooNoisy.fields.documentNumber !== '00581-1234567-1');

      // Passport & Driving License alphanumeric numbers remain untouched (generic profile)
      const passportRes = ocrMod.parseIdentityOcrText({
        documentType: 'PASSPORT',
        documentCountry: 'PK',
        rawText: 'COUNTRY: PAKISTAN\nPassport Number: ABOS12345\nName: Tariq Mahmood',
        confidencePercent: 90
      });
      assert.equal(passportRes.fields.ocrProfileId, 'generic-default');
      assert.equal(passportRes.fields.documentNumber, 'ABOS12345');

      const dlRes = ocrMod.parseIdentityOcrText({
        documentType: 'DRIVERS_LICENSE',
        documentCountry: 'PK',
        rawText: 'COUNTRY: PAKISTAN\nLicense Number: DL-SO-12345\nName: Tariq Mahmood',
        confidencePercent: 90
      });
      assert.equal(dlRes.fields.ocrProfileId, 'generic-default');
      assert.equal(dlRes.fields.documentNumber, 'DL-SO-12345');
    }

    // -------------------------------------------------------------------------
    // 6. Expiry policy: explicit high-confidence Lifetime vs missing / low-conf / non-PK
    // -------------------------------------------------------------------------
    {
      // Low-confidence "Lifetime" marker must NOT set permanentDocument
      const lowConfLifetime = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'PAKISTAN\nIdentity Number: 35202-1234567-1\nDate of Expiry: Lifetime',
        confidencePercent: 80,
        ocrLines: [
          { text: 'PAKISTAN', confidence: 90, words: [makeWord('PAKISTAN', 90, 0)] },
          { text: 'Identity Number: 35202-1234567-1', confidence: 90, words: [makeWord('Identity', 90, 1), makeWord('Number:', 90, 1), makeWord('35202-1234567-1', 90, 1)] },
          { text: 'Date of Expiry: Lifetime', confidence: 40, words: [makeWord('Date', 85, 2), makeWord('of', 85, 2), makeWord('Expiry:', 85, 2), makeWord('Lifetime', 42, 2)] }
        ]
      });
      assert.equal(lowConfLifetime.fields.permanentDocument, undefined);
      assert.equal(lowConfLifetime.fields.expiryDate, null);

      // Missing expiry date on PK CNIC must NOT imply lifetime
      const missingExpiry = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'PAKISTAN\nName: Tariq Mahmood\nIdentity Number: 35202-1234567-1\nDate of Birth: 14.08.1991',
        confidencePercent: 90
      });
      assert.equal(missingExpiry.fields.permanentDocument, undefined);
      assert.equal(missingExpiry.fields.expiryDate, null);

      // Bare word "Life" outside expiry context must NOT imply lifetime
      const bareLife = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        rawText: 'PAKISTAN\nIdentity Number: 35202-1234567-1\nLife story note',
        confidencePercent: 90
      });
      assert.equal(bareLife.fields.permanentDocument, undefined);

      // Non-PK country with "Lifetime" text must NOT set permanentDocument (generic fallback)
      const nonPkLifetime = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'US',
        rawText: 'COUNTRY: UNITED STATES\nID Number: A12345678\nDate of Expiry: Lifetime',
        confidencePercent: 90
      });
      assert.equal(nonPkLifetime.fields.ocrProfileId, 'generic-default');
      assert.equal(nonPkLifetime.fields.permanentDocument, undefined);
    }

    // -------------------------------------------------------------------------
    // 7. End-to-end approval gate: PK CNIC Lifetime PASS vs missing expiry INCONCLUSIVE
    //    (preserving HMAC protections, PROVIDER_NOT_CONFIGURED, and pairing checks)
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

      const frontImg = await makeSyntheticDocImage('PK CNIC FRONT');
      const backImg = await makeSyntheticDocImage('PK CNIC BACK');
      const selfieImg = await makeValidSelfie();

      // 7a. Explicit Lifetime PK CNIC -> DOCUMENT_EXPIRY_CHECK PASS -> APPROVED
      seedWorker('pk-life-ok');
      const lifeOutcome = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'pk-life-ok',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Bilal Ahmed',
          dateOfBirth: '1980-10-10',
          documentCountry: 'PK',
          documentNumber: '42101-5556667-3'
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
            engineName: 'stub-pk-lifetime',
            async extract() {
              return {
                status: 'EXTRACTED',
                engine: 'stub-pk-lifetime',
                fields: {
                  legalFullName: 'Bilal Ahmed',
                  dateOfBirth: '1980-10-10',
                  documentNumber: '42101-5556667-3',
                  expiryDate: null,
                  permanentDocument: true,
                  ocrProfileId: 'pk-national-id-cnic',
                  documentCountry: 'PK',
                  confidence: 0.92
                },
                sides: {
                  primary: {
                    side: 'front',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: 'Bilal Ahmed',
                        dateOfBirth: '1980-10-10',
                        documentNumber: '42101-5556667-3',
                        expiryDate: null,
                        documentCountry: 'PK',
                        confidence: 0.92
                      },
                      provenance: {
                        legalFullName: { value: 'Bilal Ahmed', source: 'labeled_text', confidence: 0.92, side: 'front' },
                        dateOfBirth: { value: '1980-10-10', source: 'labeled_text', confidence: 0.92, side: 'front' },
                        documentNumber: { value: '42101-5556667-3', source: 'country_pattern', confidence: 0.92, side: 'front' },
                        documentCountry: { value: 'PK', source: 'country_pattern', confidence: 0.92, side: 'front' }
                      },
                      permanentDocument: true,
                      ocrProfileId: 'pk-national-id-cnic',
                      isUnreadable: false
                    }
                  },
                  back: {
                    side: 'back',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: null,
                        dateOfBirth: null,
                        documentNumber: '42101-5556667-3',
                        expiryDate: null,
                        documentCountry: 'PK',
                        confidence: 0.9
                      },
                      provenance: {
                        documentNumber: { value: '42101-5556667-3', source: 'country_pattern', confidence: 0.9, side: 'back' },
                        documentCountry: { value: 'PK', source: 'country_pattern', confidence: 0.9, side: 'back' }
                      },
                      isUnreadable: false
                    }
                  }
                }
              };
            }
          }
        }
      });

      assert.equal(lifeOutcome.ok, true);
      if (lifeOutcome.ok) {
        assert.equal(lifeOutcome.data.verification.status, 'APPROVED');
        assert.equal(
          lifeOutcome.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
          'PASS'
        );
        assert.equal(
          lifeOutcome.data.checks.find((c) => c.check === 'FACE_MATCH')?.outcome,
          'PROVIDER_NOT_CONFIGURED'
        );
      }

      // 7b. Missing expiry (permanentDocument NOT true) -> INCONCLUSIVE -> RESUBMISSION_REQUIRED
      seedWorker('pk-miss-exp');
      const missOutcome = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'pk-miss-exp',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Bilal Ahmed',
          dateOfBirth: '1980-10-10',
          documentCountry: 'PK',
          documentNumber: '42101-9998887-5'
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
            engineName: 'stub-pk-missing-exp',
            async extract() {
              return {
                status: 'EXTRACTED',
                engine: 'stub-pk-missing-exp',
                fields: {
                  legalFullName: 'Bilal Ahmed',
                  dateOfBirth: '1980-10-10',
                  documentNumber: '42101-9998887-5',
                  expiryDate: null,
                  documentCountry: 'PK',
                  confidence: 0.92
                },
                sides: {
                  primary: {
                    side: 'front',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: 'Bilal Ahmed',
                        dateOfBirth: '1980-10-10',
                        documentNumber: '42101-9998887-5',
                        expiryDate: null,
                        documentCountry: 'PK',
                        confidence: 0.92
                      },
                      provenance: {
                        legalFullName: { value: 'Bilal Ahmed', source: 'labeled_text', confidence: 0.92, side: 'front' },
                        dateOfBirth: { value: '1980-10-10', source: 'labeled_text', confidence: 0.92, side: 'front' },
                        documentNumber: { value: '42101-9998887-5', source: 'country_pattern', confidence: 0.92, side: 'front' },
                        documentCountry: { value: 'PK', source: 'country_pattern', confidence: 0.92, side: 'front' }
                      },
                      isUnreadable: false
                    }
                  },
                  back: {
                    side: 'back',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: null,
                        dateOfBirth: null,
                        documentNumber: '42101-9998887-5',
                        expiryDate: null,
                        documentCountry: 'PK',
                        confidence: 0.9
                      },
                      provenance: {
                        documentNumber: { value: '42101-9998887-5', source: 'country_pattern', confidence: 0.9, side: 'back' },
                        documentCountry: { value: 'PK', source: 'country_pattern', confidence: 0.9, side: 'back' }
                      },
                      isUnreadable: false
                    }
                  }
                }
              };
            }
          }
        }
      });

      assert.equal(missOutcome.ok, true);
      if (missOutcome.ok) {
        assert.equal(missOutcome.data.verification.status, 'RESUBMISSION_REQUIRED');
        assert.equal(
          missOutcome.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
          'INCONCLUSIVE'
        );
      }

      // 7c. Non-PK document claiming permanentDocument: true -> STILL INCONCLUSIVE
      seedWorker('us-life-blocked');
      const usOutcome = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'us-life-blocked',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Jane Doe',
          dateOfBirth: '1990-01-01',
          documentCountry: 'US',
          documentNumber: 'ID99887766'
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
            engineName: 'stub-us-life',
            async extract() {
              return {
                status: 'EXTRACTED',
                engine: 'stub-us-life',
                fields: {
                  legalFullName: 'Jane Doe',
                  dateOfBirth: '1990-01-01',
                  documentNumber: 'ID99887766',
                  expiryDate: null,
                  permanentDocument: true,
                  documentCountry: 'US',
                  confidence: 0.92
                },
                sides: {
                  primary: {
                    side: 'front',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: 'Jane Doe',
                        dateOfBirth: '1990-01-01',
                        documentNumber: 'ID99887766',
                        expiryDate: null,
                        documentCountry: 'US',
                        confidence: 0.92
                      },
                      provenance: {
                        documentNumber: { value: 'ID99887766', source: 'labeled_text', confidence: 0.92, side: 'front' }
                      },
                      permanentDocument: true,
                      isUnreadable: false
                    }
                  },
                  back: {
                    side: 'back',
                    status: 'EXTRACTED',
                    result: {
                      fields: {
                        legalFullName: null,
                        dateOfBirth: null,
                        documentNumber: 'ID99887766',
                        expiryDate: null,
                        documentCountry: 'US',
                        confidence: 0.9
                      },
                      provenance: {
                        documentNumber: { value: 'ID99887766', source: 'labeled_text', confidence: 0.9, side: 'back' }
                      },
                      isUnreadable: false
                    }
                  }
                }
              };
            }
          }
        }
      });
      assert.equal(usOutcome.ok, true);
      if (usOutcome.ok) {
        assert.equal(usOutcome.data.verification.status, 'RESUBMISSION_REQUIRED');
        assert.equal(
          usOutcome.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
          'INCONCLUSIVE'
        );
      }
    }

    // -------------------------------------------------------------------------
    // 8. Real local Tesseract OCR end-to-end with column layout & privacy check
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
        const cardBuf = await makeSyntheticDocImage([
          'ISLAMIC REPUBLIC OF PAKISTAN',
          'Name: Tariq Mahmood',
          'Father Name: Muhammad Akram',
          'Identity Number: 35202-1234567-1',
          'Date of Birth: 14.08.1991',
          'Date of Issue: 14.08.2021',
          'Date of Expiry: Lifetime'
        ].join('\n'));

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
        assert.equal(res.fields.ocrProfileId, 'pk-national-id-cnic');
        assert.equal(res.fields.legalFullName, 'Tariq Mahmood');
        assert.equal(res.fields.documentNumber, '35202-1234567-1');
        assert.equal(res.fields.dateOfBirth, '1991-08-14');
        assert.equal(res.fields.issueDate, '2021-08-14');
        assert.equal(res.fields.expiryDate, null);
        assert.equal(res.fields.permanentDocument, true);
        assert.equal(res.fields.documentCountry, 'PK');
        assert.equal(res.provenance?.issueDate?.side, 'front');
        const allLogs = logged.join('\n');
        assert.ok(!allLogs.includes('35202-1234567-1'), 'Must never log CNIC number');
        assert.ok(!allLogs.includes('Tariq Mahmood'), 'Must never log holder name');
      } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
      }
    }

    console.log('PASS: tests/pkNationalIdProfile.test.ts');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL: tests/pkNationalIdProfile.test.ts', err);
  process.exit(1);
});
