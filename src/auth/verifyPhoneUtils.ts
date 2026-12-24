import { ApiError, apiFetch } from '../lib/api.ts';
import type { AuthUser } from '../shared/types.ts';
import {
  changePendingPhoneSchema,
  sendPhoneOtpSchema,
  verifyPhoneOtpSchema
} from '../shared/validation.ts';

export interface PhoneStatusResponse {
  phoneVerified: boolean;
  phoneVerifiedAt: string | null;
  onboardingStatus: string;
  isLegacyAccount: boolean;
  verificationOptional: boolean;
  maskedPhone: string | null;
  hasPendingPhone: boolean;
  channel: 'SMS';
  expiresAt: string | null;
  remainingAttempts: number | null;
  maxAttempts: number;
  resendCooldownSeconds: number;
  hourlyRemaining: number;
  dailyRemaining: number;
  smsConfigured: boolean;
  suggestedPhone: string | null;
}

export interface SendPhoneOtpResponse {
  success: boolean;
  smsSent: boolean;
  deliveryStatus: 'SENT';
  channel: 'SMS';
  maskedPhone: string;
  expiresAt: string;
  cooldownSeconds: number;
  remainingAttempts: number;
  message: string;
}

export interface VerifyPhoneOtpResponse {
  success: boolean;
  verified: boolean;
  phoneVerifiedAt: string;
  maskedPhone: string;
  onboardingStatus: 'VERIFIED_PENDING_ONBOARDING';
  sessionTransition: 'LOGIN_REQUIRED' | 'AUTHENTICATED';
  message: string;
}

export interface ChangePendingPhoneResponse {
  success: boolean;
  smsSent: boolean;
  deliveryStatus: 'SENT';
  channel: 'SMS';
  maskedPhone: string;
  expiresAt: string;
  cooldownSeconds: number;
  remainingAttempts: number;
  message: string;
}

export interface SendOtpInput {
  phone: string;
  phoneCountry?: string;
}

export interface ChangePendingPhoneInput {
  currentPassword: string;
  phone: string;
  phoneCountry?: string;
}

/**
 * Keeps only ASCII digits and limits length to 6 characters for OTP entry and paste handling.
 */
export function sanitizeOtpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

/**
 * Validates that an OTP string contains exactly six numeric digits.
 */
