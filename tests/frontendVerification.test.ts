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
import {
  extractRemainingAttempts,
  extractRetryAfterSeconds,
  fetchPhoneStatus,
  formatCooldownLabel,
  getFriendlyPhoneError,
  isAllowedOnVerifyPhone,
  isValidSixDigitOtp,
  requestPhoneOtp,
  sanitizeOtpInput,
  submitChangePendingPhone,
  submitPhoneOtp
} from '../src/auth/verifyPhoneUtils.ts';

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
  assert.equal(getDefaultDashboardPath(phoneVerifiedUser), '/registration-fee');
  assert.equal(
    getDefaultDashboardPath({
      ...phoneVerifiedUser,
      registrationFeeStatus: 'UNPAID' as const,
      registrationFeeMode: 'NONE' as const
    }),
    '/registration-fee'
  );
  assert.equal(
    getDefaultDashboardPath({
      ...phoneVerifiedUser,
      registrationFeeStatus: 'DEMO_COMPLETED' as const,
      registrationFeeMode: 'DEMO' as const
    }),
    '/dashboard'
  );
  assert.equal(
    getDefaultDashboardPath({
      ...phoneVerifiedUser,
      registrationFeeStatus: 'PAID' as const,
      registrationFeeMode: 'LIVE' as const
    }),
    '/identity-verification'
  );
  assert.equal(
    getDefaultDashboardPath({
      ...phoneVerifiedUser,
      registrationFeeStatus: 'PAID' as const,
      registrationFeeMode: 'LIVE' as const,
      identityVerificationStatus: 'APPROVED' as const
    }),
    '/onboarding'
  );
  assert.equal(
    getDefaultDashboardPath({
      ...phoneVerifiedUser,
      registrationFeeStatus: 'PAID' as const,
      registrationFeeMode: 'LIVE' as const,
      identityVerificationStatus: 'APPROVED' as const,
      onboardingCompletedAt: '2026-12-20T00:00:00.000Z'
    }),
    '/dashboard'
  );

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

  // 8. OTP sanitization, 6-digit validation, and cooldown formatting
  assert.equal(sanitizeOtpInput('12a3-45 6789'), '123456');
  assert.equal(sanitizeOtpInput('abc'), '');
  assert.equal(sanitizeOtpInput('004219'), '004219');
  assert.equal(isValidSixDigitOtp('123456'), true);
  assert.equal(isValidSixDigitOtp('12345'), false);
  assert.equal(isValidSixDigitOtp('1234567'), false);
  assert.equal(isValidSixDigitOtp('12345a'), false);
  assert.equal(formatCooldownLabel(0), '0s');
  assert.equal(formatCooldownLabel(42), '42s');
  assert.equal(formatCooldownLabel(60), '1m');
  assert.equal(formatCooldownLabel(75), '1m 15s');

  // 9. /verify-phone access eligibility helper (both logged-in and restricted handoff)
  assert.equal(isAllowedOnVerifyPhone(phonePendingUser, null), true);
  assert.equal(isAllowedOnVerifyPhone(phoneVerifiedUser, null), false);
  assert.equal(isAllowedOnVerifyPhone(legacyWorker, null), false);
  assert.equal(
    isAllowedOnVerifyPhone(
      { role: 'COMPANY', emailVerified: true, phoneVerified: false, isLegacyAccount: false },
      null
    ),
    false
  );
  assert.equal(
    isAllowedOnVerifyPhone(null, { phoneVerified: false, verificationOptional: false, isLegacyAccount: false }),
    true
  );
  assert.equal(
    isAllowedOnVerifyPhone(null, { phoneVerified: true, verificationOptional: false, isLegacyAccount: false }),
    false
  );
  assert.equal(
    isAllowedOnVerifyPhone(null, { phoneVerified: false, verificationOptional: true, isLegacyAccount: true }),
    false
  );

  // 10. Mocked phone verification API calls (zero real SMS)
  const origPhoneFetch = globalThis.fetch;
  try {
    const calls: Array<{ url: string; method: string; body: string | null; credentials?: RequestCredentials }> = [];

    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? String(init.body) : null;
      calls.push({ url, method, body, credentials: init?.credentials });

      if (url.endsWith('/auth/phone/status')) {
        return new Response(
          JSON.stringify({
            phoneVerified: false,
            phoneVerifiedAt: null,
            onboardingStatus: 'PHONE_VERIFICATION_PENDING',
            isLegacyAccount: false,
            verificationOptional: false,
            maskedPhone: '+92******4567',
            hasPendingPhone: true,
            channel: 'SMS',
            expiresAt: null,
            remainingAttempts: null,
            maxAttempts: 5,
            resendCooldownSeconds: 30,
            hourlyRemaining: 4,
            dailyRemaining: 9,
            smsConfigured: true,
            suggestedPhone: null
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/phone/send-otp')) {
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        if (parsed.phone === '+923009999999') {
          return new Response(
            JSON.stringify({
              code: 'COOLDOWN_ACTIVE',
              retryAfterSeconds: 47,
              error: 'Please wait 47 seconds before requesting another verification code.'
            }),
            { status: 429, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            smsSent: true,
            deliveryStatus: 'SENT',
            channel: 'SMS',
            maskedPhone: '+92******4567',
            expiresAt: '2026-12-24T01:00:00.000Z',
            cooldownSeconds: 60,
            remainingAttempts: 5,
            message: 'Verification code sent via SMS.'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/phone/verify-otp')) {
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        if (parsed.code === '000000') {
          return new Response(
            JSON.stringify({
              code: 'INVALID_OTP',
              remainingAttempts: 3,
              error: 'Incorrect verification code. 3 attempts remaining.'
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (parsed.code === '111111') {
          return new Response(
            JSON.stringify({
              code: 'OTP_EXPIRED',
              error: 'This verification code has expired.'
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            verified: true,
            phoneVerifiedAt: '2026-12-24T00:45:00.000Z',
            maskedPhone: '+92******4567',
            onboardingStatus: 'VERIFIED_PENDING_ONBOARDING',
            sessionTransition: 'AUTHENTICATED',
            message: 'Phone number verified successfully.'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/phone/change-pending-phone')) {
        const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
        if (parsed.currentPassword !== 'CorrectPass1!') {
          return new Response(
            JSON.stringify({
              code: 'INVALID_PASSWORD',
              error: 'Current password is incorrect.'
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            smsSent: true,
            deliveryStatus: 'SENT',
            channel: 'SMS',
            maskedPhone: '+49******6789',
            expiresAt: '2026-12-24T01:05:00.000Z',
            cooldownSeconds: 60,
            remainingAttempts: 5,
            message: 'Verification code sent via SMS.'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ error: 'Unexpected test route' }), { status: 500 });
    };

    // GET /auth/phone/status
    const statusRes = await fetchPhoneStatus();
    assert.equal(statusRes.maskedPhone, '+92******4567');
    assert.equal(statusRes.resendCooldownSeconds, 30);
    assert.equal(calls[calls.length - 1]?.credentials, 'include');

    // Invalid phone rejected client-side before calling network
    const callsBeforeInvalidSend = calls.length;
    await assert.rejects(
      () => requestPhoneOtp({ phone: '123', phoneCountry: 'PK' }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_PHONE'
    );
    assert.equal(calls.length, callsBeforeInvalidSend);

    // Valid send-otp normalized to E.164 with channel SMS
    const sendOk = await requestPhoneOtp({ phone: '0300 1234567', phoneCountry: 'PK' });
    assert.equal(sendOk.smsSent, true);
    assert.equal(sendOk.cooldownSeconds, 60);
    assert.deepEqual(JSON.parse(calls[calls.length - 1]!.body!), {
      phone: '+923001234567',
      phoneCountry: 'PK',
      channel: 'SMS'
    });

    // Cooldown response preserves retryAfterSeconds
    let cooldownErr: unknown = null;
    try {
      await requestPhoneOtp({ phone: '0300 9999999', phoneCountry: 'PK' });
    } catch (err) {
      cooldownErr = err;
    }
    assert.ok(cooldownErr instanceof ApiError);
    assert.equal(cooldownErr.code, 'COOLDOWN_ACTIVE');
    assert.equal(extractRetryAfterSeconds(cooldownErr), 47);

    // Non-6-digit OTP rejected client-side before network call
    const callsBeforeInvalidOtp = calls.length;
    await assert.rejects(
      () => submitPhoneOtp('12a45'),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_OTP'
    );
    assert.equal(calls.length, callsBeforeInvalidOtp);

    // Incorrect OTP preserves remainingAttempts
    let wrongOtpErr: unknown = null;
    try {
      await submitPhoneOtp('000000');
    } catch (err) {
      wrongOtpErr = err;
    }
    assert.ok(wrongOtpErr instanceof ApiError);
    assert.equal(wrongOtpErr.code, 'INVALID_OTP');
    assert.equal(extractRemainingAttempts(wrongOtpErr), 3);
    assert.match(getFriendlyPhoneError(wrongOtpErr.code, wrongOtpErr.message, 3), /3 attempts remaining/);

    // Expired OTP handling
    let expiredOtpErr: unknown = null;
    try {
      await submitPhoneOtp('111111');
    } catch (err) {
      expiredOtpErr = err;
    }
    assert.ok(expiredOtpErr instanceof ApiError);
    assert.equal(expiredOtpErr.code, 'OTP_EXPIRED');
    assert.match(getFriendlyPhoneError(expiredOtpErr.code, expiredOtpErr.message), /expired/i);

    // Successful OTP verification returns VERIFIED_PENDING_ONBOARDING
    const verifyOk = await submitPhoneOtp('654321');
    assert.equal(verifyOk.verified, true);
    assert.equal(verifyOk.onboardingStatus, 'VERIFIED_PENDING_ONBOARDING');
    assert.equal(verifyOk.sessionTransition, 'AUTHENTICATED');

    // Change pending phone requires password client-side before network call
    const callsBeforeNoPwd = calls.length;
    await assert.rejects(
      () => submitChangePendingPhone({ currentPassword: '', phone: '0151 23456789', phoneCountry: 'DE' }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_INPUT'
    );
    assert.equal(calls.length, callsBeforeNoPwd);

    // Wrong password rejected by backend
    await assert.rejects(
      () => submitChangePendingPhone({ currentPassword: 'wrong', phone: '0151 23456789', phoneCountry: 'DE' }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_PASSWORD'
    );

    // Valid password-confirmed phone change updates masked phone & sends OTP
    const changeOk = await submitChangePendingPhone({
      currentPassword: 'CorrectPass1!',
      phone: '0151 23456789',
      phoneCountry: 'DE'
    });
    assert.equal(changeOk.smsSent, true);
    assert.equal(changeOk.maskedPhone, '+49******6789');
  } finally {
    globalThis.fetch = origPhoneFetch;
  }

  // 11. Friendly error messages for rate limits, lockouts, duplicates & delivery failures
  assert.match(getFriendlyPhoneError('OTP_LOCKED', ''), /locked/i);
  assert.match(getFriendlyPhoneError('USER_HOURLY_LIMIT_REACHED', ''), /hourly limit/i);
  assert.match(getFriendlyPhoneError('PHONE_DAILY_LIMIT_REACHED', ''), /daily limit/i);
  assert.match(getFriendlyPhoneError('IP_RATE_LIMIT_REACHED', ''), /Too many verification requests/i);
  assert.match(getFriendlyPhoneError('DELIVERY_FAILED', ''), /could not send/i);
  assert.match(getFriendlyPhoneError('DUPLICATE_PHONE', ''), /already registered with another account/i);
  assert.match(getFriendlyPhoneError('PASSWORD_CONFIRMATION_REQUIRED', ''), /confirm your current password/i);
  assert.match(getFriendlyPhoneError('INVALID_OTP', '', 1), /1 attempt remaining/);

  console.log('ALL FRONTEND VERIFICATION CONTRACT TESTS PASSED: 11 groups verified.');
}

runFrontendVerificationTests().catch((err) => {
  console.error('Frontend verification contract test failed:', err);
  process.exit(1);
});
