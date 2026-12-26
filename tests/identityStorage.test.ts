import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-identity-storage-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

async function makePatternImage(
  format: 'jpeg' | 'png' | 'webp',
  width = 400,
  height = 300
): Promise<Buffer> {
  // Deterministic textured RGB image (high contrast, realistic brightness)
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const checker = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) * 120;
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

async function makeSolidImage(
  format: 'png' | 'jpeg',
  width: number,
  height: number,
  rgb: { r: number; g: number; b: number }
): Promise<Buffer> {
  const base = sharp({
    create: { width, height, channels: 3, background: rgb }
  });
  return format === 'png' ? base.png().toBuffer() : base.jpeg().toBuffer();
}


function listAllFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listAllFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

async function runTests() {
  try {
    const {
      IDENTITY_MAX_FILE_SIZE_BYTES,
      IdentityStorageError,
      LocalEncryptedIdentityStorage,
      assertPrivateStorageDir,
      computeSha256Hex,
      decryptIdentityPayload,
      detectIdentityImageMimeType,
      encryptIdentityPayload,
      generateIdentityStorageKey,
      getIdentityDocumentKindRequirement,
      getIdentityDocumentMetadataByKey,
      isValidIdentityStorageKey,
      parseIdentityEncryptionKey,
      resolveDefaultIdentityStorageDir,
      storeIdentityDocumentWithMetadata,
      validateDocumentKindSet,
      validateIdentityImage
    } = await import('../src/server/identityStorage.ts');

    const assertIdentityError = async (
      fn: () => Promise<unknown> | unknown,
      expectedCode: string,
      message: string
    ): Promise<void> => {
      let caught: unknown = null;
      try {
        await fn();
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof IdentityStorageError, `${message} (expected IdentityStorageError, got ${String(caught)})`);
      assert.equal(caught.code, expectedCode, `${message} (expected code ${expectedCode}, got ${caught.code}: ${caught.message})`);
    };

    const testKeyHex = crypto.randomBytes(32).toString('hex');
    const testKeyBuf = Buffer.from(testKeyHex, 'hex');
    const wrongKeyBuf = crypto.randomBytes(32);

    // 1. Encryption key validation (fail closed)
    for (const badKey of [
      undefined,
      null,
      '',
      '   ',
      'short-secret',
      'replace-with-64-byte-cryptographic-secret',
      'ab'.repeat(31), // 31 bytes
      'ab'.repeat(33), // 33 bytes
      '00'.repeat(32), // all zero
      'ff'.repeat(32) // single repeated byte
    ]) {
      await assertIdentityError(
        () => parseIdentityEncryptionKey(badKey as string | undefined | null),
        'INVALID_ENCRYPTION_KEY',
        `Bad encryption key must fail closed: ${String(badKey)}`
      );
    }

    assert.equal(parseIdentityEncryptionKey(testKeyHex).length, 32);
    const b64Key = crypto.randomBytes(32).toString('base64');
    assert.equal(parseIdentityEncryptionKey(b64Key).length, 32);
    const b64UrlKey = crypto.randomBytes(32).toString('base64url');
    assert.equal(parseIdentityEncryptionKey(b64UrlKey).length, 32);

    // Constructor fails closed when env var is missing
    await assertIdentityError(
      () =>
        new LocalEncryptedIdentityStorage({
          baseDir: path.join(tmpDir, 'private_storage', 'missing-key'),
          workspaceRoot: tmpDir,
          env: {}
        }),
      'INVALID_ENCRYPTION_KEY',
      'Storage constructor must fail closed without IDENTITY_STORAGE_ENCRYPTION_KEY'
    );

    // 2. Private storage location enforcement
    const defaultDir = resolveDefaultIdentityStorageDir(tmpDir, {});
    assert.ok(defaultDir.startsWith(path.join(tmpDir, 'private_storage') + path.sep));
    for (const forbidden of [
      path.join(tmpDir, 'public'),
      path.join(tmpDir, 'public', 'uploads'),
      path.join(tmpDir, 'dist'),
      path.join(tmpDir, 'dist', 'identity'),
      path.join(tmpDir, 'build'),
      path.join(tmpDir, 'src'),
      path.join(tmpDir, 'src', 'assets'),
      tmpDir,
      path.parse(tmpDir).root
    ]) {
      await assertIdentityError(
        () => assertPrivateStorageDir(forbidden, tmpDir),
        'UNSAFE_STORAGE_DIR',
        `Storage dir inside web-accessible or root path must be rejected: ${forbidden}`
      );
    }

    // Symlink pointing into public/ must also be rejected
    fs.mkdirSync(path.join(tmpDir, 'public'), { recursive: true });
    const symlinkToPublic = path.join(tmpDir, 'sneaky-link');
    fs.symlinkSync(path.join(tmpDir, 'public'), symlinkToPublic, 'dir');
    await assertIdentityError(
      () => assertPrivateStorageDir(path.join(symlinkToPublic, 'identity'), tmpDir),
      'UNSAFE_STORAGE_DIR',
      'Symlink resolving inside public/ must be rejected'
    );

    // 3. Valid JPEG, PNG, and WebP image validation
    const jpegBuf = await makePatternImage('jpeg');
    const pngBuf = await makePatternImage('png');
    const webpBuf = await makePatternImage('webp');

    const validJpeg = await validateIdentityImage({
      buffer: jpegBuf,
      declaredMimeType: 'image/jpeg',
      originalFileName: 'cnic-front.JPG'
    });
    assert.equal(validJpeg.detectedMimeType, 'image/jpeg');
    assert.equal(validJpeg.width, 400);
    assert.equal(validJpeg.height, 300);
    assert.equal(validJpeg.sha256Checksum, computeSha256Hex(jpegBuf));

    const validPng = await validateIdentityImage({
      buffer: pngBuf,
      declaredMimeType: 'image/png',
      originalFileName: 'passport-data.png'
    });
    assert.equal(validPng.detectedMimeType, 'image/png');
    assert.equal(validPng.byteSize, pngBuf.byteLength);

    const validWebp = await validateIdentityImage({
      buffer: webpBuf,
      declaredMimeType: 'image/webp',
      originalFileName: 'selfie.webp'
    });
    assert.equal(validWebp.detectedMimeType, 'image/webp');

    // 4. Invalid signatures, dangerous payloads, MIME & extension mismatches
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const xmlSvgBuf = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
    const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    const gifBuf = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!');
    const elfBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const peBuf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]);
    const zipBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
    const htmlBuf = Buffer.from('<!DOCTYPE html><html><body>fake</body></html>');

    for (const [label, buf, name] of [
      ['SVG', svgBuf, 'id.svg'],
      ['SVG disguised as JPG', svgBuf, 'id.jpg'],
      ['XML SVG disguised as PNG', xmlSvgBuf, 'id.png'],
      ['PDF', pdfBuf, 'id.jpg'],
      ['GIF', gifBuf, 'id.webp'],
      ['ELF binary', elfBuf, 'id.jpg'],
      ['PE/MZ executable', peBuf, 'id.png'],
      ['ZIP archive', zipBuf, 'id.jpg'],
      ['HTML', htmlBuf, 'id.png']
    ] as const) {
      assert.equal(detectIdentityImageMimeType(buf), null, `${label} must not detect as allowed raster`);
      await assertIdentityError(
        () =>
          validateIdentityImage({
            buffer: buf,
            declaredMimeType: 'image/jpeg',
            originalFileName: name
          }),
        'UNSUPPORTED_FORMAT',
        `${label} must be rejected`
      );
    }

    // MIME mismatch (real PNG claiming image/jpeg)
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: pngBuf,
          declaredMimeType: 'image/jpeg',
          originalFileName: 'fake.jpg'
        }),
      'MIME_MISMATCH',
      'PNG claiming image/jpeg must fail MIME_MISMATCH'
    );

    // Extension mismatch (real JPEG claiming .png)
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: jpegBuf,
          declaredMimeType: 'image/jpeg',
          originalFileName: 'wrong.png'
        }),
      'EXTENSION_MISMATCH',
      'JPEG named .png must fail EXTENSION_MISMATCH'
    );

    // Missing declared MIME / missing extension
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: jpegBuf,
          declaredMimeType: '',
          originalFileName: 'cnic.jpg'
        }),
      'MIME_MISMATCH',
      'Missing declared MIME type must be rejected'
    );
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: jpegBuf,
          declaredMimeType: 'image/jpeg',
          originalFileName: ''
        }),
      'EXTENSION_MISMATCH',
      'Missing filename extension must be rejected'
    );

    // 5. Empty and oversized files (> 5 MB)
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: Buffer.alloc(0),
          declaredMimeType: 'image/jpeg',
          originalFileName: 'empty.jpg'
        }),
      'EMPTY_FILE',
      'Empty file must be rejected'
    );
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: Buffer.alloc(IDENTITY_MAX_FILE_SIZE_BYTES + 1, 0xff),
          declaredMimeType: 'image/jpeg',
          originalFileName: 'huge.jpg'
        }),
      'FILE_TOO_LARGE',
      'File over 5 MB must be rejected'
    );

    // 6. Malformed images, dimension limits, and quality rejection
    const truncatedJpeg = jpegBuf.subarray(0, Math.floor(jpegBuf.length / 2));
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: truncatedJpeg,
          declaredMimeType: 'image/jpeg',
          originalFileName: 'truncated.jpg'
        }),
      'MALFORMED_IMAGE',
      'Truncated JPEG must fail decoding'
    );

    const fakePngHeader = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('totally-corrupted-png-body-data-1234567890')
    ]);
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: fakePngHeader,
          declaredMimeType: 'image/png',
          originalFileName: 'corrupt.png'
        }),
      'MALFORMED_IMAGE',
      'PNG magic header with garbage body must fail decoding'
    );

    const tooSmall = await makePatternImage('png', 100, 100);
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: tooSmall,
          declaredMimeType: 'image/png',
          originalFileName: 'tiny.png'
        }),
      'IMAGE_DIMENSIONS_INVALID',
      'Image below minimum 200x200 must be rejected'
    );

    const extremeAspect = await makePatternImage('png', 1600, 200);
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: extremeAspect,
          declaredMimeType: 'image/png',
          originalFileName: 'strip.png'
        }),
      'IMAGE_DIMENSIONS_INVALID',
      'Extreme aspect ratio (> 6:1) must be rejected'
    );

    const blankWhite = await makeSolidImage('png', 400, 300, { r: 255, g: 255, b: 255 });
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: blankWhite,
          declaredMimeType: 'image/png',
          originalFileName: 'white.png'
        }),
      'IMAGE_QUALITY_REJECTED',
      'Blank white image must be rejected'
    );

    const solidBlack = await makeSolidImage('jpeg', 400, 300, { r: 0, g: 0, b: 0 });
    await assertIdentityError(
      () =>
        validateIdentityImage({
          buffer: solidBlack,
          declaredMimeType: 'image/jpeg',
          originalFileName: 'black.jpg'
        }),
      'IMAGE_QUALITY_REJECTED',
      'Solid black image must be rejected'
    );

    // 7. Document kind requirements preservation
    assert.deepEqual(getIdentityDocumentKindRequirement('NATIONAL_ID').required, [
      'DOCUMENT_FRONT',
      'DOCUMENT_BACK',
      'SELFIE'
    ]);
    assert.deepEqual(getIdentityDocumentKindRequirement('PASSPORT').required, [
      'DOCUMENT_DATA_PAGE',
      'SELFIE'
    ]);
    assert.deepEqual(getIdentityDocumentKindRequirement('PASSPORT').optional, [
      'DOCUMENT_BACK'
    ]);
    assert.deepEqual(getIdentityDocumentKindRequirement('DRIVERS_LICENSE').required, [
      'DOCUMENT_FRONT',
      'DOCUMENT_BACK',
      'SELFIE'
    ]);
    assert.equal(validateDocumentKindSet('PASSPORT', ['DOCUMENT_DATA_PAGE', 'SELFIE']).valid, true);
    assert.equal(
      validateDocumentKindSet('PASSPORT', ['DOCUMENT_DATA_PAGE', 'DOCUMENT_BACK', 'SELFIE']).valid,
      true
    );
    assert.equal(validateDocumentKindSet('PASSPORT', ['DOCUMENT_FRONT', 'SELFIE']).valid, false);
    assert.equal(validateDocumentKindSet('NATIONAL_ID', ['DOCUMENT_FRONT', 'SELFIE']).valid, false);
    assert.equal(
      validateDocumentKindSet('DRIVERS_LICENSE', ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']).valid,
      true
    );

    // 8. Random opaque storage keys
    const keySet = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const k = generateIdentityStorageKey();
      assert.ok(isValidIdentityStorageKey(k), `Generated key must be valid: ${k}`);
      assert.equal(keySet.has(k), false, 'Generated storage keys must be unique');
      keySet.add(k);
    }

    // 9. Encryption, decryption, IV randomness, tampering & AAD binding
    const sampleKey = generateIdentityStorageKey();
    const otherKey = generateIdentityStorageKey();
    const env1 = encryptIdentityPayload(jpegBuf, testKeyBuf, sampleKey);
    const env2 = encryptIdentityPayload(jpegBuf, testKeyBuf, sampleKey);
    assert.equal(env1.equals(env2), false, 'Random IV must produce distinct ciphertexts');
    assert.equal(env1.includes(jpegBuf), false, 'Ciphertext must not expose raw plaintext');

    const dec = decryptIdentityPayload(env1, testKeyBuf, sampleKey);
    assert.ok(dec.equals(jpegBuf), 'Decrypted buffer must match original plaintext byte-for-byte');

    // Wrong key
    await assertIdentityError(
      () => decryptIdentityPayload(env1, wrongKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Decrypting with wrong key must fail'
    );
    // Swapped storageKey (AAD binding)
    await assertIdentityError(
      () => decryptIdentityPayload(env1, testKeyBuf, otherKey),
      'DECRYPTION_FAILED',
      'Decrypting with mismatched storageKey AAD must fail'
    );
    // Tampered magic
    const tamperedMagic = Buffer.from(env1);
    tamperedMagic[0] ^= 0xff;
    await assertIdentityError(
      () => decryptIdentityPayload(tamperedMagic, testKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Tampered magic header must fail'
    );
    // Tampered version
    const tamperedVer = Buffer.from(env1);
    tamperedVer[6] = 2;
    await assertIdentityError(
      () => decryptIdentityPayload(tamperedVer, testKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Tampered envelope version must fail'
    );
    // Tampered IV
    const tamperedIv = Buffer.from(env1);
    tamperedIv[10] ^= 0x01;
    await assertIdentityError(
      () => decryptIdentityPayload(tamperedIv, testKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Tampered IV must fail authentication'
    );
    // Tampered auth tag
    const tamperedTag = Buffer.from(env1);
    tamperedTag[25] ^= 0x01;
    await assertIdentityError(
      () => decryptIdentityPayload(tamperedTag, testKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Tampered auth tag must fail authentication'
    );
    // Tampered ciphertext
    const tamperedBody = Buffer.from(env1);
    tamperedBody[tamperedBody.length - 1] ^= 0x01;
    await assertIdentityError(
      () => decryptIdentityPayload(tamperedBody, testKeyBuf, sampleKey),
      'DECRYPTION_FAILED',
      'Tampered ciphertext must fail authentication'
    );

    // 10. Local encrypted storage operations, path traversal, and symlink defense
    const storageRoot = path.join(tmpDir, 'private_storage', 'identity');
    const storage = new LocalEncryptedIdentityStorage({
      baseDir: storageRoot,
      workspaceRoot: tmpDir,
      encryptionKey: testKeyBuf
    });

    const stored = await storage.putEncrypted({ plaintext: pngBuf });
    assert.ok(isValidIdentityStorageKey(stored.storageKey));
    assert.equal(stored.encrypted, true);
    assert.equal(stored.byteSize, pngBuf.byteLength);
    assert.equal(stored.sha256Checksum, computeSha256Hex(pngBuf));
    assert.equal(JSON.stringify(stored).includes(storageRoot), false, 'Stored result must never expose filesystem path');

    const meta = await storage.getObjectMetadata(stored.storageKey);
    assert.equal(meta.exists, true);
    assert.ok((meta.encryptedByteSize ?? 0) > pngBuf.byteLength);
    assert.equal(JSON.stringify(meta).includes(storageRoot), false, 'Metadata must never expose filesystem path');
    assert.equal(await storage.exists(stored.storageKey), true);

    const readBack = await storage.getDecrypted(stored.storageKey);
    assert.ok(readBack.equals(pngBuf));

    // Path traversal & invalid keys rejected everywhere
    for (const badKey of [
      '../secret',
      '..\\secret',
      '/etc/passwd',
      'idv_0123456789abcdef0123456789abcdef/../evil',
      'passport-front.jpg',
      `${stored.storageKey}\0.jpg`,
      ''
    ]) {
      await assertIdentityError(
        () => storage.getDecrypted(badKey),
        'INVALID_STORAGE_KEY',
        `getDecrypted must reject invalid key: ${JSON.stringify(badKey)}`
      );
      await assertIdentityError(
        () => storage.deleteObject(badKey),
        'INVALID_STORAGE_KEY',
        `deleteObject must reject invalid key: ${JSON.stringify(badKey)}`
      );
      await assertIdentityError(
        () => storage.getObjectMetadata(badKey),
        'INVALID_STORAGE_KEY',
        `getObjectMetadata must reject invalid key: ${JSON.stringify(badKey)}`
      );
    }

    // Symlink placed at a valid storage key path pointing outside must be rejected
    const symKey = generateIdentityStorageKey();
    const symShardDir = path.join(storageRoot, symKey.slice(4, 6));
    fs.mkdirSync(symShardDir, { recursive: true });
    const outsideFile = path.join(tmpDir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'do-not-read');
    fs.symlinkSync(outsideFile, path.join(symShardDir, `${symKey}.enc`));
    await assertIdentityError(
      () => storage.getDecrypted(symKey),
      'INVALID_STORAGE_KEY',
      'Reading a symlinked storage object must be rejected'
    );
    await assertIdentityError(
      () => storage.deleteObject(symKey),
      'INVALID_STORAGE_KEY',
      'Deleting a symlinked storage object must be rejected'
    );

    const deleted = await storage.deleteObject(stored.storageKey);
    assert.equal(deleted.deleted, true);
    assert.equal((await storage.deleteObject(stored.storageKey)).deleted, false);
    assert.equal(await storage.exists(stored.storageKey), false);
    await assertIdentityError(
      () => storage.getDecrypted(stored.storageKey),
      'FILE_NOT_FOUND',
      'Deleted file must throw FILE_NOT_FOUND'
    );

    // 11. Atomic write failure cleans up temporary files
    const failStorageRoot = path.join(tmpDir, 'private_storage', 'atomic-fail');
    const failStorage = new LocalEncryptedIdentityStorage({
      baseDir: failStorageRoot,
      workspaceRoot: tmpDir,
      encryptionKey: testKeyBuf,
      hooks: {
        beforeRename: () => {
          throw new Error('simulated disk rename failure');
        }
      }
    });
    const atomicKey = generateIdentityStorageKey();
    await assertIdentityError(
      () => failStorage.putEncrypted({ plaintext: webpBuf, storageKey: atomicKey }),
      'STORAGE_IO_ERROR',
      'Failed atomic rename must surface STORAGE_IO_ERROR'
    );
    assert.equal(
      listAllFilesRecursive(failStorageRoot).length,
      0,
      'Failed atomic write must leave zero orphan temp or final files'
    );

    // 12. Existing database compatibility & rollback when DB metadata insert fails
    const dbMod = await import('../src/server/db.ts');
    const db = await dbMod.getDb();
    const now = '2026-12-24T03:00:00.000Z';

    db.run(
      `INSERT INTO users (
        id, email, password_hash, full_name, role, country,
        email_verified, phone_verified, is_legacy_account, onboarding_status,
        created_at, updated_at
      ) VALUES ('stor-worker-1', 'stor-worker-1@example.com', 'hash', 'Storage Worker', 'USER', 'PK', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING', ?, ?)`,
      [now, now]
    );
    db.run(
      `INSERT INTO identity_verifications (
        id, user_id, status, document_type, legal_full_name, date_of_birth,
        document_country, document_number_hash, document_number_last4,
        created_at, updated_at
      ) VALUES ('iv-stor-1', 'stor-worker-1', 'NOT_STARTED', 'PASSPORT', 'Storage Worker', '1994-05-10', 'PK', ?, '6789', ?, ?)`,
      [crypto.createHash('sha256').update('test-doc-hash').digest('hex'), now, now]
    );

    const storedDocKinds = [
      ['DOCUMENT_FRONT', jpegBuf, 'image/jpeg', 'my-real-secret-front.jpg'],
      ['DOCUMENT_BACK', pngBuf, 'image/png', 'my-real-secret-back.png'],
      ['DOCUMENT_DATA_PAGE', webpBuf, 'image/webp', 'passport-private-scan.webp'],
      ['SELFIE', jpegBuf, 'image/jpeg', 'selfie-private.jpg']
    ] as const;

    const filesBefore = listAllFilesRecursive(storageRoot).length;
    for (const [kind, buf, mime, originalName] of storedDocKinds) {
      const result = await storeIdentityDocumentWithMetadata({
        db,
        storage,
        upload: { buffer: buf, declaredMimeType: mime, originalFileName: originalName },
        verificationId: 'iv-stor-1',
        userId: 'stor-worker-1',
        kind,
        now: new Date(now)
      });

      assert.equal(result.metadata.kind, kind);
      assert.equal(result.metadata.mimeType, mime);
      assert.equal(result.metadata.encrypted, true);
      assert.equal(result.metadata.storageKey.includes('secret'), false);
      assert.equal(result.metadata.storageKey.includes('passport'), false);
      assert.equal(result.metadata.storageKey.includes(storageRoot), false);

      const dbMeta = getIdentityDocumentMetadataByKey(db, result.metadata.storageKey);
      assert.ok(dbMeta);
      assert.equal(dbMeta.byteSize, buf.byteLength);
      assert.equal(dbMeta.sha256Checksum, computeSha256Hex(buf));

      const roundTripped = await storage.getDecrypted(result.metadata.storageKey);
      assert.ok(roundTripped.equals(buf));
    }

    assert.equal(
      listAllFilesRecursive(storageRoot).length,
      filesBefore + storedDocKinds.length
    );

    // Rollback verification: if DB insert fails (FK violation), encrypted file is deleted!
    const filesBeforeRollback = listAllFilesRecursive(storageRoot).length;
    await assert.rejects(
      () =>
        storeIdentityDocumentWithMetadata({
          db,
          storage,
          upload: { buffer: jpegBuf, declaredMimeType: 'image/jpeg', originalFileName: 'rollback.jpg' },
          verificationId: 'nonexistent-verification-id',
          userId: 'stor-worker-1',
          kind: 'SELFIE'
        }),
      /FOREIGN KEY/i,
      'Invalid verificationId must fail DB insert'
    );
    assert.equal(
      listAllFilesRecursive(storageRoot).length,
      filesBeforeRollback,
      'Orphaned encrypted file must be deleted when DB metadata persistence fails'
    );

    // Ensure raw image binaries are NOT stored in SQLite
    const cols = dbMod.queryAll<{ name: string }>(db, `PRAGMA table_info(identity_documents)`);
    assert.equal(cols.some((c) => /blob|data|bytes|image/i.test(c.name)), false);

    console.log('PASS: identityStorage tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
