import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import type { LocalOcrExtractor } from '../src/server/identityVerification.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-ocr-diag-p7f-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

const TEST_JWT_SECRET = 'test-p7f-ocr-diag-jwt-secret-key-2026-ok';
const TEST_HMAC_SECRET = 'test-p7f-ocr-diag-hmac-secret-minimum-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = TEST_JWT_SECRET;

function makeWord(text: string, confidence: number | null, lineIndex: number) {
  return { text, confidence, lineIndex };
}

function makeToken(userId: string, role = 'USER'): string {
  return jwt.sign({ sub: userId, role }, TEST_JWT_SECRET, { expiresIn: '1h' });
}

async function makeDistinctPng(seed: number, width = 440, height = 300): Promise<Buffer> {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const stripe = ((Math.floor((x + seed * 11) / 24) + Math.floor((y + seed * 5) / 24)) % 2) * 100;
      raw[idx] = (x * 200 + seed * 17) % 256;
      raw[idx + 1] = (y * 200 + seed * 29) % 256;
      raw[idx + 2] = (30 + stripe + seed * 13) % 256;
    }
  }
  return sharp(raw, { raw: { width, height, channels } }).png().toBuffer();
}

async function makeSyntheticTextImage(lines: string[]): Promise<Buffer> {
  const width = 1200;
  const height = Math.max(360, 120 + lines.length * 70);
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  ${lines
    .map(
      (line, idx) =>
        `<text x="48" y="${90 + idx * 66}" font-family="DejaVu Sans Mono, monospace" font-size="32" font-weight="700" fill="#111111">${esc(line)}</text>`
    )
    .join('\n')}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function httpGet(
  port: number,
  reqPath: string,
  token?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method: 'GET', path: reqPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json: Record<string, unknown> | null = null;
        try {
          json = JSON.parse(raw);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function runTests() {
  let server: http.Server | null = null;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const capturedLogs: string[] = [];

  try {
    const diagMod = await import('../src/server/ocr/diagnostics.ts');
    const ocrMod = await import('../src/server/localOcr.ts');
    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');
    const apiMod = await import('../src/server/apiRoutes.ts');

    const SECRET_NAME = 'Tariq Mahmood';
    const SECRET_CNIC = '35202-1234567-1';
    const SECRET_CNIC_ALT = '42101-7654321-2';
    const SECRET_DOB = '1991-08-14';
    const SECRET_RAW_OCR = `ISLAMIC REPUBLIC OF PAKISTAN\nName: ${SECRET_NAME}\nIdentity Number: ${SECRET_CNIC}\nDate of Birth: 14.08.1991`;

    // -------------------------------------------------------------------------
    // 1. All 6 OcrSecondaryPassStatus enum values + sanitizer allowlist enforcement
    // -------------------------------------------------------------------------
    {
      for (const status of diagMod.OCR_SECONDARY_PASS_STATUSES) {
        const sanitized = diagMod.sanitizeSideDiagnostics({
          side: 'front',
          status: 'EXTRACTED',
          ocrProfileId: 'pk-national-id-cnic',
          primaryLanguage: 'eng',
          secondaryLanguage: 'urd',
          englishExecuted: true,
          urduExecuted: status !== 'SKIPPED_NO_PROFILE' && status !== 'SKIPPED_LOW_BUDGET',
          secondaryPassStatus: status,
          primaryPass: {
            language: 'eng',
            executed: true,
            durationMs: 1234.6,
            winningPsm: 'AUTO',
            winningRotationAngle: 0,
            rawText: SECRET_RAW_OCR
          },
          secondaryPass:
            status === 'SKIPPED_NO_PROFILE'
              ? null
              : {
                  language: 'urd',
                  executed: status !== 'SKIPPED_LOW_BUDGET',
                  durationMs: status === 'SKIPPED_LOW_BUDGET' ? null : 456,
                  winningPsm: status === 'EXECUTED_MERGED' ? 'SPARSE_TEXT' : null,
                  winningRotationAngle: status === 'EXECUTED_MERGED' ? 90 : null,
                  recognizedUrduMarkers: status === 'EXECUTED_MERGED'
                },
          fieldOutcomes: {
            legalFullName: 'FOUND',
            dateOfBirth: 'LOW_CONFIDENCE',
            issueDate: 'MISSING',
            documentNumber: 'INTRA_SIDE_CONFLICT',
            expiryDate: 'PARSE_REJECTED',
            documentCountry: 'CROSS_SCRIPT_CONFLICT'
          },
          conflictingFields: ['documentNumber', 'documentNumber', 'notAField'],
          lifetimeMarkerDetected: true,
          totalDurationMs: 1690,
          // Attempted PII / sensitive payload injection
          rawText: SECRET_RAW_OCR,
          legalFullName: SECRET_NAME,
          documentNumber: SECRET_CNIC,
          dateOfBirth: SECRET_DOB,
          error: `boom ${SECRET_CNIC}`
        });
        assert.ok(sanitized, `Sanitized side diag should exist for ${status}`);
        assert.equal(sanitized.secondaryPassStatus, status);
        assert.equal(sanitized.primaryPass.durationMs, 1235);
        assert.deepEqual(sanitized.conflictingFields, ['documentNumber']);

        const json = JSON.stringify(sanitized);
        assert.ok(!json.includes(SECRET_NAME), 'Must strip injected name');
        assert.ok(!json.includes(SECRET_CNIC), 'Must strip injected CNIC');
        assert.ok(!json.includes(SECRET_DOB), 'Must strip injected DOB');
        assert.ok(!json.includes('rawText'), 'Must strip rawText key');
        assert.ok(!json.includes('error'), 'Must strip error key');
        assert.ok(!json.includes('notAField'), 'Must strip invalid conflict field');
      }

      // Invalid enum/value hardening
      assert.equal(diagMod.sanitizeOcrLanguageCode('eng;rm -rf'), null);
      assert.equal(diagMod.sanitizeOcrLanguageCode('eng'), 'eng');
      assert.equal(diagMod.sanitizeOcrLanguageCode('eng+urd'), 'eng+urd');
      assert.equal(diagMod.sanitizeOcrProfileId('PK../bad'), 'unknown');
      assert.equal(diagMod.sanitizeOcrProfileId('pk-national-id-cnic'), 'pk-national-id-cnic');
      assert.equal(diagMod.sanitizePsmLabel('INVALID'), null);
      assert.equal(diagMod.sanitizePsmLabel('single_block'), 'SINGLE_BLOCK');
      assert.equal(diagMod.sanitizeRotationAngle(45), null);
      assert.equal(diagMod.sanitizeRotationAngle(180), 180);
      assert.equal(diagMod.sanitizeDurationMs(-10), 0);
      assert.equal(diagMod.sanitizeDurationMs(Number.NaN), null);
      assert.equal(diagMod.sanitizeDurationMs(999_999), 300_000);
      assert.equal(diagMod.sanitizeFieldDiagnosticCode('RAW_VALUE'), 'MISSING');
      assert.equal(diagMod.parseSanitizedOcrDiagnostics('{bad json'), null);

      const corruptedDoc = diagMod.serializeSanitizedOcrDiagnostics({
        ocrProfileId: 'pk-national-id-cnic',
        primaryLanguage: 'eng',
        secondaryLanguage: 'urd',
        englishExecuted: true,
        urduExecuted: false,
        secondaryPassStatus: 'BOGUS_STATUS',
        permanentExpiryAllowed: true,
        lifetimeMarkerDetected: false,
        rawText: SECRET_RAW_OCR,
        documentNumber: SECRET_CNIC,
        fieldOutcomes: { legalFullName: 'LEAKED_VALUE' }
      });
      assert.ok(corruptedDoc);
      assert.ok(!corruptedDoc.includes(SECRET_NAME));
      assert.ok(!corruptedDoc.includes(SECRET_CNIC));
      const reparsed = diagMod.parseSanitizedOcrDiagnostics(corruptedDoc);
      assert.equal(reparsed?.secondaryPassStatus, 'SKIPPED_NO_PROFILE');
      assert.equal(reparsed?.fieldOutcomes.legalFullName, 'MISSING');
    }

    // -------------------------------------------------------------------------
    // 2. All 7 OcrFieldDiagnosticCode values + optional language provenance
    // -------------------------------------------------------------------------
    {
      // FOUND + language provenance
      const foundRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: [
          'ISLAMIC REPUBLIC OF PAKISTAN',
          `Name: ${SECRET_NAME}`,
          `Identity Number: ${SECRET_CNIC}`,
          'Date of Birth: 14.08.1991',
          'Date of Issue: 14.08.2021',
          'Date of Expiry: Lifetime'
        ].join('\n'),
        confidencePercent: 90,
        ocrLines: [
          { text: 'ISLAMIC REPUBLIC OF PAKISTAN', confidence: 92, words: [makeWord('ISLAMIC', 92, 0), makeWord('REPUBLIC', 92, 0), makeWord('OF', 92, 0), makeWord('PAKISTAN', 92, 0)] },
          { text: `Name: ${SECRET_NAME}`, confidence: 90, words: [makeWord('Name:', 90, 1), makeWord('Tariq', 90, 1), makeWord('Mahmood', 90, 1)] },
          { text: `Identity Number: ${SECRET_CNIC}`, confidence: 91, words: [makeWord('Identity', 91, 2), makeWord('Number:', 91, 2), makeWord(SECRET_CNIC, 91, 2)] },
          { text: 'Date of Birth: 14.08.1991', confidence: 88, words: [makeWord('Date', 88, 3), makeWord('of', 88, 3), makeWord('Birth:', 88, 3), makeWord('14.08.1991', 88, 3)] },
          { text: 'Date of Issue: 14.08.2021', confidence: 87, words: [makeWord('Date', 87, 4), makeWord('of', 87, 4), makeWord('Issue:', 87, 4), makeWord('14.08.2021', 87, 4)] },
          { text: 'Date of Expiry: Lifetime', confidence: 89, words: [makeWord('Date', 89, 5), makeWord('of', 89, 5), makeWord('Expiry:', 89, 5), makeWord('Lifetime', 89, 5)] }
        ]
      });
      assert.equal(foundRes.fieldOutcomes?.legalFullName, 'FOUND');
      assert.equal(foundRes.fieldOutcomes?.documentNumber, 'FOUND');
      assert.equal(foundRes.fieldOutcomes?.dateOfBirth, 'FOUND');
      assert.equal(foundRes.fieldOutcomes?.issueDate, 'FOUND');
      assert.equal(foundRes.fieldOutcomes?.expiryDate, 'FOUND');
      assert.equal(foundRes.fieldOutcomes?.documentCountry, 'FOUND');
      assert.equal(foundRes.lifetimeMarkerDetected, true);
      assert.equal(foundRes.fields.permanentDocument, true);
      assert.equal(foundRes.provenance.documentNumber?.language, 'eng');
      assert.equal(foundRes.provenance.legalFullName?.language, 'eng');
      assert.equal(foundRes.provenance.dateOfBirth?.language, 'eng');
      assert.equal(foundRes.provenance.documentCountry?.language, 'eng');

      // MISSING (no labels/values) + UNREADABLE (< 4 alnum chars)
      const unreadableRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: '...',
        confidencePercent: 5
      });
      assert.equal(unreadableRes.isUnreadable, true);
      for (const field of diagMod.OCR_DIAGNOSTIC_FIELD_NAMES) {
        assert.equal(unreadableRes.fieldOutcomes?.[field], 'UNREADABLE');
      }

      const missingRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'back',
        language: 'eng',
        rawText: 'SOME UNRELATED HEADER TEXT ONLY',
        confidencePercent: 80
      });
      assert.equal(missingRes.isUnreadable, false);
      assert.equal(missingRes.fieldOutcomes?.documentNumber, 'MISSING');
      assert.equal(missingRes.fieldOutcomes?.dateOfBirth, 'MISSING');

      // LOW_CONFIDENCE (including lifetime marker below threshold)
      const lowConfRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: [
          'PAKISTAN',
          `Identity Number: ${SECRET_CNIC}`,
          'Date of Birth: 14.08.1991',
          'Date of Expiry: Lifetime'
        ].join('\n'),
        confidencePercent: 85,
        ocrLines: [
          { text: 'PAKISTAN', confidence: 90, words: [makeWord('PAKISTAN', 90, 0)] },
          { text: `Identity Number: ${SECRET_CNIC}`, confidence: 40, words: [makeWord('Identity', 90, 1), makeWord('Number:', 90, 1), makeWord(SECRET_CNIC, 40, 1)] },
          { text: 'Date of Birth: 14.08.1991', confidence: 35, words: [makeWord('Date', 90, 2), makeWord('of', 90, 2), makeWord('Birth:', 90, 2), makeWord('14.08.1991', 35, 2)] },
          { text: 'Date of Expiry: Lifetime', confidence: 30, words: [makeWord('Date', 90, 3), makeWord('of', 90, 3), makeWord('Expiry:', 90, 3), makeWord('Lifetime', 30, 3)] }
        ]
      });
      assert.equal(lowConfRes.fieldOutcomes?.documentNumber, 'LOW_CONFIDENCE');
      assert.equal(lowConfRes.fieldOutcomes?.dateOfBirth, 'LOW_CONFIDENCE');
      assert.equal(lowConfRes.fieldOutcomes?.expiryDate, 'LOW_CONFIDENCE');
      assert.equal(lowConfRes.lifetimeMarkerDetected, true);
      assert.equal(lowConfRes.fields.permanentDocument, undefined);

      // PARSE_REJECTED (labels present with malformed values)
      const rejectedRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: [
          'PAKISTAN',
          'Identity Number: 35202-1234-1',
          'Date of Birth: 99/99/1991',
          'Date of Expiry: unreadable-date'
        ].join('\n'),
        confidencePercent: 88
      });
      assert.equal(rejectedRes.fieldOutcomes?.documentNumber, 'PARSE_REJECTED');
      assert.equal(rejectedRes.fieldOutcomes?.dateOfBirth, 'PARSE_REJECTED');
      assert.equal(rejectedRes.fieldOutcomes?.expiryDate, 'PARSE_REJECTED');

      // INTRA_SIDE_CONFLICT (two different CNICs + expiry vs lifetime on same side)
      const intraConflictRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: [
          'PAKISTAN',
          `Identity Number: ${SECRET_CNIC}`,
          `CNIC: ${SECRET_CNIC_ALT}`,
          'Date of Expiry: 14.08.2031',
          'Date of Expiry: Lifetime'
        ].join('\n'),
        confidencePercent: 90
      });
      assert.equal(intraConflictRes.fieldOutcomes?.documentNumber, 'INTRA_SIDE_CONFLICT');
      assert.equal(intraConflictRes.fieldOutcomes?.expiryDate, 'INTRA_SIDE_CONFLICT');
      assert.equal(intraConflictRes.lifetimeMarkerDetected, true);

      // CROSS_SCRIPT_CONFLICT + language provenance preservation in mergeBilingualSideResults
      const engPass = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'eng',
        rawText: [
          'PAKISTAN',
          `Name: ${SECRET_NAME}`,
          `Identity Number: ${SECRET_CNIC}`,
          'Date of Birth: 14.08.1991'
        ].join('\n'),
        confidencePercent: 90
      });
      const urdPass = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        language: 'urd',
        rawText: [
          'پاکستان',
          'نام: طارق محمود',
          'شناختی کارڈ نمبر: ۴۲۱۰۱-۷۶۵۴۳۲۱-۲',
          'تاریخ پیدائش: ۱۴.۰۸.۱۹۹۱',
          'تاریخ تنسیخ: تاحیات'
        ].join('\n'),
        confidencePercent: 90
      });
      const mergedBi = ocrMod.mergeBilingualSideResults(engPass, urdPass, {
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front'
      });
      assert.equal(mergedBi.fieldOutcomes?.documentNumber, 'CROSS_SCRIPT_CONFLICT');
      assert.equal(mergedBi.fieldOutcomes?.dateOfBirth, 'FOUND');
      assert.equal(mergedBi.fieldOutcomes?.legalFullName, 'FOUND');
      assert.equal(mergedBi.fieldOutcomes?.expiryDate, 'FOUND');
      assert.equal(mergedBi.provenance.legalFullName?.language, 'eng');
      assert.equal(mergedBi.provenance.expiryDate?.language, undefined);
      assert.equal(mergedBi.lifetimeMarkerDetected, true);
      // Confirm cross-script Urdu-only date agrees and retains provenance language
      assert.ok(
        mergedBi.provenance.dateOfBirth?.language === 'eng' ||
          mergedBi.provenance.dateOfBirth?.language === 'urd'
      );
      // Confirm zero raw text in fieldOutcomes or provenance metadata
      assert.ok(!JSON.stringify(mergedBi.fieldOutcomes).includes(SECRET_CNIC));
      assert.ok(!JSON.stringify(mergedBi.fieldOutcomes).includes(SECRET_NAME));

      // Verify language provenance omitted when caller doesn't pass language
      const noLangRes = ocrMod.parseIdentityOcrText({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        side: 'front',
        rawText: `PAKISTAN\nIdentity Number: ${SECRET_CNIC}`,
        confidencePercent: 90
      });
      assert.equal('language' in (noLangRes.provenance.documentNumber ?? {}), false);
    }

    // -------------------------------------------------------------------------
    // 3. Live local Tesseract extractor diagnostics (SKIPPED_NO_PROFILE,
    //    DISCARDED_NO_URDU_MARKERS, SKIPPED_LOW_BUDGET, and zero console leakage)
    // -------------------------------------------------------------------------
    console.log = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.warn = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    console.error = (...a: unknown[]) => capturedLogs.push(a.map(String).join(' '));
    try {
      const enFront = await makeSyntheticTextImage([
        'ISLAMIC REPUBLIC OF PAKISTAN',
        `Name: ${SECRET_NAME}`,
        `Identity Number: ${SECRET_CNIC}`,
        'Date of Birth: 14.08.1991',
        'Date of Expiry: 14.08.2031'
      ]);
      const enBack = await makeSyntheticTextImage([
        'PAKISTAN NATIONAL IDENTITY CARD',
        `Identity Number: ${SECRET_CNIC}`
      ]);

      // 3a. PK + NATIONAL_ID pure English image: eng runs first, then urd runs and merges (never discarded for absent Urdu markers)
      const pkExtractor = ocrMod.createLocalTesseractOcrExtractor({
        jobTimeoutMs: 35_000,
        maxConcurrency: 1
      });
      const pkRes = await pkExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: enFront,
        backImage: enBack
      });
      assert.equal(pkRes.status, 'EXTRACTED');
      assert.ok(pkRes.diagnostics);
      assert.equal(pkRes.diagnostics.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(pkRes.diagnostics.primaryLanguage, 'eng');
      assert.equal(pkRes.diagnostics.secondaryLanguage, 'urd');
      assert.equal(pkRes.diagnostics.englishExecuted, true);
      assert.equal(pkRes.diagnostics.urduExecuted, true);
      assert.equal(pkRes.diagnostics.merged, true);
      assert.equal(pkRes.diagnostics.permanentExpiryAllowed, true);
      assert.equal(pkRes.diagnostics.frontStatus, 'EXTRACTED');
      assert.equal(pkRes.diagnostics.backStatus, 'EXTRACTED');
      assert.equal(
        pkRes.diagnostics.secondaryPassStatus,
        'EXECUTED_MERGED',
        `Expected EXECUTED_MERGED, got: ${pkRes.diagnostics.secondaryPassStatus}`
      );
      assert.ok(
        pkRes.diagnostics.sides.primary?.primaryPass.durationMs !== null &&
          pkRes.diagnostics.sides.primary!.primaryPass.durationMs! >= 0
      );
      assert.equal(pkRes.diagnostics.sides.primary?.primaryPass.winningPsm, 'AUTO');
      assert.equal(pkRes.diagnostics.sides.primary?.primaryPass.winningRotationAngle, 0);
      assert.equal(pkRes.provenance?.documentNumber?.language, 'eng');

      // 3b. Non-PK document: secondary pass is SKIPPED_NO_PROFILE and permanentExpiryAllowed = false
      const genericExtractor = ocrMod.createLocalTesseractOcrExtractor({
        jobTimeoutMs: 25_000,
        maxConcurrency: 1
      });
      const usRes = await genericExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'US',
        frontOrDataPage: enBack
      });
      assert.ok(usRes.diagnostics);
      assert.equal(usRes.diagnostics.ocrProfileId, 'generic-default');
      assert.equal(usRes.diagnostics.englishExecuted, true);
      assert.equal(usRes.diagnostics.urduExecuted, false);
      assert.equal(usRes.diagnostics.secondaryPassStatus, 'SKIPPED_NO_PROFILE');
      assert.equal(usRes.diagnostics.permanentExpiryAllowed, false);

      // 3c. SKIPPED_LOW_BUDGET when secondary Urdu budget is below minimum pass floor (1000 ms)
      const tightExtractor = ocrMod.createLocalTesseractOcrExtractor({
        englishTimeoutMs: 15_000,
        urduTimeoutMs: 500,
        maxConcurrency: 1
      });
      const tightRes = await tightExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: enFront
      });
      assert.ok(tightRes.diagnostics);
      assert.equal(tightRes.diagnostics.englishExecuted, true);
      assert.equal(tightRes.diagnostics.urduExecuted, false);
      assert.equal(tightRes.diagnostics.secondaryPassStatus, 'SKIPPED_LOW_BUDGET');

      // 3d. Invalid buffer returns sanitized UNREADABLE diagnostics without crashing
      const badBufRes = await pkExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: Buffer.alloc(0)
      });
      assert.equal(badBufRes.status, 'UNREADABLE');
      assert.equal(badBufRes.diagnostics?.fieldOutcomes.documentNumber, 'UNREADABLE');

      // 3e. Confirm zero raw OCR text or PII leaked into console logs or diagnostics JSON
      const joinedLogs = capturedLogs.join('\n');
      assert.ok(!joinedLogs.includes(SECRET_NAME), 'Logs must not contain name');
      assert.ok(!joinedLogs.includes(SECRET_CNIC), 'Logs must not contain CNIC');
      assert.ok(!joinedLogs.includes('14.08.1991'), 'Logs must not contain DOB');
      const pkDiagJson = JSON.stringify(pkRes.diagnostics);
      assert.ok(!pkDiagJson.includes(SECRET_NAME), 'Diagnostics JSON must not contain name');
      assert.ok(!pkDiagJson.includes(SECRET_CNIC), 'Diagnostics JSON must not contain CNIC');
      assert.ok(!pkDiagJson.includes(SECRET_DOB), 'Diagnostics JSON must not contain DOB');
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }

    // -------------------------------------------------------------------------
    // 4. Persistence, PII stripping on DB write, owner-scoped API access,
    //    and unchanged approval/rejection behavior
    // -------------------------------------------------------------------------
    {
      const db = await dbMod.getDb();
      const storage = storageMod.createLocalEncryptedIdentityStorage({
        baseDir: path.join(tmpDir, 'private_storage', 'identity_documents'),
        encryptionKey: TEST_ENC_KEY
      });
      const fixedNow = new Date('2026-12-30T10:00:00.000Z');
      const nowIso = fixedNow.toISOString();
      const deadlineIso = '2027-01-29T10:00:00.000Z';

      const seedWorker = (id: string) => {
        db.run(
          `INSERT INTO users (
            id, email, password_hash, full_name, role, country,
            email_verified, phone_verified, is_legacy_account,
            registration_fee_status, registration_fee_mode,
            registration_fee_paid_at, onboarding_deadline_at,
            identity_verification_status, created_at, updated_at
          ) VALUES (?, ?, 'hash', 'Test Worker', 'USER', 'PK', 1, 1, 0, 'PAID', 'LIVE', ?, ?, 'NOT_STARTED', ?, ?)`,
          [id, `${id}@example.test`, nowIso, deadlineIso, nowIso, nowIso]
        );
      };
      seedWorker('diag-worker-a');
      seedWorker('diag-worker-b');

      // Extractor that returns valid PK CNIC result PLUS intentionally injected PII in diagnostics
      const injectedOcrExtractor: LocalOcrExtractor = {
        engineName: 'tesseract.js-local',
        async extract() {
          const pollutedDiag = {
            schemaVersion: 1 as const,
            ocrProfileId: 'pk-national-id-cnic',
            primaryLanguage: 'eng',
            secondaryLanguage: 'urd',
            englishExecuted: true,
            urduExecuted: true,
            secondaryPassStatus: 'EXECUTED_MERGED' as const,
            permanentExpiryAllowed: true,
            lifetimeMarkerDetected: true,
            frontStatus: 'EXTRACTED' as const,
            backStatus: 'EXTRACTED' as const,
            conflictingFields: [],
            fieldOutcomes: {
              legalFullName: 'FOUND' as const,
              dateOfBirth: 'FOUND' as const,
              issueDate: 'MISSING' as const,
              documentNumber: 'FOUND' as const,
              expiryDate: 'FOUND' as const,
              documentCountry: 'FOUND' as const
            },
            sides: {
              primary: {
                side: 'front' as const,
                status: 'EXTRACTED' as const,
                ocrProfileId: 'pk-national-id-cnic',
                primaryLanguage: 'eng',
                secondaryLanguage: 'urd',
                englishExecuted: true,
                urduExecuted: true,
                secondaryPassStatus: 'EXECUTED_MERGED' as const,
                primaryPass: {
                  language: 'eng',
                  executed: true,
                  durationMs: 410,
                  winningPsm: 'AUTO',
                  winningRotationAngle: 0
                },
                secondaryPass: {
                  language: 'urd',
                  executed: true,
                  durationMs: 520,
                  winningPsm: 'AUTO',
                  winningRotationAngle: 0,
                  recognizedUrduMarkers: true
                },
                fieldOutcomes: {
                  legalFullName: 'FOUND' as const,
                  dateOfBirth: 'FOUND' as const,
                  issueDate: 'MISSING' as const,
                  documentNumber: 'FOUND' as const,
                  expiryDate: 'FOUND' as const,
                  documentCountry: 'FOUND' as const
                },
                conflictingFields: [],
                lifetimeMarkerDetected: true,
                totalDurationMs: 930
              }
            },
            // Extra unauthorized PII properties that must NEVER reach SQLite or API
            rawText: SECRET_RAW_OCR,
            legalFullName: SECRET_NAME,
            documentNumber: SECRET_CNIC
          };
          return {
            status: 'EXTRACTED',
            engine: 'tesseract.js-local',
            fields: {
              legalFullName: SECRET_NAME,
              dateOfBirth: SECRET_DOB,
              documentNumber: SECRET_CNIC,
              expiryDate: null,
              permanentDocument: true,
              documentCountry: 'PK',
              ocrProfileId: 'pk-national-id-cnic',
              confidence: 0.92
            },
            provenance: {
              legalFullName: { value: SECRET_NAME, source: 'labeled_text', confidence: 0.9, side: 'front', language: 'eng' },
              dateOfBirth: { value: SECRET_DOB, source: 'labeled_text', confidence: 0.9, side: 'front', language: 'urd' },
              documentNumber: { value: SECRET_CNIC, source: 'country_pattern', confidence: 0.94, side: 'front', language: 'eng' },
              documentCountry: { value: 'PK', source: 'country_pattern', confidence: 0.95, side: 'front', language: 'eng' }
            },
            sides: {
              primary: {
                side: 'front',
                status: 'EXTRACTED',
                result: {
                  fields: {
                    legalFullName: SECRET_NAME,
                    dateOfBirth: SECRET_DOB,
                    documentNumber: SECRET_CNIC,
                    expiryDate: null,
                    documentCountry: 'PK',
                    confidence: 0.92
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
                    documentNumber: SECRET_CNIC,
                    expiryDate: null,
                    documentCountry: 'PK',
                    confidence: 0.91
                  },
                  ocrProfileId: 'pk-national-id-cnic',
                  isUnreadable: false
                }
              }
            },
            diagnostics: pollutedDiag as unknown as import('../src/server/ocr/types.ts').OcrDocumentDiagnostics
          };
        }
      };

      const frontPng = await makeDistinctPng(1);
      const backPng = await makeDistinctPng(2);
      const selfiePng = await makeDistinctPng(3);

      const submitRes = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: 'diag-worker-a',
        metadataInput: {
          documentType: 'NATIONAL_ID',
          legalFullName: SECRET_NAME,
          dateOfBirth: SECRET_DOB,
          documentCountry: 'PK',
          documentNumber: SECRET_CNIC
        },
        uploadedFiles: [
          { fieldName: 'DOCUMENT_FRONT', originalFileName: 'front.png', declaredMimeType: 'image/png', buffer: frontPng },
          { fieldName: 'DOCUMENT_BACK', originalFileName: 'back.png', declaredMimeType: 'image/png', buffer: backPng },
          { fieldName: 'SELFIE', originalFileName: 'selfie.png', declaredMimeType: 'image/png', buffer: selfiePng }
        ],
        deps: { storage, hmacSecret: TEST_HMAC_SECRET, ocrExtractor: injectedOcrExtractor, now: () => fixedNow }
      });
      assert.equal(submitRes.ok, true);
      if (!submitRes.ok) throw new Error('Expected submitRes ok');
      // Approval logic unchanged: all required local checks PASS => APPROVED
      assert.equal(submitRes.data.status, 'APPROVED');
      assert.equal(
        submitRes.data.checks.find((c) => c.check === 'DOCUMENT_EXPIRY_CHECK')?.outcome,
        'PASS'
      );
      assert.equal(
        submitRes.data.checks.find((c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome,
        'PASS'
      );

      // Verify persisted JSON contains zero PII or injected keys
      const dbRows = dbMod.queryAll<{ user_id: string; diagnostics_json: string }>(
        db,
        `SELECT user_id, diagnostics_json FROM identity_verification_ocr_diagnostics`
      );
      assert.equal(dbRows.length, 1);
      assert.equal(dbRows[0].user_id, 'diag-worker-a');
      assert.ok(!dbRows[0].diagnostics_json.includes(SECRET_NAME), 'DB JSON must not contain name');
      assert.ok(!dbRows[0].diagnostics_json.includes(SECRET_CNIC), 'DB JSON must not contain CNIC');
      assert.ok(!dbRows[0].diagnostics_json.includes(SECRET_DOB), 'DB JSON must not contain DOB');
      assert.ok(!dbRows[0].diagnostics_json.includes('rawText'), 'DB JSON must not contain rawText');

      // Verify owner-scoped HTTP route
      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      app.use(
        '/api',
        apiMod.createApiRouter({
          identityVerificationDeps: {
            storage,
            hmacSecret: TEST_HMAC_SECRET,
            ocrExtractor: injectedOcrExtractor,
            now: () => fixedNow
          }
        })
      );
      server = http.createServer(app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;

      const unauth = await httpGet(port, '/api/auth/identity/ocr-diagnostics');
      assert.equal(unauth.status, 401);

      const workerA = await httpGet(port, '/api/auth/identity/ocr-diagnostics', makeToken('diag-worker-a'));
      assert.equal(workerA.status, 200);
      assert.equal(workerA.headers['cache-control'], 'no-store');
      const aEntries = (workerA.json?.entries ?? []) as Array<Record<string, unknown>>;
      assert.equal(aEntries.length, 1);
      const aDiag = aEntries[0].diagnostics as Record<string, unknown>;
      assert.equal(aDiag.ocrProfileId, 'pk-national-id-cnic');
      assert.equal(aDiag.secondaryPassStatus, 'EXECUTED_MERGED');
      assert.equal(aDiag.permanentExpiryAllowed, true);
      assert.equal(aDiag.lifetimeMarkerDetected, true);
      assert.ok(!JSON.stringify(workerA.json).includes(SECRET_CNIC));
      assert.ok(!JSON.stringify(workerA.json).includes(SECRET_NAME));

      const workerB = await httpGet(port, '/api/auth/identity/ocr-diagnostics', makeToken('diag-worker-b'));
      assert.equal(workerB.status, 200);
      assert.deepEqual(workerB.json?.entries, []);

      // Verify cascade cleanup when user is deleted
      db.run('PRAGMA foreign_keys = ON');
      db.run(`DELETE FROM users WHERE id = 'diag-worker-a'`);
      const afterDelete = dbMod.queryAll(
        db,
        `SELECT id FROM identity_verification_ocr_diagnostics WHERE user_id = 'diag-worker-a'`
      );
      assert.equal(afterDelete.length, 0);
    }

    console.log('ALL PHASE 7F OCR DIAGNOSTICS TESTS PASSED');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
