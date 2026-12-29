import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { GlobalOcrExtractRequest } from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-dup-image-p6a-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-dup-image-p6a-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-dup-image-p6a-jwt-secret-key-2026-ok';
process.env.NODE_ENV = 'test';

async function makeValidPng(seed: number, width = 420, height = 300): Promise<Buffer> {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const checker = ((Math.floor((x + seed * 7) / 20) + Math.floor((y + seed * 3) / 20)) % 2) * 120;
      raw[idx] = (x * 255) / width;
      raw[idx + 1] = (y * 255) / height;
      raw[idx + 2] = (40 + checker + seed * 5) % 256;
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
}

/**
 * Generates two distinct PNG images with the exact same dimensions AND exact same byte length
 * by constructing two uncompressed RGB PNGs (compressionLevel: 0) with different pixel values.
 */
async function makeSameSizeDifferentImages(): Promise<{ imgA: Buffer; imgB: Buffer }> {
  const width = 400;
  const height = 280;
  const channels = 3;
  const buildRaw = (invert: boolean) => {
    const raw = Buffer.alloc(width * height * channels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * channels;
        const bar = (Math.floor(x / 16) + Math.floor(y / 16)) % 2 === 0 ? 40 : 210;
        raw[idx] = invert ? 255 - bar : bar;
        raw[idx + 1] = invert ? (x % 256) : (255 - (x % 256));
        raw[idx + 2] = invert ? (y % 256) : (255 - (y % 256));
      }
    }
    return raw;
  };
  const imgA = await sharp(buildRaw(false), { raw: { width, height, channels } })
    .png({ compressionLevel: 0 })
    .toBuffer();
  const imgB = await sharp(buildRaw(true), { raw: { width, height, channels } })
    .png({ compressionLevel: 0 })
    .toBuffer();
  assert.equal(imgA.byteLength, imgB.byteLength, 'Fixture images must have identical byte length');
  assert.equal(imgA.equals(imgB), false, 'Fixture images must have distinct bytes');
  return { imgA, imgB };
}

function makePassingOcrSpy() {
  return {
    engineName: 'spy-passing-p6a',
    async extract(_req: GlobalOcrExtractRequest) {
      return {
        status: 'EXTRACTED' as const,
        engine: 'spy-passing-p6a',
        fields: {
          legalFullName: 'Ayesha Khan',
          dateOfBirth: '1994-03-15',
          documentNumber: '42101-1234567-1',
          expiryDate: '2032-03-15',
          documentCountry: 'PK'
        }
      };
    }
  };
}

