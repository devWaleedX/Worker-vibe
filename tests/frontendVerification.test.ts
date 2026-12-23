import assert from 'node:assert/strict';
import {
  changePendingEmailSchema,
  workerAccountCreationSchema
} from '../src/shared/validation.ts';
import { ApiError, apiFetch } from '../src/lib/api.ts';
import {
  getDefaultDashboardPath,
  isWorkerPhoneVerificationPending
} from '../src/context/AuthContext.tsx';

async function runFrontendVerificationTests() {
  // 1. Valid worker registration payload (matching strong passwords, email & phone normalized)
  const valid = workerAccountCreationSchema.safeParse({
    fullName: 'Nadia El-Sayed',
    email: '  Nadia.Test@Example.COM  ',
    country: 'Canada',
    phoneCountry: 'CA',
    phone: '416 555 0199',
    password: 'StrongPassword1!',
    confirmPassword: 'StrongPassword1!',
    accountType: 'USER'
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.email, 'nadia.test@example.com');
  assert.equal(valid.data.phone, '+14165550199');

  // 2. Mismatched passwords rejected
  const mismatch = workerAccountCreationSchema.safeParse({
    fullName: 'Nadia El-Sayed',
    email: 'nadia@example.com',
    country: 'Canada',
    phoneCountry: 'CA',
    phone: '416 555 0199',
    password: 'StrongPassword1!',
    confirmPassword: 'DifferentPassword1!',
    accountType: 'USER'
  });
  assert.equal(mismatch.success, false);
  assert.equal(mismatch.error.issues[0]?.path[0], 'confirmPassword');

  // 3. Weak passwords rejected (missing special char, missing lowercase, missing number, short)
  for (const weak of ['weak123', 'NoSpecial123', 'alllower123!', 'ALLUPPER123!', 'NoNumber!!Aa']) {
    const res = workerAccountCreationSchema.safeParse({
      fullName: 'Nadia El-Sayed',
      email: 'nadia@example.com',
      country: 'Canada',
      phoneCountry: 'CA',
      phone: '416 555 0199',
      password: weak,
      confirmPassword: weak,
      accountType: 'USER'
    });
    assert.equal(res.success, false, `Weak password "${weak}" must be rejected`);
  }

  // 4. Empty country of residence rejected (no preselected default)
  const missingCountry = workerAccountCreationSchema.safeParse({
    fullName: 'Nadia El-Sayed',
    email: 'nadia@example.com',
    country: '',
    phoneCountry: 'CA',
    phone: '416 555 0199',
    password: 'StrongPassword1!',
    confirmPassword: 'StrongPassword1!',
    accountType: 'USER'
  });
  assert.equal(missingCountry.success, false);
  assert.equal(missingCountry.error.issues[0]?.path[0], 'country');

  // 5. Change pending email schema validation & normalization
  const validChange = changePendingEmailSchema.safeParse({
    newEmail: '  Updated@Example.ORG ',
    currentPassword: 'StrongPassword1!'
  });
  assert.equal(validChange.success, true);
  assert.equal(validChange.data.newEmail, 'updated@example.org');

  const missingPasswordChange = changePendingEmailSchema.safeParse({
    newEmail: 'updated@example.org',
    currentPassword: ''
  });
  assert.equal(missingPasswordChange.success, false);

  const badEmailChange = changePendingEmailSchema.safeParse({
    newEmail: 'not-an-email',
    currentPassword: 'StrongPassword1!'
  });
  assert.equal(badEmailChange.success, false);

  // 6. ApiError preserves structured backend response fields & credentials: 'include'
  const origFetch = globalThis.fetch;
  try {
    let capturedCredentials: RequestCredentials | undefined;
    globalThis.fetch = async (_input, init) => {
      capturedCredentials = init?.credentials;
      return new Response(
        JSON.stringify({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          email: 'pending@example.test',
          retryAfterSeconds: 42,
          error: 'Please verify your email address before signing in.'
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    };

    let caught: unknown = null;
    try {
      await apiFetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'pending@example.test', password: 'x' })
      });
    } catch (err) {
      caught = err;
    }

    assert.equal(capturedCredentials, 'include');
    assert.ok(caught instanceof ApiError);
    assert.equal(caught.status, 403);
    assert.equal(caught.code, 'EMAIL_VERIFICATION_REQUIRED');
    assert.equal(caught.data.email, 'pending@example.test');
    assert.equal(caught.data.retryAfterSeconds, 42);
    assert.equal(caught.message, 'Please verify your email address before signing in.');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 7. Frontend redirect & phone-pending helper checks
  assert.equal(getDefaultDashboardPath(null), '/auth');
  assert.equal(
    getDefaultDashboardPath({
      id: 'u1', email: 'a@b.c', fullName: 'A', role: 'USER', country: 'CA',
      emailVerified: false, phoneVerified: false, isLegacyAccount: false
    }),
    '/verify-email'
  );
  const phonePendingUser = {
    id: 'u2', email: 'a@b.c', fullName: 'A', role: 'USER' as const, country: 'CA',
    emailVerified: true, phoneVerified: false, isLegacyAccount: false,
    onboardingStatus: 'PHONE_VERIFICATION_PENDING' as const
  };
  assert.equal(isWorkerPhoneVerificationPending(phonePendingUser), true);
  assert.equal(getDefaultDashboardPath(phonePendingUser), '/verify-phone');

  const phoneVerifiedUser = {
    ...phonePendingUser,
    phoneVerified: true,
    onboardingStatus: 'VERIFIED_PENDING_ONBOARDING' as const
  };
  assert.equal(isWorkerPhoneVerificationPending(phoneVerifiedUser), false);
  assert.equal(getDefaultDashboardPath(phoneVerifiedUser), '/dashboard');

  const legacyWorker = {
    id: 'u3', email: 'l@b.c', fullName: 'L', role: 'USER' as const, country: 'JO',
    emailVerified: true, phoneVerified: false, isLegacyAccount: true,
    onboardingStatus: 'LEGACY_PHONE_PENDING' as const
  };
  assert.equal(isWorkerPhoneVerificationPending(legacyWorker), false);
  assert.equal(getDefaultDashboardPath(legacyWorker), '/dashboard');

  assert.equal(
    getDefaultDashboardPath({
      id: 'c1', email: 'c@b.c', fullName: 'C', role: 'COMPANY', country: 'DE',
      emailVerified: true, phoneVerified: false, isLegacyAccount: true
    }),
    '/company/dashboard'
  );
  assert.equal(
    getDefaultDashboardPath({
      id: 'a1', email: 'ad@b.c', fullName: 'Ad', role: 'ADMIN', country: 'US',
      emailVerified: true, phoneVerified: false, isLegacyAccount: true
    }),
    '/admin/dashboard'
  );
  assert.equal(
    getDefaultDashboardPath({
      id: 's1', email: 'sa@b.c', fullName: 'SA', role: 'SUPER_ADMIN', country: 'US',
      emailVerified: true, phoneVerified: false, isLegacyAccount: true
    }),
    '/admin/dashboard'
  );

  console.log('ALL FRONTEND VERIFICATION CONTRACT TESTS PASSED: 7 groups verified.');
}

runFrontendVerificationTests().catch((err) => {
  console.error('Frontend verification contract test failed:', err);
  process.exit(1);
});
