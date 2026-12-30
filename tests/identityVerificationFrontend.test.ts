import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '../src/lib/api.ts';
import {
  FUTURE_PAID_VERIFICATION_CAPABILITIES,
  MAX_IDENTITY_IMAGE_BYTES,
  deleteIdentityDocument,
  fetchIdentityDocumentBlob,
  fetchIdentityHistory,
  fetchIdentityRequirements,
  fetchIdentityStatus,
  formatFileSize,
  formatProviderStatusLabel,
  getDocumentRequirementForType,
  getFriendlyIdentityError,
  getIdentityStatusMeta,
  getIdentityVerificationAccessDecision,
  isIdentityEditable,
  saveIdentityDraft,
  submitIdentityVerification,
  uploadIdentityDocument,
  validateIdentityForm,
  validateIdentityImageFile
} from '../src/auth/identityVerificationUtils.ts';

async function runTests() {
  // 1. Document type selection & dynamic required/optional upload sections
  const nationalIdReq = getDocumentRequirementForType('NATIONAL_ID');
  assert.deepEqual(nationalIdReq.requiredKinds, ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']);
  assert.deepEqual(nationalIdReq.optionalKinds, []);

  const passportReq = getDocumentRequirementForType('PASSPORT');
  assert.deepEqual(passportReq.requiredKinds, ['DOCUMENT_DATA_PAGE', 'SELFIE']);
  assert.deepEqual(passportReq.optionalKinds, ['DOCUMENT_BACK']);

  const licenseReq = getDocumentRequirementForType('DRIVERS_LICENSE');
  assert.deepEqual(licenseReq.requiredKinds, ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE']);
  assert.deepEqual(licenseReq.optionalKinds, []);

  // Server requirements override client defaults
  const serverOverride = getDocumentRequirementForType('PASSPORT', [
    {
      documentType: 'PASSPORT',
      requiredKinds: ['DOCUMENT_DATA_PAGE', 'DOCUMENT_BACK', 'SELFIE'],
      optionalKinds: []
    }
  ]);
  assert.deepEqual(serverOverride.requiredKinds, ['DOCUMENT_DATA_PAGE', 'DOCUMENT_BACK', 'SELFIE']);

  // 2. Client file validation
  assert.deepEqual(
    validateIdentityImageFile({ name: 'cnic-front.jpg', type: 'image/jpeg', size: 120_000 }),
    { ok: true, mimeType: 'image/jpeg' }
  );
  assert.deepEqual(
    validateIdentityImageFile({ name: 'passport.JPEG', type: 'image/jpeg; charset=binary', size: 250_000 }),
    { ok: true, mimeType: 'image/jpeg' }
  );
  assert.deepEqual(
    validateIdentityImageFile({ name: 'selfie.png', type: 'image/png', size: 400_000 }),
    { ok: true, mimeType: 'image/png' }
  );
  assert.deepEqual(
    validateIdentityImageFile({ name: 'license.webp', type: 'image/webp', size: 512_000 }),
    { ok: true, mimeType: 'image/webp' }
  );

  // Empty file
  assert.equal(
    validateIdentityImageFile({ name: 'empty.jpg', type: 'image/jpeg', size: 0 }).ok,
    false
  );
  // Over 5 MB
  const tooLarge = validateIdentityImageFile({
    name: 'huge.jpg',
    type: 'image/jpeg',
    size: MAX_IDENTITY_IMAGE_BYTES + 1
  });
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) assert.match(tooLarge.error, /5\.00 MB/);

  // Unsupported formats
  assert.equal(
    validateIdentityImageFile({ name: 'doc.pdf', type: 'application/pdf', size: 20_000 }).ok,
    false
  );
  assert.equal(
    validateIdentityImageFile({ name: 'vector.svg', type: 'image/svg+xml', size: 20_000 }).ok,
    false
  );
  assert.equal(
    validateIdentityImageFile({ name: 'anim.gif', type: 'image/gif', size: 20_000 }).ok,
    false
  );
  // Extension/MIME mismatch
  assert.equal(
    validateIdentityImageFile({ name: 'spoof.png', type: 'image/jpeg', size: 20_000 }).ok,
    false
  );
  assert.equal(
    validateIdentityImageFile({ name: 'noext', type: 'image/png', size: 20_000 }).ok,
    false
  );

  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');

  // 3. Form validation
  const fixedNow = new Date('2026-12-24T00:00:00Z');
  const validForm = validateIdentityForm(
    {
      documentType: 'NATIONAL_ID',
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-05-12',
      documentCountry: 'Pakistan',
      documentNumber: '42101-1234567-1',
      consentAccepted: true
    },
    { requireConsent: true, now: fixedNow }
  );
  assert.equal(validForm.valid, true);
  assert.deepEqual(validForm.errors, {});

  const invalidForm = validateIdentityForm(
    {
      documentType: 'PASSPORT',
      legalFullName: 'A',
      dateOfBirth: '2015-01-01',
      documentCountry: '',
      documentNumber: 'A$',
      consentAccepted: false
    },
    { requireConsent: true, now: fixedNow }
  );
  assert.equal(invalidForm.valid, false);
  assert.ok(invalidForm.errors.legalFullName);
  assert.ok(invalidForm.errors.dateOfBirth);
  assert.ok(invalidForm.errors.documentCountry);
  assert.ok(invalidForm.errors.documentNumber);
  assert.ok(invalidForm.errors.consentAccepted);

  // Invalid calendar date (Feb 30)
  const badDate = validateIdentityForm(
    {
      documentType: 'NATIONAL_ID',
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-02-30',
      documentCountry: 'PK',
      documentNumber: '1234567890'
    },
    { now: fixedNow }
  );
  assert.equal(badDate.valid, false);
  assert.ok(badDate.errors.dateOfBirth);

  // Short driver's license (min 4) allowed, short passport (min 5) rejected
  const shortLicense = validateIdentityForm(
    {
      documentType: 'DRIVERS_LICENSE',
      legalFullName: 'Ali Khan',
      dateOfBirth: '1990-01-01',
      documentCountry: 'PK',
      documentNumber: 'AB12'
    },
    { now: fixedNow }
  );
  assert.equal(shortLicense.valid, true);

  const shortPassport = validateIdentityForm(
    {
      documentType: 'PASSPORT',
      legalFullName: 'Ali Khan',
      dateOfBirth: '1990-01-01',
      documentCountry: 'PK',
      documentNumber: 'AB12'
    },
    { now: fixedNow }
  );
  assert.equal(shortPassport.valid, false);
  assert.ok(shortPassport.errors.documentNumber);

  // 4. Access control decisions (Worker-only, real PAID/LIVE required, DEMO_COMPLETED denied)
  assert.deepEqual(getIdentityVerificationAccessDecision(null), {
    allowed: false,
    redirectTo: '/auth?mode=login',
    denialCode: 'AUTH_REQUIRED',
    denialMessage: 'Please sign in to access Worker identity verification.'
  });

  const companyDecision = getIdentityVerificationAccessDecision({
    role: 'COMPANY',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(companyDecision.allowed, false);
  assert.equal(companyDecision.denialCode, 'WORKER_ONLY');
  assert.equal(companyDecision.redirectTo, '/company/dashboard');
  assert.equal(
    companyDecision.denialMessage,
    'Identity verification is available only for Worker accounts.'
  );

  const adminDecision = getIdentityVerificationAccessDecision({
    role: 'ADMIN',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(adminDecision.allowed, false);
  assert.equal(adminDecision.denialCode, 'WORKER_ONLY');
  assert.equal(adminDecision.redirectTo, '/admin/dashboard');

  const superAdminDecision = getIdentityVerificationAccessDecision({
    role: 'SUPER_ADMIN',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(superAdminDecision.allowed, false);
  assert.equal(superAdminDecision.denialCode, 'WORKER_ONLY');
  assert.equal(superAdminDecision.redirectTo, '/admin/dashboard');

  // Allowlist role check rejects unexpected/unknown roles
  const unknownRoleDecision = getIdentityVerificationAccessDecision({
    role: 'MODERATOR' as never,
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(unknownRoleDecision.allowed, false);
  assert.equal(unknownRoleDecision.denialCode, 'WORKER_ONLY');
  assert.equal(unknownRoleDecision.redirectTo, '/auth?mode=login');

  // Focused legacy Worker denial checks across all fee & verification combinations
  const legacyPaidDecision = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: true,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(legacyPaidDecision.allowed, false);
  assert.equal(legacyPaidDecision.denialCode, 'IDENTITY_LEGACY_EXEMPT');
  assert.equal(legacyPaidDecision.redirectTo, null);
  assert.equal(
    legacyPaidDecision.denialMessage,
    'Legacy Worker accounts are not enrolled in this identity verification workflow.'
  );

  for (const feeState of [
    { registrationFeeStatus: 'UNPAID' as const, registrationFeeMode: 'NONE' as const },
    { registrationFeeStatus: 'DEMO_COMPLETED' as const, registrationFeeMode: 'DEMO' as const },
    { registrationFeeStatus: 'PAID' as const, registrationFeeMode: 'LIVE' as const }
  ]) {
    const legacyCase = getIdentityVerificationAccessDecision({
      role: 'USER',
      emailVerified: false,
      phoneVerified: false,
      isLegacyAccount: true,
      ...feeState
    });
    assert.equal(legacyCase.allowed, false);
    assert.equal(legacyCase.denialCode, 'IDENTITY_LEGACY_EXEMPT');
    assert.equal(legacyCase.redirectTo, null);
    assert.equal(
      legacyCase.denialMessage,
      'Legacy Worker accounts are not enrolled in this identity verification workflow.'
    );
  }

  const unverifiedEmail = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: false,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(unverifiedEmail.allowed, false);
  assert.equal(unverifiedEmail.denialCode, 'EMAIL_VERIFICATION_REQUIRED');
  assert.equal(unverifiedEmail.redirectTo, '/verify-email');
  assert.equal(
    unverifiedEmail.denialMessage,
    'Verify your email address before starting identity verification.'
  );

  const unverifiedPhone = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: false,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(unverifiedPhone.allowed, false);
  assert.equal(unverifiedPhone.denialCode, 'PHONE_VERIFICATION_REQUIRED');
  assert.equal(unverifiedPhone.redirectTo, '/verify-phone');
  assert.equal(
    unverifiedPhone.denialMessage,
    'Verify your phone number before starting identity verification.'
  );

  const unpaidDecision = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'UNPAID',
    registrationFeeMode: 'NONE'
  });
  assert.equal(unpaidDecision.allowed, false);
  assert.equal(unpaidDecision.denialCode, 'FEE_UNPAID');
  assert.equal(unpaidDecision.redirectTo, null);
  assert.equal(
    unpaidDecision.denialMessage,
    'Complete the $1 USD registration fee payment before starting identity verification.'
  );

  const demoDecision = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'DEMO_COMPLETED',
    registrationFeeMode: 'DEMO'
  });
  assert.equal(demoDecision.allowed, false);
  assert.equal(demoDecision.denialCode, 'DEMO_FEE_NOT_PAID');
  assert.equal(demoDecision.redirectTo, null);
  assert.equal(
    demoDecision.denialMessage,
    'Demo registration fee confirmation does not qualify as a real payment. Complete the real $1 USD registration fee before identity verification.'
  );

  // PAID without LIVE mode must still be denied
  const paidWithoutLive = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'DEMO'
  });
  assert.equal(paidWithoutLive.allowed, false);
  assert.equal(paidWithoutLive.denialCode, 'DEMO_FEE_NOT_PAID');

  const paidLiveDecision = getIdentityVerificationAccessDecision({
    role: 'USER',
    emailVerified: true,
    phoneVerified: true,
    isLegacyAccount: false,
    registrationFeeStatus: 'PAID',
    registrationFeeMode: 'LIVE'
  });
  assert.equal(paidLiveDecision.allowed, true);

  // 5. Status metadata & editability across all 5 states
  assert.equal(getIdentityStatusMeta('NOT_STARTED').label, 'Not started');
  assert.equal(getIdentityStatusMeta('PENDING_REVIEW').label, 'Pending review');
  assert.equal(getIdentityStatusMeta('APPROVED').label, 'Approved');
  assert.equal(getIdentityStatusMeta('REJECTED', 2).label, 'Rejected');
  assert.match(getIdentityStatusMeta('RESUBMISSION_REQUIRED', null).nextAction, /resubmit/i);
  assert.match(getIdentityStatusMeta('RESUBMISSION_REQUIRED', 3).nextAction, /3 resubmission attempts/);
  assert.match(getIdentityStatusMeta('RESUBMISSION_REQUIRED', 1).nextAction, /1 resubmission attempt\b/);
  assert.match(getIdentityStatusMeta('RESUBMISSION_REQUIRED', 0).nextAction, /resubmit/i);
  assert.match(getIdentityStatusMeta('REJECTED', null).nextAction, /submit updated documents/i);

  assert.equal(isIdentityEditable('NOT_STARTED'), true);
  assert.equal(isIdentityEditable('PENDING_REVIEW'), false);
  assert.equal(isIdentityEditable('APPROVED'), false);
  assert.equal(isIdentityEditable('RESUBMISSION_REQUIRED', { canResubmit: true, remainingAttempts: null }), true);
  assert.equal(isIdentityEditable('RESUBMISSION_REQUIRED', { canResubmit: false, remainingAttempts: null }), false);
  assert.equal(isIdentityEditable('RESUBMISSION_REQUIRED', { canResubmit: true, remainingAttempts: 2 }), true);
  assert.equal(isIdentityEditable('RESUBMISSION_REQUIRED', { canResubmit: false, remainingAttempts: 0 }), false);
  assert.equal(isIdentityEditable('REJECTED', { canResubmit: true, remainingAttempts: null }), true);
  assert.equal(isIdentityEditable('REJECTED', { canResubmit: true, remainingAttempts: 1 }), true);
  assert.equal(isIdentityEditable('REJECTED', null), false);

  // 6. Future paid provider capabilities
  assert.equal(FUTURE_PAID_VERIFICATION_CAPABILITIES.length, 4);
  const titles = FUTURE_PAID_VERIFICATION_CAPABILITIES.map((c) => c.title);
  assert.ok(titles.includes('Advanced face matching'));
  assert.ok(titles.includes('Duplicate face detection'));
  assert.ok(titles.includes('Liveness detection'));
  assert.ok(titles.includes('Government document authenticity verification'));
  assert.equal(
    formatProviderStatusLabel('PROVIDER_NOT_CONFIGURED'),
    'Provider Not Configured · Coming Later'
  );
  assert.equal(formatProviderStatusLabel(undefined), 'Provider Not Configured · Coming Later');

  // 7. Friendly error copy
  assert.equal(
    getFriendlyIdentityError('DUPLICATE_CNIC'),
    'An account already exists with this CNIC. You cannot create another Worker account using the same CNIC. Please sign in to your existing account or recover your account access.'
  );
  assert.match(getFriendlyIdentityError('REGISTRATION_FEE_PAYMENT_REQUIRED'), /Demo confirmation does not qualify/i);
  assert.match(getFriendlyIdentityError('RESUBMISSION_LIMIT_REACHED'), /unavailable/i);
  assert.match(getFriendlyIdentityError('FILE_TOO_LARGE'), /5 MB/);
  assert.match(getFriendlyIdentityError('AUTH_REQUIRED'), /session has expired/i);

  // 8. API integration tests for ALL 8 endpoints using mocked globalThis.fetch
  const origFetch = globalThis.fetch;
  const recordedCalls: Array<{ url: string; method: string; credentials?: RequestCredentials; body?: unknown }> = [];
  let nextResponse: { status: number; body?: unknown; blob?: Blob } = { status: 200, body: {} };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    recordedCalls.push({
      url,
      method: (init?.method || 'GET').toUpperCase(),
      credentials: init?.credentials,
      body: init?.body
    });

    if (nextResponse.blob) {
      return new Response(nextResponse.blob, {
        status: nextResponse.status,
        headers: { 'Content-Type': nextResponse.blob.type || 'image/jpeg' }
      });
    }
    return new Response(JSON.stringify(nextResponse.body ?? {}), {
      status: nextResponse.status,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as typeof fetch;

  try {
    // 8a. GET /api/auth/identity/status
    nextResponse = { status: 200, body: { status: 'NOT_STARTED', documents: [], history: [] } };
    const statusRes = await fetchIdentityStatus();
    assert.equal(statusRes.status, 'NOT_STARTED');

    // 8b. GET /api/auth/identity/history
    nextResponse = { status: 200, body: { status: 'NOT_STARTED', history: [] } };
    const historyRes = await fetchIdentityHistory();
    assert.equal(historyRes.history.length, 0);

    // 8c. GET /api/auth/identity/requirements
    nextResponse = {
      status: 200,
      body: {
        requiredDocuments: [
          { documentType: 'PASSPORT', requiredKinds: ['DOCUMENT_DATA_PAGE', 'SELFIE'], optionalKinds: ['DOCUMENT_BACK'] }
        ]
      }
    };
    const reqRes = await fetchIdentityRequirements('PASSPORT');
    assert.equal(reqRes.requiredDocuments[0].documentType, 'PASSPORT');

    // 8d. POST /api/auth/identity/draft
    nextResponse = { status: 200, body: { verification: { id: 'ver-1', status: 'NOT_STARTED' } } };
    const draftRes = await saveIdentityDraft({
      documentType: 'NATIONAL_ID',
      legalFullName: 'Amina Tariq',
      dateOfBirth: '1994-05-12',
      documentCountry: 'PK',
      documentNumber: '4210112345671'
    });
    assert.equal(draftRes.verification.id, 'ver-1');

    // 8e. POST /api/auth/identity/documents (Node fetch fallback)
    nextResponse = {
      status: 201,
      body: {
        document: {
          id: 'doc-1',
          kind: 'DOCUMENT_FRONT',
          mimeType: 'image/jpeg',
          byteSize: 1234,
          encrypted: true,
          createdAt: '2026-12-24T00:00:00Z'
        }
      }
    };
    const fakeFile = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'front.jpg', {
      type: 'image/jpeg'
    });
    const uploadRes = await uploadIdentityDocument({
      file: fakeFile,
      kind: 'DOCUMENT_FRONT',
      documentType: 'NATIONAL_ID',
      replace: true
    });
    assert.equal(uploadRes.document.id, 'doc-1');

    // 8f. GET /api/auth/identity/documents/:documentId/content
    nextResponse = {
      status: 200,
      blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' })
    };
    const blobRes = await fetchIdentityDocumentBlob('doc/1');
    assert.equal(blobRes.size, 3);

    // 8g. DELETE /api/auth/identity/documents/:documentId
    nextResponse = { status: 200, body: { deleted: true, documentId: 'doc-1' } };
    const delRes = await deleteIdentityDocument('doc/1');
    assert.equal(delRes.deleted, true);

    // 8h. POST /api/auth/identity/submit
    nextResponse = { status: 200, body: { status: 'PENDING_REVIEW', submissionNumber: 1 } };
    const submitRes = await submitIdentityVerification();
    assert.equal(submitRes.status, 'PENDING_REVIEW');

    // Verify all 8 endpoints, HTTP methods, credentials: 'include', and URL encoding
    assert.equal(recordedCalls.length, 8);
    assert.equal(recordedCalls[0].url, '/api/auth/identity/status');
    assert.equal(recordedCalls[0].method, 'GET');
    assert.equal(recordedCalls[1].url, '/api/auth/identity/history');
    assert.equal(recordedCalls[1].method, 'GET');
    assert.equal(recordedCalls[2].url, '/api/auth/identity/requirements?documentType=PASSPORT');
    assert.equal(recordedCalls[2].method, 'GET');
    assert.equal(recordedCalls[3].url, '/api/auth/identity/draft');
    assert.equal(recordedCalls[3].method, 'POST');
    assert.equal(recordedCalls[4].url, '/api/auth/identity/documents');
    assert.equal(recordedCalls[4].method, 'POST');
    assert.ok(recordedCalls[4].body instanceof FormData);
    assert.equal(recordedCalls[5].url, '/api/auth/identity/documents/doc%2F1/content');
    assert.equal(recordedCalls[5].method, 'GET');
    assert.equal(recordedCalls[6].url, '/api/auth/identity/documents/doc%2F1');
    assert.equal(recordedCalls[6].method, 'DELETE');
    assert.equal(recordedCalls[7].url, '/api/auth/identity/submit');
    assert.equal(recordedCalls[7].method, 'POST');
    for (const call of recordedCalls) {
      assert.equal(call.credentials, 'include', `Expected credentials: 'include' for ${call.url}`);
    }

    // 8i. Error propagation for 401, 403, and 409
    nextResponse = { status: 401, body: { error: 'Auth required', code: 'AUTH_REQUIRED' } };
    await assert.rejects(
      () => fetchIdentityStatus(),
      (err: unknown) => err instanceof ApiError && err.status === 401 && err.code === 'AUTH_REQUIRED'
    );

    nextResponse = {
      status: 403,
      body: { error: 'Real fee required', code: 'REGISTRATION_FEE_PAYMENT_REQUIRED' }
    };
    await assert.rejects(
      () => fetchIdentityStatus(),
      (err: unknown) =>
        err instanceof ApiError && err.status === 403 && err.code === 'REGISTRATION_FEE_PAYMENT_REQUIRED'
    );

    nextResponse = {
      status: 409,
      body: { error: 'Duplicate CNIC', code: 'DUPLICATE_CNIC' }
    };
    await assert.rejects(
      () => submitIdentityVerification(),
      (err: unknown) => err instanceof ApiError && err.status === 409 && err.code === 'DUPLICATE_CNIC'
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 9. Static UI contract checks
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSource, /path="\/identity-verification"/);
  assert.match(appSource, /<IdentityVerificationPage\s*\/>/);

  const pageSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/auth/IdentityVerificationPage.tsx'),
    'utf8'
  );
  // All 5 verification statuses supported
  assert.match(pageSource, /NOT_STARTED/);
  assert.match(pageSource, /PENDING_REVIEW/);
  assert.match(pageSource, /APPROVED/);
  assert.match(pageSource, /REJECTED/);
  assert.match(pageSource, /RESUBMISSION_REQUIRED/);

  // Honest future paid verification capabilities
  assert.match(pageSource, /FUTURE_PAID_VERIFICATION_CAPABILITIES/);
  assert.match(pageSource, /formatProviderStatusLabel/);
  assert.match(pageSource, /Planned Verification Capabilities/);

  // Privacy / consent, upload progress, replace/remove/preview, 30-day deadline
  assert.match(pageSource, /consentAccepted/);
  assert.match(pageSource, /slot\.progress/);
  assert.match(pageSource, /Replace/);
  assert.match(pageSource, /Remove/);
  assert.match(pageSource, /Preview/);
  assert.match(pageSource, /deadline/);

  // Never render sensitive internal fields
  assert.doesNotMatch(pageSource, /\.storageKey\b/);
  assert.doesNotMatch(pageSource, /\.documentNumberHash\b/);
  assert.doesNotMatch(pageSource, /private_storage/);

  // Avoid .auth-submit wait-cursor bug; use clean responsive Tailwind classes
  assert.doesNotMatch(pageSource, /auth-submit/);
  assert.match(pageSource, /disabled:cursor-not-allowed/);
  assert.match(pageSource, /min-h-\[44px\]/);
  assert.match(pageSource, /sm:/);
  assert.match(pageSource, /lg:/);
  assert.match(pageSource, /overflow-x-auto/);

  // 401 and 403 handling present (including legacy Worker denial message)
  assert.match(pageSource, /apiErr\?\.status === 401/);
  assert.match(pageSource, /apiErr\?\.status === 403/);
  assert.match(pageSource, /DEMO_FEE_NOT_PAID/);
  assert.match(pageSource, /IDENTITY_LEGACY_EXEMPT/);

  console.log('PASS: identityVerificationFrontend tests');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