async function runTests() {
  try {
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const fixedNow = new Date('2026-12-29T01:00:00.000Z');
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

    const frontImg = await makeValidPng(1);
    const backImg = await makeValidPng(2);
    const selfieImg = await makeValidPng(3);
    const frontHash = storageMod.computeSha256Hex(frontImg);
    const backHash = storageMod.computeSha256Hex(backImg);
    const selfieHash = storageMod.computeSha256Hex(selfieImg);

    const baseDeps = {
      storage,
      hmacSecret: TEST_HMAC_SECRET,
      ocrExtractor: makePassingOcrSpy(),
      now: () => fixedNow
    };

    // =========================================================================
    // 1. Unit tests for detectDuplicateIdentityImageSlots()
    // =========================================================================
    assert.equal(
      storageMod.detectDuplicateIdentityImageSlots([
        { kind: 'DOCUMENT_FRONT', buffer: frontImg },
        { kind: 'DOCUMENT_BACK', buffer: backImg },
        { kind: 'SELFIE', buffer: selfieImg }
      ]).status,
      'UNIQUE'
    );

    const unitDup = storageMod.detectDuplicateIdentityImageSlots([
      { kind: 'DOCUMENT_FRONT', buffer: frontImg },
      { kind: 'DOCUMENT_BACK', buffer: Buffer.from(frontImg) }
    ]);
    assert.equal(unitDup.status, 'DUPLICATE');
    if (unitDup.status === 'DUPLICATE') {
      assert.equal(unitDup.message.includes(frontHash), false, 'Must not leak hash');
      assert.match(unitDup.message, /document front and document back/i);
    }

    // Missing checksum fails safely (never assumes UNIQUE)
    const missingChecksumRes = storageMod.detectDuplicateIdentityImageSlots([
      { kind: 'DOCUMENT_FRONT', sha256Checksum: '' },
      { kind: 'DOCUMENT_BACK', buffer: backImg }
    ]);
    assert.equal(missingChecksumRes.status, 'UNAVAILABLE');
    if (missingChecksumRes.status === 'UNAVAILABLE') {
      assert.equal(missingChecksumRes.reason, 'MISSING_CHECKSUM');
    }

    const malformedChecksumRes = storageMod.detectDuplicateIdentityImageSlots([
      { kind: 'DOCUMENT_FRONT', sha256Checksum: 'not-a-sha256' },
      { kind: 'DOCUMENT_BACK', sha256Checksum: backHash }
    ]);
    assert.equal(malformedChecksumRes.status, 'UNAVAILABLE');

    const nullBufferRes = storageMod.detectDuplicateIdentityImageSlots([
      { kind: 'DOCUMENT_FRONT', buffer: Buffer.alloc(0) },
      { kind: 'DOCUMENT_BACK', buffer: backImg }
    ]);
    assert.equal(nullBufferRes.status, 'UNAVAILABLE');

    // Mismatched provided checksum vs actual buffer bytes fails safely
    const tamperedChecksumRes = storageMod.detectDuplicateIdentityImageSlots([
      { kind: 'DOCUMENT_FRONT', buffer: frontImg, sha256Checksum: backHash },
      { kind: 'DOCUMENT_BACK', buffer: backImg, sha256Checksum: backHash }
    ]);
    assert.equal(tamperedChecksumRes.status, 'UNAVAILABLE');
    if (tamperedChecksumRes.status === 'UNAVAILABLE') {
      assert.equal(tamperedChecksumRes.reason, 'CHECKSUM_MISMATCH');
      assert.equal(tamperedChecksumRes.message.includes(frontHash), false);
      assert.equal(tamperedChecksumRes.message.includes(backHash), false);
    }

    // =========================================================================
    // 2. Identical bytes across slots in submitWorkerIdentityVerification()
    //    (including renamed filenames to prove filename bypass fails)
    // =========================================================================
    const cases: Array<{
      id: string;
      docNum: string;
      files: Array<{ fieldName: string; fileName: string; buf: Buffer }>;
      expectRegex: RegExp;
    }> = [
      {
        id: 'w-dup-fb',
        docNum: '42101-1234567-1',
        files: [
          { fieldName: 'DOCUMENT_FRONT', fileName: 'front-original.png', buf: frontImg },
          { fieldName: 'DOCUMENT_BACK', fileName: 'totally-different-back-name.png', buf: Buffer.from(frontImg) },
          { fieldName: 'SELFIE', fileName: 'selfie.png', buf: selfieImg }
        ],
        expectRegex: /document front and document back/i
      },
      {
        id: 'w-dup-fs',
        docNum: '42101-1234567-2',
        files: [
          { fieldName: 'DOCUMENT_FRONT', fileName: 'f.png', buf: frontImg },
          { fieldName: 'DOCUMENT_BACK', fileName: 'b.png', buf: backImg },
          { fieldName: 'SELFIE', fileName: 'my-portrait.png', buf: Buffer.from(frontImg) }
        ],
        expectRegex: /document front and selfie/i
      },
      {
        id: 'w-dup-bs',
        docNum: '42101-1234567-3',
        files: [
          { fieldName: 'DOCUMENT_FRONT', fileName: 'f.png', buf: frontImg },
          { fieldName: 'DOCUMENT_BACK', fileName: 'b.png', buf: backImg },
          { fieldName: 'SELFIE', fileName: 's.png', buf: Buffer.from(backImg) }
        ],
        expectRegex: /document back and selfie/i
      }
    ];

    for (const c of cases) {
      seedWorker(c.id);
      const res = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: c.id,
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: 'Ayesha Khan',
          dateOfBirth: '1994-03-15',
          documentCountry: 'PK',
          documentNumber: c.docNum
        },
        uploadedFiles: c.files.map((f) => ({
          fieldName: f.fieldName,
          originalFileName: f.fileName,
          declaredMimeType: 'image/png',
          buffer: f.buf
        })),
        deps: baseDeps
      });
      assert.equal(res.ok, true);
      if (res.ok) {
        assert.equal(res.data.status, 'RESUBMISSION_REQUIRED', `${c.id} must NOT be approved`);
        const qualityCheck = res.data.checks.find((ck) => ck.check === 'IMAGE_QUALITY_VALIDATION');
        assert.equal(qualityCheck?.outcome, 'FAIL', `${c.id} IMAGE_QUALITY_VALIDATION must FAIL`);
        assert.equal(qualityCheck?.severity, 'BLOCKING');
        assert.match(qualityCheck?.reason ?? '', c.expectRegex);
        const serialized = JSON.stringify(res.data);
        assert.equal(serialized.includes(frontHash), false, 'Hash must never leak');
        assert.equal(serialized.includes(backHash), false, 'Hash must never leak');
        assert.equal(serialized.includes(selfieHash), false, 'Hash must never leak');
        assert.equal(serialized.includes('totally-different-back-name.png'), false, 'Filename must never leak');
      }
    }

    // PASSPORT data page + identical selfie bytes -> FAIL
    seedWorker('w-dup-passport-selfie');
    const passportDupRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-dup-passport-selfie',
      metadataInput: {
        documentType: 'PASSPORT',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: 'AB1234567'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_DATA_PAGE', originalFileName: 'passport.png', declaredMimeType: 'image/png', buffer: frontImg },
        { fieldName: 'SELFIE', originalFileName: 'face.png', declaredMimeType: 'image/png', buffer: Buffer.from(frontImg) }
      ],
      deps: baseDeps
    });
    assert.equal(passportDupRes.ok, true);
    if (passportDupRes.ok) {
      assert.equal(passportDupRes.data.status, 'RESUBMISSION_REQUIRED');
      const qc = passportDupRes.data.checks.find((ck) => ck.check === 'IMAGE_QUALITY_VALIDATION');
      assert.equal(qc?.outcome, 'FAIL');
      assert.match(qc?.reason ?? '', /passport data page and selfie/i);
    }

    // =========================================================================
    // 3. Different bytes with SAME filename -> allowed (PASS / APPROVED)
    // =========================================================================
    seedWorker('w-same-filename');
    const sameNameRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-same-filename',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-5234567-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'photo.png', declaredMimeType: 'image/png', buffer: frontImg },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'photo.png', declaredMimeType: 'image/png', buffer: backImg },
        { fieldName: 'SELFIE', originalFileName: 'photo.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: {
        ...baseDeps,
        ocrExtractor: {
          engineName: 'spy-same-filename',
          async extract() {
            const fields = {
              legalFullName: 'Ayesha Khan',
              dateOfBirth: '1994-03-15',
              documentNumber: '42101-5234567-1',
              expiryDate: '2032-03-15',
              documentCountry: 'PK',
              confidence: 0.92
            };
            return {
              status: 'EXTRACTED' as const,
              engine: 'spy-same-filename',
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
                      documentNumber: '42101-5234567-1',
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
        }
      }
    });
    assert.equal(sameNameRes.ok, true);
    if (sameNameRes.ok) {
      assert.equal(sameNameRes.data.status, 'APPROVED');
      assert.equal(
        sameNameRes.data.checks.find((ck) => ck.check === 'IMAGE_QUALITY_VALIDATION')?.outcome,
        'PASS'
      );
    }

    // =========================================================================
    // 4. Different images with SAME dimensions AND SAME byte size -> allowed
    // =========================================================================
    const { imgA, imgB } = await makeSameSizeDifferentImages();
    seedWorker('w-same-size');
    const sameSizeRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-same-size',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-2234567-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'a.png', declaredMimeType: 'image/png', buffer: imgA },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: imgB },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: {
        ...baseDeps,
        ocrExtractor: {
          engineName: 'spy-same-size',
          async extract() {
            const fields = {
              legalFullName: 'Ayesha Khan',
              dateOfBirth: '1994-03-15',
              documentNumber: '42101-2234567-1',
              expiryDate: '2032-03-15',
              documentCountry: 'PK',
              confidence: 0.92
            };
            return {
              status: 'EXTRACTED' as const,
              engine: 'spy-same-size',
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
                      documentNumber: '42101-2234567-1',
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
        }
      }
    });
    assert.equal(sameSizeRes.ok, true);
    if (sameSizeRes.ok) {
      assert.equal(sameSizeRes.data.status, 'APPROVED');
      assert.equal(
        sameSizeRes.data.checks.find((ck) => ck.check === 'IMAGE_QUALITY_VALIDATION')?.outcome,
        'PASS'
      );
    }

    // =========================================================================
    // 5. Missing/mismatched checksum in runAutomatedIdentityChecks() -> INCONCLUSIVE
    // =========================================================================
    seedWorker('w-bad-checksum-check');
    const badChecksumChecks = await idvMod.runAutomatedIdentityChecks({
      db,
      userId: 'w-bad-checksum-check',
      documentType: 'NATIONAL_ID',
      legalFullName: 'Ayesha Khan',
      dateOfBirth: '1994-03-15',
      documentCountry: 'PK',
      documentNumberHash: idvMod.hashDocumentNumber(TEST_HMAC_SECRET, 'PK', 'NATIONAL_ID', '4210132345671'),
      documentNumberLast4: '5671',
      hmacSecret: TEST_HMAC_SECRET,
      documents: [
        { kind: 'DOCUMENT_FRONT', mimeType: 'image/png', buffer: frontImg, sha256Checksum: '' },
        { kind: 'DOCUMENT_BACK', mimeType: 'image/png', buffer: backImg },
        { kind: 'SELFIE', mimeType: 'image/png', buffer: selfieImg }
      ],
      deps: baseDeps
    });
    const badChecksumQuality = badChecksumChecks.find((c) => c.check === 'IMAGE_QUALITY_VALIDATION');
    assert.equal(badChecksumQuality?.outcome, 'INCONCLUSIVE');
    const decisionOnBadChecksum = idvMod.evaluateIdentityDecision({
      checks: badChecksumChecks,
      nextResubmissionCount: 0
    });
    assert.equal(decisionOnBadChecksum.decision, 'RESUBMISSION_REQUIRED');

    // =========================================================================
    // 6. Single-file draft upload & replace duplicate rejection
    // =========================================================================
    seedWorker('w-draft-dup');
    const draftRes = idvMod.upsertWorkerIdentityDraft(
      db,
      'w-draft-dup',
      {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-4234567-1'
      },
      baseDeps
    );
    assert.equal(draftRes.ok, true);

    const upFront = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'DOCUMENT_FRONT',
      documentTypeRaw: 'NATIONAL_ID',
      file: { buffer: frontImg, declaredMimeType: 'image/png', originalFileName: 'f.png' },
      deps: baseDeps
    });
    assert.equal(upFront.ok, true);

    // Uploading identical bytes as DOCUMENT_BACK with renamed file -> 400 DUPLICATE_IMAGE_CONTENT
    const upDupBack = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'DOCUMENT_BACK',
      file: { buffer: Buffer.from(frontImg), declaredMimeType: 'image/png', originalFileName: 'renamed-back.png' },
      deps: baseDeps
    });
    assert.equal(upDupBack.ok, false);
    if (!upDupBack.ok) {
      assert.equal(upDupBack.status, 400);
      assert.equal(upDupBack.code, 'DUPLICATE_IMAGE_CONTENT');
      assert.equal(upDupBack.error.includes(frontHash), false);
    }

    // Uploading identical bytes as SELFIE -> 400 DUPLICATE_IMAGE_CONTENT
    const upDupSelfie = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'SELFIE',
      file: { buffer: Buffer.from(frontImg), declaredMimeType: 'image/png', originalFileName: 'selfie.png' },
      deps: baseDeps
    });
    assert.equal(upDupSelfie.ok, false);
    if (!upDupSelfie.ok) {
      assert.equal(upDupSelfie.status, 400);
      assert.equal(upDupSelfie.code, 'DUPLICATE_IMAGE_CONTENT');
    }

    // Replacing DOCUMENT_FRONT with its OWN bytes is allowed
    const upReplaceSameSlot = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'DOCUMENT_FRONT',
      replace: true,
      file: { buffer: Buffer.from(frontImg), declaredMimeType: 'image/png', originalFileName: 'f2.png' },
      deps: baseDeps
    });
    assert.equal(upReplaceSameSlot.ok, true);

    // Uploading distinct BACK works
    const upBack = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'DOCUMENT_BACK',
      file: { buffer: backImg, declaredMimeType: 'image/png', originalFileName: 'b.png' },
      deps: baseDeps
    });
    assert.equal(upBack.ok, true);

    // Uploading BACK's bytes as SELFIE -> 400 DUPLICATE_IMAGE_CONTENT
    const upSelfieDupBack = await idvMod.uploadWorkerIdentityDocument({
      db,
      userId: 'w-draft-dup',
      kindRaw: 'SELFIE',
      file: { buffer: Buffer.from(backImg), declaredMimeType: 'image/png', originalFileName: 's.png' },
      deps: baseDeps
    });
    assert.equal(upSelfieDupBack.ok, false);
    if (!upSelfieDupBack.ok) {
      assert.equal(upSelfieDupBack.status, 400);
      assert.equal(upSelfieDupBack.code, 'DUPLICATE_IMAGE_CONTENT');
      assert.match(upSelfieDupBack.error, /document back and selfie/i);
    }

    // Corrupting stored checksum metadata causes uploadWorkerIdentityDocument to fail safely (500)
    db.run(`UPDATE identity_documents SET sha256_checksum = ? WHERE user_id = ? AND kind = 'DOCUMENT_BACK'`, [
      '0'.repeat(64),
      'w-draft-dup'
    ]);
    // Set invalid checksum by bypassing check constraint? Table enforces 64-hex, so verify tampered checksum detection on submit!
    const submitTampered = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-draft-dup',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Ayesha Khan',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-4234567-1'
      },
      uploadedFiles: [
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: baseDeps
    });
    assert.equal(submitTampered.ok, true);
    if (submitTampered.ok) {
      assert.equal(submitTampered.data.status, 'RESUBMISSION_REQUIRED');
      const qc = submitTampered.data.checks.find((c) => c.check === 'IMAGE_QUALITY_VALIDATION');
      assert.equal(qc?.outcome, 'INCONCLUSIVE');
      assert.equal(JSON.stringify(submitTampered.data).includes('0'.repeat(64)), false);
    }

    console.log('PASS: duplicateImageRejection tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