export function isValidSixDigitOtp(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/**
 * Formats a cooldown duration in seconds into a compact human-readable label.
 */
export function formatCooldownLabel(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  if (safe < 60) {
    return `${safe}s`;
  }
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

/**
 * Safely reads a positive retryAfterSeconds number from a structured ApiError response.
 */
export function extractRetryAfterSeconds(err: unknown): number {
  if (!(err instanceof ApiError)) return 0;
  const raw = Number(err.data?.retryAfterSeconds);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.ceil(raw);
}

/**
 * Safely reads remainingAttempts from a structured ApiError response when provided.
 */
export function extractRemainingAttempts(err: unknown): number | null {
  if (!(err instanceof ApiError)) return null;
  const raw = err.data?.remainingAttempts;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  return Math.floor(raw);
}

/**
 * Maps backend phone verification error codes to clear, user-friendly messages
 * without leaking server secrets or internal details.
 */
export function getFriendlyPhoneError(
  code: string | undefined,
  fallback: string,
  remainingAttempts?: number | null
): string {
  switch (code) {
    case 'INVALID_OTP':
      if (typeof remainingAttempts === 'number') {
        return remainingAttempts === 1
          ? 'Incorrect verification code. 1 attempt remaining.'
          : `Incorrect verification code. ${remainingAttempts} attempts remaining.`;
      }
      return fallback || 'Incorrect verification code. Please check the 6-digit code and try again.';
    case 'OTP_EXPIRED':
      return 'This verification code has expired. Please request a new code.';
    case 'OTP_NOT_FOUND':
      return 'No active verification code was found. Click Send Verification Code to receive a new one.';
    case 'OTP_ALREADY_USED':
      return 'This verification code has already been used. Please request a new code if needed.';
    case 'OTP_LOCKED':
      return 'Too many incorrect attempts. This code has been locked—please request a new verification code.';
    case 'COOLDOWN_ACTIVE':
      return fallback || 'Please wait for the countdown to finish before requesting another code.';
    case 'USER_HOURLY_LIMIT_REACHED':
    case 'PHONE_HOURLY_LIMIT_REACHED':
      return 'You have reached the hourly limit for SMS verification codes. Please try again later.';
    case 'USER_DAILY_LIMIT_REACHED':
    case 'PHONE_DAILY_LIMIT_REACHED':
      return 'You have reached the daily limit for SMS verification codes. Please try again tomorrow.';
    case 'IP_RATE_LIMIT_REACHED':
      return 'Too many verification requests from this network. Please wait a moment and try again.';
    case 'DUPLICATE_PHONE':
      return 'This phone number is already registered with another account.';
    case 'PASSWORD_CONFIRMATION_REQUIRED':
      return 'To change your pending phone number, please confirm your current password below.';
    case 'INVALID_PASSWORD':
      return 'Current password is incorrect.';
    case 'OTP_SECRET_NOT_CONFIGURED':
    case 'DELIVERY_FAILED':
      return 'We could not send the SMS verification code right now. Please try again later.';
    case 'INVALID_PHONE':
      return fallback || 'Enter a valid international mobile phone number.';
    case 'ALREADY_VERIFIED':
      return 'Your phone number is already verified.';
    case 'EMAIL_VERIFICATION_REQUIRED':
      return 'Please verify your email address before verifying your phone number.';
    case 'NOT_ELIGIBLE':
      return 'This account is not eligible for required phone verification.';
    default:
      return fallback || 'Unable to process your phone verification request right now.';
  }
}

/**
 * Only non-legacy Worker accounts with verified email and pending phone verification
 * may use the /verify-phone workflow.
 */
export function isAllowedOnVerifyPhone(
  user: Pick<AuthUser, 'role' | 'emailVerified' | 'phoneVerified' | 'isLegacyAccount'> | null,
  status: Pick<PhoneStatusResponse, 'phoneVerified' | 'verificationOptional' | 'isLegacyAccount'> | null
): boolean {
  if (user) {
    return (
      user.role === 'USER' &&
      !user.isLegacyAccount &&
      Boolean(user.emailVerified) &&
      !user.phoneVerified
    );
  }
  return Boolean(
    status &&
      !status.phoneVerified &&
      !status.verificationOptional &&
      !status.isLegacyAccount
  );
}

/**
 * Fetches phone verification status from GET /api/auth/phone/status.
 */
export function fetchPhoneStatus(): Promise<PhoneStatusResponse> {
  return apiFetch<PhoneStatusResponse>('/auth/phone/status');
}

/**
 * Validates input client-side with sendPhoneOtpSchema and sends an OTP via POST /api/auth/phone/send-otp.
 */
export function requestPhoneOtp(input: SendOtpInput): Promise<SendPhoneOtpResponse> {
  const parsed = sendPhoneOtpSchema.safeParse({
    phone: input.phone,
    phoneCountry: input.phoneCountry || undefined,
    channel: 'SMS'
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message || 'Enter a valid international phone number.';
    return Promise.reject(new ApiError(message, 400, { code: 'INVALID_PHONE' }));
  }

  return apiFetch<SendPhoneOtpResponse>('/auth/phone/send-otp', {
    method: 'POST',
    body: JSON.stringify({
      phone: parsed.data.phone,
      phoneCountry: parsed.data.phoneCountry,
      channel: 'SMS'
    })
  });
}

/**
 * Validates the 6-digit OTP and submits it to POST /api/auth/phone/verify-otp.
 */
export function submitPhoneOtp(code: string): Promise<VerifyPhoneOtpResponse> {
  const parsed = verifyPhoneOtpSchema.safeParse({ code });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message || 'Enter the 6-digit verification code.';
    return Promise.reject(new ApiError(message, 400, { code: 'INVALID_OTP' }));
  }

  return apiFetch<VerifyPhoneOtpResponse>('/auth/phone/verify-otp', {
    method: 'POST',
    body: JSON.stringify({ code: parsed.data.code })
  });
}

/**
 * Validates password + new phone and calls POST /api/auth/phone/change-pending-phone.
 */
export function submitChangePendingPhone(
  input: ChangePendingPhoneInput
): Promise<ChangePendingPhoneResponse> {
  const parsed = changePendingPhoneSchema.safeParse({
    currentPassword: input.currentPassword,
    phone: input.phone,
    phoneCountry: input.phoneCountry || undefined,
    channel: 'SMS'
  });
  if (!parsed.success) {
    const message =
      parsed.error.issues[0]?.message || 'Enter a valid phone number and your current password.';
    return Promise.reject(new ApiError(message, 400, { code: 'INVALID_INPUT' }));
  }

  return apiFetch<ChangePendingPhoneResponse>('/auth/phone/change-pending-phone', {
    method: 'POST',
    body: JSON.stringify({
      currentPassword: parsed.data.currentPassword,
      phone: parsed.data.phone,
      phoneCountry: parsed.data.phoneCountry,
      channel: 'SMS'
    })
  });
}
