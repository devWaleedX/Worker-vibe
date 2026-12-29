import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { IdentityDocumentType } from '../src/shared/types.ts';
import type { LocalOcrExtractor, LocalOcrResult } from '../src/server/identityVerification.ts';
import type {
  GlobalOcrExtractRequest,
  NormalizedIdentityOcrResult,
  OcrMrzFormat,
  OcrSideExtractionResult
} from '../src/server/ocr/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-p6d-pairing-gate-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

const TEST_HMAC_SECRET = 'test-p6d-pairing-gate-hmac-secret-min-32-chars';
const TEST_ENC_KEY = crypto.randomBytes(32);
process.env.JWT_ACCESS_SECRET = 'test-p6d-pairing-gate-jwt-secret-2026-ok';
process.env.NODE_ENV = 'test';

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
  const width = 920;
  const lineHeight = 56;
  const height = Math.max(260, 80 + lines.length * lineHeight);
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="48" y="${78 + idx * lineHeight}" font-family="DejaVu Sans, Arial, sans-serif" font-size="30" font-weight="600" fill="#111111">${esc(line)}</text>`
    )
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#FFFFFF"/>
    ${textEls}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function makeSideResult(params: {
  side: 'front' | 'data_page' | 'back';
  fields: Partial<NormalizedIdentityOcrResult['fields']>;
  mrzStatus?: 'VALID' | 'INVALID' | 'NOT_FOUND';
  detectedMrzFormat?: OcrMrzFormat | null;
  status?: OcrSideExtractionResult['status'];
  isUnreadable?: boolean;
  reason?: string;
}): OcrSideExtractionResult {
  const status = params.status ?? 'EXTRACTED';
  if (status !== 'EXTRACTED') {
    return {
      side: params.side,
      status,
      result: null,
      reason: params.reason ?? `Side ${params.side} ${status.toLowerCase()}.`
    };
  }
  return {
    side: params.side,
    status: 'EXTRACTED',
    result: {
      fields: {
        legalFullName: null,
        dateOfBirth: null,
        documentNumber: null,
        expiryDate: null,
        documentCountry: null,
        confidence: null,
        ...params.fields
      },
      provenance: {},
      mrzStatus: params.mrzStatus ?? 'NOT_FOUND',
      detectedMrzFormat: params.detectedMrzFormat ?? null,
      isUnreadable: params.isUnreadable ?? false
    }
  };
}

function makeStubExtractor(result: LocalOcrResult): LocalOcrExtractor {
  return {
    engineName: 'spy-p6d',
    async extract(_req: GlobalOcrExtractRequest): Promise<LocalOcrResult> {
      return result;
    }
  };
}

async function runTests() {
  const origLog = console.log;
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;
  const capturedLogs: string[] = [];
  const capture = (...args: unknown[]) => {
    capturedLogs.push(args.map((a) => String(a)).join(' '));
  };
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    console.log = capture;
    console.info = capture;
    console.warn = capture;
    console.error = capture;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Unexpected external network fetch during local identity tests');
    }) as typeof fetch;

    const dbMod = await import('../src/server/db.ts');
    const storageMod = await import('../src/server/identityStorage.ts');
    const idvMod = await import('../src/server/identityVerification.ts');

    const db = await dbMod.getDb();
    const storage = new storageMod.LocalEncryptedIdentityStorage({
      workspaceRoot: tmpDir,
      encryptionKey: TEST_ENC_KEY
    });
    const fixedNow = new Date('2026-12-29T01:30:00.000Z');
    const paidAt = '2026-12-20T12:00:00.000Z';
    const deadlineAt = '2027-01-19T12:00:00.000Z';

    const seedWorker = (
      id: string,
      opts: { feeStatus?: string; feeMode?: string } = {}
    ) => {
      const feeStatus = opts.feeStatus ?? 'PAID';
      const feeMode = opts.feeMode ?? 'LIVE';
      const isLivePaid = feeStatus === 'PAID' && feeMode === 'LIVE';
      db.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account,
          registration_fee_status, registration_fee_mode,
          registration_fee_paid_at, onboarding_deadline_at,
          identity_verification_status, created_at, updated_at
        ) VALUES (?, ?, 'hash', 'Worker', 'USER', 'PK', 1, 1, 0, ?, ?, ?, ?, 'NOT_STARTED', ?, ?)`,
        [
          id,
          `${id}@example.test`,
          feeStatus,
          feeMode,
          isLivePaid ? paidAt : null,
          isLivePaid ? deadlineAt : null,
          paidAt,
          paidAt
        ]
      );
    };

    const frontImg = await makeDistinctPng(1);
    const backImg = await makeDistinctPng(2);
    const selfieImg = await makeDistinctPng(3);

    const allApiResponses: unknown[] = [];

    const submitWith = async (params: {
      userId: string;
      documentType?: IdentityDocumentType;
      documentNumber: string;
      legalFullName?: string;
      dateOfBirth?: string;
      documentCountry?: string;
      includeBack?: boolean;
      extractor: LocalOcrExtractor;
      env?: Record<string, string | undefined>;
    }) => {
      const docType = params.documentType ?? 'NATIONAL_ID';
      const files = [
        {
          fieldName: docType === 'PASSPORT' ? 'DOCUMENT_DATA_PAGE' : 'DOCUMENT_FRONT',
          originalFileName: 'primary.png',
          declaredMimeType: 'image/png',
          buffer: frontImg
        },
        ...(params.includeBack === false
          ? []
          : [
              {
                fieldName: 'DOCUMENT_BACK',
                originalFileName: 'back.png',
                declaredMimeType: 'image/png',
                buffer: backImg
              }
            ]),
        {
          fieldName: 'SELFIE',
          originalFileName: 'selfie.png',
          declaredMimeType: 'image/png',
          buffer: selfieImg
        }
      ];
      const res = await idvMod.submitWorkerIdentityVerification({
        db,
        userId: params.userId,
        metadataInput: {
          documentType: docType,
          legalFullName: params.legalFullName ?? 'Amina Tariq',
          dateOfBirth: params.dateOfBirth ?? '1994-03-15',
          documentCountry: params.documentCountry ?? 'PK',
          documentNumber: params.documentNumber
        },
        uploadedFiles: files,
        deps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          ocrExtractor: params.extractor,
          env: params.env,
          now: () => fixedNow
        }
      });
      allApiResponses.push(res);
      return res;
    };

    const getCheck = (
      res: Awaited<ReturnType<typeof submitWith>>,
      name: string
    ) => {
      assert.equal(res.ok, true, `Expected ok response for ${name}`);
      return res.ok ? res.data.checks.find((c) => c.check === name) : undefined;
    };

    // Confirm DOCUMENT_IMAGE_PAIRING_CHECK is part of REQUIRED_LOCAL_IDENTITY_CHECKS
    assert.ok(idvMod.REQUIRED_LOCAL_IDENTITY_CHECKS.includes('DOCUMENT_IMAGE_PAIRING_CHECK'));

    // =========================================================================
    // 1. Matching CNIC front/back -> STRONG_MATCH -> PASS -> APPROVED
    // =========================================================================
    seedWorker('w-p6d-match');
    const matchFront = {
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-03-15',
      documentNumber: '42101-1000001-1',
      expiryDate: '2032-03-15',
      documentCountry: 'PK',
      nationality: 'PK',
      sex: 'F' as const,
      confidence: 0.93
    };
    const matchRes = await submitWith({
      userId: 'w-p6d-match',
      documentNumber: '42101-1000001-1',
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: matchFront,
        sides: {
          primary: makeSideResult({ side: 'front', fields: matchFront }),
          back: makeSideResult({
            side: 'back',
            fields: {
              documentNumber: '4210110000011',
              dateOfBirth: '1994-03-15',
              expiryDate: '2032-03-15',
              documentCountry: 'PK',
              nationality: 'PK',
              sex: 'F',
              confidence: 0.9
            }
          })
        }
      })
    });
    assert.equal(matchRes.ok, true);
    if (matchRes.ok) {
      assert.equal(matchRes.data.status, 'APPROVED');
      assert.equal(getCheck(matchRes, 'DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome, 'PASS');
      assert.equal(getCheck(matchRes, 'LOCAL_OCR_EXTRACTION')?.outcome, 'PASS');
      assert.equal(getCheck(matchRes, 'DOCUMENT_EXPIRY_CHECK')?.outcome, 'PASS');
      assert.equal(getCheck(matchRes, 'EXTRACTED_DETAILS_COMPARISON')?.outcome, 'PASS');
      for (const paid of idvMod.PAID_PROVIDER_CHECK_NAMES) {
        assert.equal(getCheck(matchRes, paid)?.outcome, 'PROVIDER_NOT_CONFIGURED');
      }
      assert.match(matchRes.data.decisionReason, /authenticity/i);
    }

    // =========================================================================
    // 2. Different complete document numbers (other checks PASS) -> FAIL -> RESUBMISSION_REQUIRED
    // =========================================================================
    seedWorker('w-p6d-diff-num');
    const diffNumFront = {
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-03-15',
      documentNumber: '42101-1000002-1',
      expiryDate: '2032-03-15',
      documentCountry: 'PK',
      confidence: 0.94
    };
    const diffNumRes = await submitWith({
      userId: 'w-p6d-diff-num',
      documentNumber: '42101-1000002-1',
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: diffNumFront,
        sides: {
          primary: makeSideResult({ side: 'front', fields: diffNumFront }),
          back: makeSideResult({
            side: 'back',
            fields: {
              documentNumber: '35202-9876543-9',
              confidence: 0.92
            }
          })
        }
      })
    });
    assert.equal(diffNumRes.ok, true);
    if (diffNumRes.ok) {
      assert.equal(diffNumRes.data.status, 'RESUBMISSION_REQUIRED');
      // All other local checks PASSED, proving pairing check alone gates approval!
      assert.equal(getCheck(diffNumRes, 'LOCAL_OCR_EXTRACTION')?.outcome, 'PASS');
      assert.equal(getCheck(diffNumRes, 'DOCUMENT_EXPIRY_CHECK')?.outcome, 'PASS');
      assert.equal(getCheck(diffNumRes, 'EXTRACTED_DETAILS_COMPARISON')?.outcome, 'PASS');
      assert.equal(getCheck(diffNumRes, 'IMAGE_QUALITY_VALIDATION')?.outcome, 'PASS');
      const pair = getCheck(diffNumRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'FAIL');
      assert.equal(pair?.severity, 'BLOCKING');
      assert.match(pair?.reason ?? '', /document number/i);
    }

    // =========================================================================
    // 3. Same last four digits but different complete document numbers -> FAIL -> RESUBMISSION_REQUIRED
    // =========================================================================
    seedWorker('w-p6d-same-last4');
    const sameLast4Front = {
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-03-15',
      documentNumber: '42101-1114321-2',
      expiryDate: '2032-03-15',
      documentCountry: 'PK',
      confidence: 0.94
    };
    const sameLast4Res = await submitWith({
      userId: 'w-p6d-same-last4',
      documentNumber: '42101-1114321-2',
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: sameLast4Front,
        sides: {
          primary: makeSideResult({ side: 'front', fields: sameLast4Front }),
          back: makeSideResult({
            side: 'back',
            fields: {
              documentNumber: '35202-9994321-2',
              confidence: 0.92
            }
          })
        }
      })
    });
    assert.equal(sameLast4Res.ok, true);
    if (sameLast4Res.ok) {
      assert.equal(sameLast4Res.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(sameLast4Res, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'FAIL');
      assert.equal(pair?.severity, 'BLOCKING');
      assert.match(pair?.reason ?? '', /document number/i);
    }

    // =========================================================================
    // 4. Conflicting DOB, expiry, country, nationality, or sex -> FAIL -> RESUBMISSION_REQUIRED
    // =========================================================================
    const conflictCases: Array<{
      id: string;
      docNum: string;
      frontExtra: Partial<NormalizedIdentityOcrResult['fields']>;
      backExtra: Partial<NormalizedIdentityOcrResult['fields']>;
      expectRegex: RegExp;
    }> = [
      {
        id: 'w-p6d-conf-dob',
        docNum: '42101-2000001-1',
        frontExtra: { dateOfBirth: '1994-03-15' },
        backExtra: { dateOfBirth: '1991-09-20' },
        expectRegex: /date of birth/i
      },
      {
        id: 'w-p6d-conf-exp',
        docNum: '42101-2000002-1',
        frontExtra: { expiryDate: '2032-03-15' },
        backExtra: { expiryDate: '2034-07-01' },
        expectRegex: /expiry date/i
      },
      {
        id: 'w-p6d-conf-country',
        docNum: '42101-2000003-1',
        frontExtra: { documentCountry: 'PK' },
        backExtra: { documentCountry: 'US' },
        expectRegex: /issuing country/i
      },
      {
        id: 'w-p6d-conf-nat',
        docNum: '42101-2000004-1',
        frontExtra: { nationality: 'PK' },
        backExtra: { nationality: 'GB' },
        expectRegex: /nationality/i
      },
      {
        id: 'w-p6d-conf-sex',
        docNum: '42101-2000005-1',
        frontExtra: { sex: 'F' },
        backExtra: { sex: 'M' },
        expectRegex: /sex marker/i
      }
    ];
    for (const c of conflictCases) {
      seedWorker(c.id);
      const pFields = {
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentNumber: c.docNum,
        expiryDate: '2032-03-15',
        documentCountry: 'PK',
        confidence: 0.93,
        ...c.frontExtra
      };
      const r = await submitWith({
        userId: c.id,
        documentNumber: c.docNum,
        extractor: makeStubExtractor({
          status: 'EXTRACTED',
          engine: 'spy-p6d',
          fields: pFields,
          sides: {
            primary: makeSideResult({ side: 'front', fields: pFields }),
            back: makeSideResult({
              side: 'back',
              fields: { documentNumber: c.docNum, confidence: 0.91, ...c.backExtra }
            })
          }
        })
      });
      assert.equal(r.ok, true);
      if (r.ok) {
        assert.equal(r.data.status, 'RESUBMISSION_REQUIRED', `${c.id} must not approve`);
        const pair = getCheck(r, 'DOCUMENT_IMAGE_PAIRING_CHECK');
        assert.equal(pair?.outcome, 'FAIL', `${c.id} must fail pairing check`);
        assert.equal(pair?.severity, 'BLOCKING');
        assert.match(pair?.reason ?? '', c.expectRegex);
      }
    }

    // =========================================================================
    // 5. Matching name only -> INCONCLUSIVE -> never approved
    // =========================================================================
    seedWorker('w-p6d-name-only');
    const nameOnlyFront = {
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-03-15',
      documentNumber: '42101-3000001-1',
      expiryDate: '2032-03-15',
      documentCountry: 'PK',
      confidence: 0.93
    };
    const nameOnlyRes = await submitWith({
      userId: 'w-p6d-name-only',
      documentNumber: '42101-3000001-1',
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: nameOnlyFront,
        sides: {
          primary: makeSideResult({ side: 'front', fields: nameOnlyFront }),
          back: makeSideResult({
            side: 'back',
            fields: {
              legalFullName: 'Amina Tariq',
              confidence: 0.95
            }
          })
        }
      })
    });
    assert.equal(nameOnlyRes.ok, true);
    if (nameOnlyRes.ok) {
      assert.equal(nameOnlyRes.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(nameOnlyRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'INCONCLUSIVE');
      assert.equal(pair?.severity, 'ADVISORY');
      assert.match(pair?.reason ?? '', /names/i);
    }

    // =========================================================================
    // 6. Missing required back image (NATIONAL_ID & DRIVERS_LICENSE) -> fail closed
    // =========================================================================
    for (const docType of ['NATIONAL_ID', 'DRIVERS_LICENSE'] as const) {
      const uid = `w-p6d-noback-${docType.toLowerCase()}`;
      seedWorker(uid);
      const docNum = docType === 'NATIONAL_ID' ? '42101-4000001-1' : 'DL-4000001';
      const checks = await idvMod.runAutomatedIdentityChecks({
        db,
        userId: uid,
        documentType: docType,
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumberHash: idvMod.hashDocumentNumber(
          TEST_HMAC_SECRET,
          'PK',
          docType,
          idvMod.normalizeDocumentNumber(docType, docNum)
        ),
        documentNumberLast4: docNum.slice(-4),
        hmacSecret: TEST_HMAC_SECRET,
        documents: [
          { kind: 'DOCUMENT_FRONT', mimeType: 'image/png', buffer: frontImg },
          { kind: 'SELFIE', mimeType: 'image/png', buffer: selfieImg }
        ],
        deps: {
          storage,
          hmacSecret: TEST_HMAC_SECRET,
          now: () => fixedNow,
          ocrExtractor: makeStubExtractor({
            status: 'EXTRACTED',
            engine: 'spy-p6d',
            fields: {
              legalFullName: 'Amina Tariq',
              dateOfBirth: '1994-03-15',
              documentNumber: docNum,
              expiryDate: '2032-03-15',
              documentCountry: 'PK',
              confidence: 0.93
            }
          })
        }
      });
      const pair = checks.find((c) => c.check === 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'FAIL', `${docType} missing back must fail closed`);
      assert.equal(pair?.severity, 'BLOCKING');
      assert.equal(
        idvMod.evaluateIdentityDecision({ checks, nextResubmissionCount: 0 }).decision,
        'RESUBMISSION_REQUIRED'
      );
    }

    // =========================================================================
    // 7. Unreadable required back image -> INCONCLUSIVE -> never approved
    // =========================================================================
    seedWorker('w-p6d-unreadable-back');
    const unreadableBackRes = await submitWith({
      userId: 'w-p6d-unreadable-back',
      documentNumber: '42101-4000009-1',
      extractor: makeStubExtractor({
        status: 'UNREADABLE',
        reason: 'Back document image could not be read clearly.',
        sides: {
          primary: makeSideResult({ side: 'front', fields: nameOnlyFront }),
          back: makeSideResult({
            side: 'back',
            fields: {},
            status: 'UNREADABLE',
            reason: 'Noise/blur.'
          })
        }
      })
    });
    assert.equal(unreadableBackRes.ok, true);
    if (unreadableBackRes.ok) {
      assert.equal(unreadableBackRes.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(unreadableBackRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'INCONCLUSIVE');
      assert.match(pair?.reason ?? '', /back/i);
    }

    // =========================================================================
    // 8. Missing independent sides (merged-only OCR result) -> INCONCLUSIVE, never approved
    // =========================================================================
    seedWorker('w-p6d-merged-only');
    const mergedOnlyRes = await submitWith({
      userId: 'w-p6d-merged-only',
      documentNumber: '42101-4000010-1',
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-merged-only',
        fields: {
          legalFullName: 'Amina Tariq',
          dateOfBirth: '1994-03-15',
          documentNumber: '42101-4000010-1',
          expiryDate: '2032-03-15',
          documentCountry: 'PK',
          confidence: 0.99
        }
      })
    });
    assert.equal(mergedOnlyRes.ok, true);
    if (mergedOnlyRes.ok) {
      assert.equal(mergedOnlyRes.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(mergedOnlyRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'INCONCLUSIVE');
      assert.match(pair?.reason ?? '', /independent primary and back/i);
    }

    // Unit guard: INCONCLUSIVE pairing check alone prevents approval even if every other required check PASSes
    const inconclusiveDecision = idvMod.evaluateIdentityDecision({
      checks: [
        { check: 'DOCUMENT_TYPE_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'REQUIRED_IMAGES_PRESENT', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'IMAGE_QUALITY_VALIDATION', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'DUPLICATE_CNIC_REGISTRY_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'EXISTING_ACCOUNT_DUPLICATE_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'LOCAL_OCR_EXTRACTION', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'DOCUMENT_EXPIRY_CHECK', outcome: 'PASS', severity: 'BLOCKING', reason: 'ok' },
        { check: 'EXTRACTED_DETAILS_COMPARISON', outcome: 'PASS', severity: 'ADVISORY', reason: 'ok' },
        { check: 'DOCUMENT_IMAGE_PAIRING_CHECK', outcome: 'INCONCLUSIVE', severity: 'ADVISORY', reason: 'Pairing inconclusive.' },
        ...idvMod.PAID_PROVIDER_CHECK_NAMES.map((check) => ({
          check,
          outcome: 'PROVIDER_NOT_CONFIGURED' as const,
          severity: 'ADVISORY' as const,
          reason: 'off'
        }))
      ],
      nextResubmissionCount: 0
    });
    assert.equal(inconclusiveDecision.decision, 'RESUBMISSION_REQUIRED');

    // =========================================================================
    // 9. Passport without optional back page -> APPROVED when all other checks pass
    // =========================================================================
    seedWorker('w-p6d-passport-single');
    const passportFields = {
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-03-15',
      documentNumber: 'PP1000001',
      expiryDate: '2032-03-15',
      documentCountry: 'PK',
      nationality: 'PK',
      sex: 'F' as const,
      detectedMrzFormat: 'TD3' as const,
      mrzStatus: 'VALID' as const,
      confidence: 0.94
    };
    const passportSingleRes = await submitWith({
      userId: 'w-p6d-passport-single',
      documentType: 'PASSPORT',
      documentNumber: 'PP1000001',
      includeBack: false,
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: passportFields,
        sides: {
          primary: makeSideResult({
            side: 'data_page',
            fields: passportFields,
            mrzStatus: 'VALID',
            detectedMrzFormat: 'TD3'
          })
        }
      })
    });
    assert.equal(passportSingleRes.ok, true);
    if (passportSingleRes.ok) {
      assert.equal(passportSingleRes.data.status, 'APPROVED');
      const pair = getCheck(passportSingleRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'PASS');
      assert.match(pair?.reason ?? '', /optional/i);
      assert.match(pair?.reason ?? '', /no back-side comparison was performed/i);
    }

    // =========================================================================
    // 10. Conflicting optional Passport back page -> FAIL -> RESUBMISSION_REQUIRED
    // =========================================================================
    seedWorker('w-p6d-passport-conflict');
    const passportConflictRes = await submitWith({
      userId: 'w-p6d-passport-conflict',
      documentType: 'PASSPORT',
      documentNumber: 'PP2000002',
      includeBack: true,
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: { ...passportFields, documentNumber: 'PP2000002' },
        sides: {
          primary: makeSideResult({
            side: 'data_page',
            fields: { ...passportFields, documentNumber: 'PP2000002' },
            mrzStatus: 'VALID',
            detectedMrzFormat: 'TD3'
          }),
          back: makeSideResult({
            side: 'back',
            fields: {
              documentNumber: 'ZZ9990002',
              nationality: 'US',
              confidence: 0.92
            }
          })
        }
      })
    });
    assert.equal(passportConflictRes.ok, true);
    if (passportConflictRes.ok) {
      assert.equal(passportConflictRes.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(passportConflictRes, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'FAIL');
      assert.equal(pair?.severity, 'BLOCKING');
      assert.match(pair?.reason ?? '', /document number/i);
    }

    // Passport with optional back page containing TD1 MRZ -> DOCUMENT_TYPE_CONFLICT -> FAIL
    seedWorker('w-p6d-passport-td1-conflict');
    const passportTd1Res = await submitWith({
      userId: 'w-p6d-passport-td1-conflict',
      documentType: 'PASSPORT',
      documentNumber: 'PP3000003',
      includeBack: true,
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: { ...passportFields, documentNumber: 'PP3000003' },
        sides: {
          primary: makeSideResult({
            side: 'data_page',
            fields: { ...passportFields, documentNumber: 'PP3000003' },
            mrzStatus: 'VALID',
            detectedMrzFormat: 'TD3'
          }),
          back: makeSideResult({
            side: 'back',
            fields: {
              documentNumber: 'PP3000003',
              confidence: 0.9
            },
            mrzStatus: 'VALID',
            detectedMrzFormat: 'TD1'
          })
        }
      })
    });
    assert.equal(passportTd1Res.ok, true);
    if (passportTd1Res.ok) {
      assert.equal(passportTd1Res.data.status, 'RESUBMISSION_REQUIRED');
      const pair = getCheck(passportTd1Res, 'DOCUMENT_IMAGE_PAIRING_CHECK');
      assert.equal(pair?.outcome, 'FAIL');
      assert.match(pair?.reason ?? '', /incompatible document types/i);
    }

    // =========================================================================
    // 11. Five-attempt resubmission/rejection behavior on pairing mismatch & inconclusive
    // =========================================================================
    seedWorker('w-p6d-resub-mismatch');
    const mismatchExtractor = makeStubExtractor({
      status: 'EXTRACTED',
      engine: 'spy-p6d',
      fields: { ...nameOnlyFront, documentNumber: '42101-5000001-1' },
      sides: {
        primary: makeSideResult({
          side: 'front',
          fields: { ...nameOnlyFront, documentNumber: '42101-5000001-1' }
        }),
        back: makeSideResult({
          side: 'back',
          fields: { documentNumber: '42101-8888888-9', confidence: 0.92 }
        })
      }
    });
    for (let attempt = 0; attempt <= 5; attempt++) {
      const r = await submitWith({
        userId: 'w-p6d-resub-mismatch',
        documentNumber: '42101-5000001-1',
        extractor: mismatchExtractor
      });
      assert.equal(r.ok, true);
      if (r.ok) {
        assert.equal(r.data.submissionNumber, attempt);
        assert.equal(
          r.data.status,
          attempt === 5 ? 'REJECTED' : 'RESUBMISSION_REQUIRED',
          `Attempt ${attempt} status mismatch`
        );
      }
    }
    const sixth = await submitWith({
      userId: 'w-p6d-resub-mismatch',
      documentNumber: '42101-5000001-1',
      extractor: mismatchExtractor
    });
    assert.equal(sixth.ok, false);
    if (!sixth.ok) {
      assert.equal(sixth.status, 409);
      assert.equal(sixth.code, 'RESUBMISSION_LIMIT_REACHED');
    }

    // Also verify 5-attempt exhaustion on INCONCLUSIVE pairing
    seedWorker('w-p6d-resub-inc');
    const incExtractor = makeStubExtractor({
      status: 'EXTRACTED',
      engine: 'spy-p6d',
      fields: { ...nameOnlyFront, documentNumber: '42101-5000002-1' },
      sides: {
        primary: makeSideResult({
          side: 'front',
          fields: { ...nameOnlyFront, documentNumber: '42101-5000002-1' }
        }),
        back: makeSideResult({
          side: 'back',
          fields: { legalFullName: 'Amina Tariq', confidence: 0.92 }
        })
      }
    });
    for (let attempt = 0; attempt <= 5; attempt++) {
      const r = await submitWith({
        userId: 'w-p6d-resub-inc',
        documentNumber: '42101-5000002-1',
        extractor: incExtractor
      });
      assert.equal(r.ok, true);
      if (r.ok) {
        assert.equal(r.data.status, attempt === 5 ? 'REJECTED' : 'RESUBMISSION_REQUIRED');
        assert.equal(getCheck(r, 'DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome, 'INCONCLUSIVE');
      }
    }

    // =========================================================================
    // 12. Development-only identity testing access preserved & gated
    // =========================================================================
    seedWorker('w-p6d-dev-demo', { feeStatus: 'DEMO_COMPLETED', feeMode: 'DEMO' });
    const prodBlocked = await submitWith({
      userId: 'w-p6d-dev-demo',
      documentNumber: '42101-6000001-1',
      env: { NODE_ENV: 'production' },
      extractor: mismatchExtractor
    });
    assert.equal(prodBlocked.ok, false);
    if (!prodBlocked.ok) {
      assert.equal(prodBlocked.status, 403);
      assert.equal(prodBlocked.code, 'REGISTRATION_FEE_PAYMENT_REQUIRED');
    }
    const devMismatch = await submitWith({
      userId: 'w-p6d-dev-demo',
      documentNumber: '42101-6000001-1',
      env: { NODE_ENV: 'development' },
      extractor: makeStubExtractor({
        status: 'EXTRACTED',
        engine: 'spy-p6d',
        fields: { ...nameOnlyFront, documentNumber: '42101-6000001-1' },
        sides: {
          primary: makeSideResult({
            side: 'front',
            fields: { ...nameOnlyFront, documentNumber: '42101-6000001-1' }
          }),
          back: makeSideResult({
            side: 'back',
            fields: { documentNumber: '35202-7777777-1', confidence: 0.9 }
          })
        }
      })
    });
    assert.equal(devMismatch.ok, true);
    if (devMismatch.ok) {
      assert.equal(devMismatch.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(getCheck(devMismatch, 'DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome, 'FAIL');
    }

    // =========================================================================
    // 13. Real local Tesseract OCR end-to-end: front CNIC + mismatched back CNIC
    // =========================================================================
    const realFront = await makeSyntheticTextImage([
      'ISLAMIC REPUBLIC OF PAKISTAN',
      'Name: Amina Tariq',
      'Identity Number: 42101-7000001-1',
      'Date of Birth: 15.03.1994',
      'Date of Expiry: 15.03.2032'
    ]);
    const realBackDifferent = await makeSyntheticTextImage([
      'ISLAMIC REPUBLIC OF PAKISTAN',
      'Identity Number: 35202-8888888-9'
    ]);
    seedWorker('w-p6d-real-ocr-mismatch');
    const realMismatchRes = await idvMod.submitWorkerIdentityVerification({
      db,
      userId: 'w-p6d-real-ocr-mismatch',
      metadataInput: {
        documentType: 'NATIONAL_ID',
        legalFullName: 'Amina Tariq',
        dateOfBirth: '1994-03-15',
        documentCountry: 'PK',
        documentNumber: '42101-7000001-1'
      },
      uploadedFiles: [
        { fieldName: 'DOCUMENT_FRONT', originalFileName: 'f.png', declaredMimeType: 'image/png', buffer: realFront },
        { fieldName: 'DOCUMENT_BACK', originalFileName: 'b.png', declaredMimeType: 'image/png', buffer: realBackDifferent },
        { fieldName: 'SELFIE', originalFileName: 's.png', declaredMimeType: 'image/png', buffer: selfieImg }
      ],
      deps: { storage, hmacSecret: TEST_HMAC_SECRET, now: () => fixedNow }
    });
    allApiResponses.push(realMismatchRes);
    assert.equal(realMismatchRes.ok, true);
    if (realMismatchRes.ok) {
      assert.equal(realMismatchRes.data.status, 'RESUBMISSION_REQUIRED');
      assert.equal(getCheck(realMismatchRes, 'DOCUMENT_IMAGE_PAIRING_CHECK')?.outcome, 'FAIL');
      assert.equal(getCheck(realMismatchRes, 'LOCAL_OCR_EXTRACTION')?.outcome, 'PASS');
      assert.equal(getCheck(realMismatchRes, 'DOCUMENT_EXPIRY_CHECK')?.outcome, 'PASS');
      assert.equal(getCheck(realMismatchRes, 'EXTRACTED_DETAILS_COMPARISON')?.outcome, 'PASS');
    }

    // =========================================================================
    // 14. Privacy, offline, and no-manual-review guarantees
    // =========================================================================
    assert.equal(fetchCalls, 0, 'Zero external network calls allowed');

    const dbChecksJson = JSON.stringify(
      dbMod.queryAll(db, `SELECT check_name, outcome, severity, reason FROM identity_verification_checks`)
    );
    const responsesJson = JSON.stringify(allApiResponses);
    const responseChecksJson = JSON.stringify(
      allApiResponses.map((r) => ((r as { ok: boolean; data?: { checks: unknown } }).ok ? (r as { data: { checks: unknown } }).data.checks : []))
    );
    const logsJson = capturedLogs.join('\n');

    assert.equal(/manual\s+(admin\s+)?review/i.test(responsesJson), false);
    assert.equal(/manual\s+(admin\s+)?review/i.test(dbChecksJson), false);

    for (const forbiddenKey of ['"provenance"', '"sides"', '"fieldComparisons"', '"rawText"', '"sha256Checksum"']) {
      assert.equal(responsesJson.includes(forbiddenKey), false, `API response leaked ${forbiddenKey}`);
      assert.equal(dbChecksJson.includes(forbiddenKey), false, `DB checks leaked ${forbiddenKey}`);
    }

    for (const sensitive of [
      '42101-1000001-1',
      '4210110000011',
      '42101-1000002-1',
      '35202-9876543-9',
      '42101-1114321-2',
      '35202-9994321-2',
      '42101-2000001-1',
      '42101-5000001-1',
      '42101-8888888-9',
      '42101-7000001-1',
      '35202-8888888-9',
      'PP1000001',
      'PP2000002',
      'ZZ9990002',
      'PP3000003',
      '1991-09-20',
      '2034-07-01'
    ]) {
      assert.equal(dbChecksJson.includes(sensitive), false, `DB checks leaked ${sensitive}`);
      assert.equal(responsesJson.includes(sensitive), false, `API response leaked ${sensitive}`);
      assert.equal(logsJson.includes(sensitive), false, `Logs leaked ${sensitive}`);
    }

    for (const pii of ['Amina Tariq', '1994-03-15', '2032-03-15']) {
      assert.equal(dbChecksJson.includes(pii), false, `DB checks leaked ${pii}`);
      assert.equal(responseChecksJson.includes(pii), false, `Check reasons leaked ${pii}`);
      assert.equal(logsJson.includes(pii), false, `Logs leaked ${pii}`);
    }

    origLog('PASS: documentPairingApprovalGate tests');
  } finally {
    console.log = origLog;
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
    globalThis.fetch = originalFetch;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
