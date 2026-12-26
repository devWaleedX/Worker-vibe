import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Database } from 'sql.js';
import { persistDb, queryOne, runStmt, runTransaction } from './db.ts';
import { E164_PATTERN, maskPhoneNumber, normalizePhoneToE164 } from '../shared/phone.ts';
import {
  isTextBeeSmsConfigured,
  sendSms,
  type SmsProviderAdapter,
  type SmsServiceOptions
} from './phoneService.ts';

export const PHONE_OTP_DIGITS = 6;
export const PHONE_OTP_TTL_MS = 10 * 60 * 1000;
export const PHONE_OTP_MAX_ATTEMPTS = 5;
export const PHONE_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const PHONE_OTP_USER_HOURLY_MAX = 5;
export const PHONE_OTP_USER_DAILY_MAX = 10;
export const PHONE_OTP_PHONE_HOURLY_MAX = 5;
export const PHONE_OTP_PHONE_DAILY_MAX = 10;
export const DUPLICATE_VERIFIED_PHONE_MESSAGE =
  'This phone number is already registered with another account.';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_HMAC_SECRET_LENGTH = 32;
const OTP_CODE_PATTERN = /^\d{6}$/;
const POSITIVE_INT_PATTERN = /^\d+$/;
const MAX_DEV_OTP_HOURLY_LIMIT = 100;

export interface ResolvedPhoneOtpLimits {
  userHourlyMax: number;
  phoneHourlyMax: number;
  userDailyMax: number;
  phoneDailyMax: number;
  isDevOverrideActive: boolean;
}

/**
 * Resolves phone OTP rate limits.
 * Production defaults (5/hour, 10/day per account and per phone number) are
 * ALWAYS enforced unless NODE_ENV is strictly 'development' AND OTP_HOURLY_LIMIT
 * is set to a valid positive integer (1..100).
 */
export function resolvePhoneOtpLimits(
  env: Readonly<Record<string, string | undefined>> = process.env
): ResolvedPhoneOtpLimits {
  const defaults: ResolvedPhoneOtpLimits = {
    userHourlyMax: PHONE_OTP_USER_HOURLY_MAX,
    phoneHourlyMax: PHONE_OTP_PHONE_HOURLY_MAX,
    userDailyMax: PHONE_OTP_USER_DAILY_MAX,
    phoneDailyMax: PHONE_OTP_PHONE_DAILY_MAX,
    isDevOverrideActive: false
  };

  if (env.NODE_ENV !== 'development') {
    return defaults;
  }

  const rawLimit = (env.OTP_HOURLY_LIMIT ?? '').trim();
  if (!rawLimit || !POSITIVE_INT_PATTERN.test(rawLimit)) {
    return defaults;
  }

  const parsed = Number.parseInt(rawLimit, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return defaults;
  }

  const hourlyMax = Math.min(parsed, MAX_DEV_OTP_HOURLY_LIMIT);
  const dailyMax = Math.max(PHONE_OTP_USER_DAILY_MAX, hourlyMax * 2);

  return {
    userHourlyMax: hourlyMax,
    phoneHourlyMax: hourlyMax,
    userDailyMax: dailyMax,
    phoneDailyMax: dailyMax,
    isDevOverrideActive: true
  };
}

export interface PhoneVerificationDeps {
  smsOptions?: SmsServiceOptions;
  smsProvider?: SmsProviderAdapter;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
}

export interface PhoneVerificationStatus {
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

export type PhoneStatusResult =
  | { ok: true; status: 200; data: PhoneVerificationStatus }
  | { ok: false; status: 403; code: 'NOT_ELIGIBLE' | 'EMAIL_VERIFICATION_REQUIRED'; error: string };

export type SendPhoneOtpResult =
  | {
      ok: true;
      status: 200;
      smsSent: true;
      deliveryStatus: 'SENT';
      channel: 'SMS';
      maskedPhone: string;
      expiresAt: string;
      cooldownSeconds: number;
      remainingAttempts: number;
      message: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 409 | 429 | 502 | 503;
      code:
        | 'INVALID_PHONE'
        | 'NOT_ELIGIBLE'
        | 'EMAIL_VERIFICATION_REQUIRED'
        | 'ALREADY_VERIFIED'
        | 'DUPLICATE_PHONE'
        | 'PASSWORD_CONFIRMATION_REQUIRED'
        | 'COOLDOWN_ACTIVE'
        | 'USER_HOURLY_LIMIT_REACHED'
        | 'USER_DAILY_LIMIT_REACHED'
        | 'PHONE_HOURLY_LIMIT_REACHED'
        | 'PHONE_DAILY_LIMIT_REACHED'
        | 'OTP_SECRET_NOT_CONFIGURED'
        | 'DELIVERY_FAILED';
      smsSent: false;
      deliveryStatus?: 'FAILED';
      retryable?: boolean;
      retryAfterSeconds?: number;
      error: string;
    };

export type VerifyPhoneOtpResult =
  | {
      ok: true;
      status: 200;
      verified: true;
      phoneVerifiedAt: string;
      maskedPhone: string;
      onboardingStatus: 'VERIFIED_PENDING_ONBOARDING';
      message: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 409 | 429 | 503;
      code:
        | 'INVALID_OTP'
        | 'NOT_ELIGIBLE'
        | 'EMAIL_VERIFICATION_REQUIRED'
        | 'ALREADY_VERIFIED'
        | 'DUPLICATE_PHONE'
        | 'OTP_NOT_FOUND'
        | 'OTP_EXPIRED'
        | 'OTP_ALREADY_USED'
        | 'OTP_LOCKED'
        | 'OTP_SECRET_NOT_CONFIGURED';
      remainingAttempts?: number;
      error: string;
    };

export type ChangePendingPhoneResult =
  | SendPhoneOtpResult
  | {
      ok: false;
      status: 401;
      code: 'INVALID_PASSWORD';
      smsSent: false;
      error: string;
    };

interface UserRow {
  id: string;
  role: string;
  email_verified: number;
  is_legacy_account: number;
  phone_e164: string | null;
  verified_phone_e164: string | null;
  phone_verified: number;
  phone_verified_at: string | null;
  onboarding_status: string;
  is_suspended: number;
  deleted_at: string | null;
}

interface PhoneVerificationRow {
  id: string;
  user_id: string;
  phone_e164: string;
  channel: string;
  otp_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: string;
  verified_at: string | null;
  invalidated_at: string | null;
  delivery_status: string;
  created_at: string;
}

class RollbackResultError<T> extends Error {
  readonly result: T;
  constructor(result: T) {
    super('ROLLBACK_RESULT');
    this.result = result;
  }
}

function getEnv(deps: PhoneVerificationDeps): Readonly<Record<string, string | undefined>> {
  return deps.env ?? deps.smsOptions?.env ?? process.env;
}

function getNow(deps: PhoneVerificationDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function resolveHmacSecret(
  env: Readonly<Record<string, string | undefined>>
): { ok: true; secret: string } | { ok: false; error: string } {
  const secret = (env.PHONE_OTP_HMAC_SECRET ?? '').trim();
  if (!secret || secret.length < MIN_HMAC_SECRET_LENGTH) {
    return {
      ok: false,
      error: 'Phone verification service is not configured yet.'
    };
  }
  return { ok: true, secret };
}

export function generatePhoneOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(PHONE_OTP_DIGITS, '0');
}

export function hashPhoneOtp(
  otpCode: string,
  context: { recordId: string; userId: string; phoneE164: string },
  secret: string
): string {
  const binding = `${context.recordId}:${context.userId}:${context.phoneE164}:${otpCode}`;
  return crypto.createHmac('sha256', secret).update(binding, 'utf8').digest('hex');
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) {
    return false;
  }
  if (!/^[a-fA-F0-9]+$/.test(aHex) || !/^[a-fA-F0-9]+$/.test(bHex)) {
    return false;
  }
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function fetchUserRow(db: Database, userId: string): UserRow | null {
  return queryOne<UserRow>(
    db,
    `SELECT id, role, email_verified, is_legacy_account,
            phone_e164, verified_phone_e164, phone_verified, phone_verified_at,
            onboarding_status, is_suspended, deleted_at
     FROM users WHERE id = ?`,
    [userId]
  );
}

function checkWorkerEligibility(
  row: UserRow | null
):
  | { ok: true; row: UserRow }
  | { ok: false; status: 403; code: 'NOT_ELIGIBLE' | 'EMAIL_VERIFICATION_REQUIRED'; error: string } {
  if (!row || row.deleted_at || Boolean(row.is_suspended) || row.role !== 'USER') {
    return {
      ok: false,
      status: 403,
      code: 'NOT_ELIGIBLE',
      error: 'Phone verification is only available for active worker accounts.'
    };
  }
  if (!Boolean(row.is_legacy_account) && !Boolean(row.email_verified)) {
    return {
      ok: false,
      status: 403,
      code: 'EMAIL_VERIFICATION_REQUIRED',
      error: 'Verify your email address before verifying your phone number.'
    };
  }
  return { ok: true, row };
}

function isDuplicateVerifiedPhone(db: Database, phoneE164: string, excludeUserId: string): boolean {
  if (!phoneE164 || !E164_PATTERN.test(phoneE164)) {
    return false;
  }
  const row = queryOne<{ id: string }>(
    db,
    `SELECT id FROM users WHERE verified_phone_e164 = ? AND id != ?`,
    [phoneE164, excludeUserId]
  );
  return Boolean(row);
}

function countUserSendsSince(db: Database, userId: string, sinceIso: string): number {
  const row = queryOne<{ cnt: number }>(
    db,
    `SELECT COUNT(*) AS cnt FROM phone_verifications WHERE user_id = ? AND created_at >= ?`,
    [userId, sinceIso]
  );
  return Number(row?.cnt ?? 0);
}

function countPhoneSendsSince(db: Database, phoneE164: string, sinceIso: string): number {
  const row = queryOne<{ cnt: number }>(
    db,
    `SELECT COUNT(*) AS cnt FROM phone_verifications WHERE phone_e164 = ? AND created_at >= ?`,
    [phoneE164, sinceIso]
  );
  return Number(row?.cnt ?? 0);
}

function getCooldownSecondsRemaining(db: Database, userId: string, nowMs: number): number {
  const latest = queryOne<{ created_at: string }>(
    db,
    `SELECT created_at
     FROM phone_verifications
     WHERE user_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
    [userId]
  );
  if (!latest?.created_at) return 0;
  const elapsedMs = nowMs - new Date(latest.created_at).getTime();
  if (elapsedMs >= PHONE_OTP_RESEND_COOLDOWN_MS) return 0;
  return Math.max(1, Math.ceil((PHONE_OTP_RESEND_COOLDOWN_MS - Math.max(0, elapsedMs)) / 1000));
}

function getPhoneCooldownSecondsRemaining(db: Database, phoneE164: string, nowMs: number): number {
  const latest = queryOne<{ created_at: string }>(
    db,
    `SELECT created_at
     FROM phone_verifications
     WHERE phone_e164 = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
    [phoneE164]
  );
  if (!latest?.created_at) return 0;
  const elapsedMs = nowMs - new Date(latest.created_at).getTime();
  if (elapsedMs >= PHONE_OTP_RESEND_COOLDOWN_MS) return 0;
  return Math.max(1, Math.ceil((PHONE_OTP_RESEND_COOLDOWN_MS - Math.max(0, elapsedMs)) / 1000));
}

function invalidateActiveOtpsForUser(
  db: Database,
  userId: string,
  nowIso: string,
  exceptId?: string
): void {
  if (exceptId) {
    runStmt(
      db,
      `UPDATE phone_verifications
       SET invalidated_at = ?
       WHERE user_id = ?
         AND id != ?
         AND verified_at IS NULL
         AND invalidated_at IS NULL`,
      [nowIso, userId, exceptId]
    );
    return;
  }
  runStmt(
    db,
    `UPDATE phone_verifications
     SET invalidated_at = ?
     WHERE user_id = ?
       AND verified_at IS NULL
       AND invalidated_at IS NULL`,
    [nowIso, userId]
  );
}

/**
 * Returns safe phone verification status for the authenticated eligible Worker account.
 * Never exposes OTP hashes, raw OTP codes, full unmasked phone numbers, or provider credentials.
 */
export function getPhoneVerificationStatus(
  db: Database,
  userId: string,
  deps: PhoneVerificationDeps = {}
): PhoneStatusResult {
  const row = fetchUserRow(db, userId);
  const eligibility = checkWorkerEligibility(row);
  if (!eligibility.ok) {
    return eligibility;
  }

  const user = eligibility.row;
  const nowDate = getNow(deps);
  const nowMs = nowDate.getTime();
  const hourAgoIso = new Date(nowMs - HOUR_MS).toISOString();
  const dayAgoIso = new Date(nowMs - DAY_MS).toISOString();

  const phoneVerified = Boolean(user.phone_verified);
  const rawActivePhone = phoneVerified
    ? user.verified_phone_e164
    : user.phone_e164;
  const maskedPhone =
    rawActivePhone && E164_PATTERN.test(rawActivePhone)
      ? maskPhoneNumber(rawActivePhone)
      : null;

  const userHourlyUsed = countUserSendsSince(db, user.id, hourAgoIso);
  const userDailyUsed = countUserSendsSince(db, user.id, dayAgoIso);

  const latestActive = !phoneVerified
    ? queryOne<PhoneVerificationRow>(
        db,
        `SELECT id, user_id, phone_e164, channel, otp_hash, attempts, max_attempts,
                expires_at, verified_at, invalidated_at, delivery_status, created_at
         FROM phone_verifications
         WHERE user_id = ?
           AND verified_at IS NULL
           AND invalidated_at IS NULL
           AND delivery_status = 'SENT'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
        [user.id]
      )
    : null;

  const isActiveNotExpired =
    latestActive !== null && new Date(latestActive.expires_at).getTime() > nowMs;

  const remainingAttempts = isActiveNotExpired
    ? Math.max(0, Number(latestActive!.max_attempts) - Number(latestActive!.attempts))
    : null;

  // Unverified contact text from user_profiles.phone may be returned ONLY as a pre-fill hint
  // for the authenticated owner. It is never treated as verified or copied into users.phone_e164.
  let suggestedPhone: string | null = null;
  if (!phoneVerified) {
    const profileRow = queryOne<{ phone: string | null }>(
      db,
      `SELECT phone FROM user_profiles WHERE user_id = ?`,
      [user.id]
    );
    const trimmed = (profileRow?.phone ?? '').trim();
    if (trimmed) {
      suggestedPhone = trimmed;
    }
  }

  const env = getEnv(deps);
  const limits = resolvePhoneOtpLimits(env);

  return {
    ok: true,
    status: 200,
    data: {
      phoneVerified,
      phoneVerifiedAt: user.phone_verified_at ? String(user.phone_verified_at) : null,
      onboardingStatus: String(user.onboarding_status),
      isLegacyAccount: Boolean(user.is_legacy_account),
      verificationOptional: Boolean(user.is_legacy_account),
      maskedPhone,
      hasPendingPhone: Boolean(!phoneVerified && user.phone_e164 && E164_PATTERN.test(user.phone_e164)),
      channel: 'SMS',
      expiresAt: isActiveNotExpired ? String(latestActive!.expires_at) : null,
      remainingAttempts,
      maxAttempts: PHONE_OTP_MAX_ATTEMPTS,
      resendCooldownSeconds: phoneVerified ? 0 : getCooldownSecondsRemaining(db, user.id, nowMs),
      hourlyRemaining: Math.max(0, limits.userHourlyMax - userHourlyUsed),
      dailyRemaining: Math.max(0, limits.userDailyMax - userDailyUsed),
      smsConfigured: isTextBeeSmsConfigured(env),
      suggestedPhone
    }
  };
}

async function issueAndDeliverPhoneOtp(
  db: Database,
  params: {
    userId: string;
    phoneE164: string;
    allowPendingPhoneUpdate: boolean;
  },
  deps: PhoneVerificationDeps
): Promise<SendPhoneOtpResult> {
  const env = getEnv(deps);
  const secretResult = resolveHmacSecret(env);
  if (!secretResult.ok) {
    return {
      ok: false,
      status: 503,
      code: 'OTP_SECRET_NOT_CONFIGURED',
      smsSent: false,
      error: secretResult.error
    };
  }

  const normalizedCheck = normalizePhoneToE164(params.phoneE164);
  if (!normalizedCheck.ok) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PHONE',
      smsSent: false,
      error: normalizedCheck.error
    };
  }
  const normalizedPhone = normalizedCheck.e164;

  const nowDate = getNow(deps);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const expiresAtIso = new Date(nowMs + PHONE_OTP_TTL_MS).toISOString();
  const hourAgoIso = new Date(nowMs - HOUR_MS).toISOString();
  const dayAgoIso = new Date(nowMs - DAY_MS).toISOString();
  const limits = resolvePhoneOtpLimits(env);

  const recordId = `pv_${crypto.randomUUID()}`;
  const rawOtp = generatePhoneOtp();
  const otpHash = hashPhoneOtp(
    rawOtp,
    { recordId, userId: params.userId, phoneE164: normalizedPhone },
    secretResult.secret
  );

  // Atomically verify eligibility, duplicate verified phone, cooldown, and hourly/daily limits,
  // then invalidate previous active OTPs and insert the new PENDING OTP row.
  try {
    runTransaction(db, () => {
      const userRow = fetchUserRow(db, params.userId);
      const eligibility = checkWorkerEligibility(userRow);
      if (!eligibility.ok) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: eligibility.status,
          code: eligibility.code,
          smsSent: false,
          error: eligibility.error
        });
      }

      const user = eligibility.row;
      if (Boolean(user.phone_verified)) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 409,
          code: 'ALREADY_VERIFIED',
          smsSent: false,
          error: 'Your phone number is already verified.'
        });
      }

      if (
        !params.allowPendingPhoneUpdate &&
        user.phone_e164 &&
        user.phone_e164 !== normalizedPhone
      ) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 409,
          code: 'PASSWORD_CONFIRMATION_REQUIRED',
          smsSent: false,
          error: 'Confirm your current password to change your pending phone number.'
        });
      }

      if (isDuplicateVerifiedPhone(db, normalizedPhone, user.id)) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 409,
          code: 'DUPLICATE_PHONE',
          smsSent: false,
          error: DUPLICATE_VERIFIED_PHONE_MESSAGE
        });
      }

      const userCooldown = getCooldownSecondsRemaining(db, user.id, nowMs);
      const phoneCooldown = getPhoneCooldownSecondsRemaining(db, normalizedPhone, nowMs);
      const activeCooldown = Math.max(userCooldown, phoneCooldown);
      if (activeCooldown > 0) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 429,
          code: 'COOLDOWN_ACTIVE',
          smsSent: false,
          retryAfterSeconds: activeCooldown,
          error: `Please wait ${activeCooldown} seconds before requesting another verification code.`
        });
      }

      if (countUserSendsSince(db, user.id, hourAgoIso) >= limits.userHourlyMax) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 429,
          code: 'USER_HOURLY_LIMIT_REACHED',
          smsSent: false,
          retryAfterSeconds: Math.ceil(HOUR_MS / 1000),
          error: 'You have reached the hourly limit for verification codes. Please try again later.'
        });
      }

      if (countUserSendsSince(db, user.id, dayAgoIso) >= limits.userDailyMax) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 429,
          code: 'USER_DAILY_LIMIT_REACHED',
          smsSent: false,
          retryAfterSeconds: Math.ceil(DAY_MS / 1000),
          error: 'You have reached the daily limit for verification codes. Please try again tomorrow.'
        });
      }

      if (countPhoneSendsSince(db, normalizedPhone, hourAgoIso) >= limits.phoneHourlyMax) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 429,
          code: 'PHONE_HOURLY_LIMIT_REACHED',
          smsSent: false,
          retryAfterSeconds: Math.ceil(HOUR_MS / 1000),
          error: 'Too many verification codes were requested for this phone number. Please try again later.'
        });
      }

      if (countPhoneSendsSince(db, normalizedPhone, dayAgoIso) >= limits.phoneDailyMax) {
        throw new RollbackResultError<SendPhoneOtpResult>({
          ok: false,
          status: 429,
          code: 'PHONE_DAILY_LIMIT_REACHED',
          smsSent: false,
          retryAfterSeconds: Math.ceil(DAY_MS / 1000),
          error: 'Daily verification code limit reached for this phone number. Please try again tomorrow.'
        });
      }

      if (user.phone_e164 !== normalizedPhone) {
        runStmt(
          db,
          `UPDATE users
           SET phone_e164 = ?,
               updated_at = ?
           WHERE id = ?
             AND role = 'USER'
             AND phone_verified = 0
             AND deleted_at IS NULL
             AND is_suspended = 0`,
          [normalizedPhone, nowIso, user.id]
        );
      }

      invalidateActiveOtpsForUser(db, user.id, nowIso);

      runStmt(
        db,
        `INSERT INTO phone_verifications (
           id, user_id, phone_e164, channel, otp_hash,
           attempts, max_attempts, expires_at, verified_at, invalidated_at,
           delivery_status, provider_message_id, last_error, created_at
         ) VALUES (?, ?, ?, 'SMS', ?, 0, ?, ?, NULL, NULL, 'PENDING', NULL, NULL, ?)`,
        [recordId, user.id, normalizedPhone, otpHash, PHONE_OTP_MAX_ATTEMPTS, expiresAtIso, nowIso]
      );
    });
  } catch (err) {
    if (err instanceof RollbackResultError) {
      return err.result as SendPhoneOtpResult;
    }
    throw err;
  }

  // Deliver SMS outside the database transaction so network calls never hold a transaction open.
  const smsBody = `Your WorkerVibes verification code is ${rawOtp}. It expires in 10 minutes. Do not share this code.`;
  const smsResult = await sendSms(
    { to: normalizedPhone, body: smsBody },
    deps.smsOptions,
    deps.smsProvider
  );

  if (smsResult.ok) {
    runStmt(
      db,
      `UPDATE phone_verifications
       SET delivery_status = 'SENT',
           provider_message_id = ?,
           last_error = NULL
       WHERE id = ?`,
      [smsResult.messageId, recordId]
    );
    persistDb();

    return {
      ok: true,
      status: 200,
      smsSent: true,
      deliveryStatus: 'SENT',
      channel: 'SMS',
      maskedPhone: maskPhoneNumber(normalizedPhone),
      expiresAt: expiresAtIso,
      cooldownSeconds: Math.round(PHONE_OTP_RESEND_COOLDOWN_MS / 1000),
      remainingAttempts: PHONE_OTP_MAX_ATTEMPTS,
      message: 'Verification code sent via SMS.'
    };
  }

  // Delivery failed honestly: persist FAILED status + safe error, and invalidate the undelivered OTP.
  const failedAtIso = getNow(deps).toISOString();
  runStmt(
    db,
    `UPDATE phone_verifications
     SET delivery_status = 'FAILED',
         provider_message_id = NULL,
         last_error = ?,
         invalidated_at = ?
     WHERE id = ?`,
    [smsResult.error, failedAtIso, recordId]
  );
  persistDb();

  const httpStatus: 502 | 503 =
    smsResult.retryable ||
    smsResult.errorCode === 'MISSING_API_KEY' ||
    smsResult.errorCode === 'INVALID_API_KEY'
      ? 503
      : 502;

  return {
    ok: false,
    status: httpStatus,
    code: 'DELIVERY_FAILED',
    smsSent: false,
    deliveryStatus: 'FAILED',
    retryable: smsResult.retryable,
    error: 'Unable to send the SMS verification code right now. Please try again later.'
  };
}

/**
 * Issues and sends a 6-digit SMS OTP for an authenticated eligible Worker account.
 * Rejects changing an already-saved pending phone number without password confirmation.
 */
export async function sendPhoneOtp(
  db: Database,
  params: { userId: string; phone: string; phoneCountry?: string },
  deps: PhoneVerificationDeps = {}
): Promise<SendPhoneOtpResult> {
  const normalized = normalizePhoneToE164(params.phone, params.phoneCountry);
  if (!normalized.ok) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PHONE',
      smsSent: false,
      error: normalized.error
    };
  }
  return issueAndDeliverPhoneOtp(
    db,
    {
      userId: params.userId,
      phoneE164: normalized.e164,
      allowPendingPhoneUpdate: false
    },
    deps
  );
}

/**
 * Changes an unverified Worker's pending phone number after confirming their current password,
 * invalidates all previously issued OTPs, and sends a fresh SMS OTP.
 */
export async function changePendingPhoneAndSendOtp(
  db: Database,
  params: {
    userId: string;
    currentPassword: string;
    phone: string;
    phoneCountry?: string;
  },
  deps: PhoneVerificationDeps = {}
): Promise<ChangePendingPhoneResult> {
  const normalized = normalizePhoneToE164(params.phone, params.phoneCountry);
  if (!normalized.ok) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PHONE',
      smsSent: false,
      error: normalized.error
    };
  }

  const userWithPassword = queryOne<UserRow & { password_hash: string }>(
    db,
    `SELECT id, role, email_verified, is_legacy_account,
            phone_e164, verified_phone_e164, phone_verified, phone_verified_at,
            onboarding_status, is_suspended, deleted_at, password_hash
     FROM users WHERE id = ?`,
    [params.userId]
  );
  const eligibility = checkWorkerEligibility(userWithPassword);
  if (!eligibility.ok) {
    return {
      ok: false,
      status: eligibility.status,
      code: eligibility.code,
      smsSent: false,
      error: eligibility.error
    };
  }
  if (Boolean(userWithPassword!.phone_verified)) {
    return {
      ok: false,
      status: 409,
      code: 'ALREADY_VERIFIED',
      smsSent: false,
      error: 'Your phone number is already verified.'
    };
  }

  const passwordValid = await bcrypt.compare(
    params.currentPassword,
    String(userWithPassword!.password_hash)
  );
  if (!passwordValid) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_PASSWORD',
      smsSent: false,
      error: 'Current password is incorrect.'
    };
  }

  return issueAndDeliverPhoneOtp(
    db,
    {
      userId: params.userId,
      phoneE164: normalized.e164,
      allowPendingPhoneUpdate: true
    },
    deps
  );
}

/**
 * Verifies a 6-digit SMS OTP atomically inside a single SQLite transaction.
 * Uses keyed HMAC-SHA256 + constant-time comparison, enforces 10-minute expiry,
 * single-use consumption, and 5-attempt lockout.
 */
export function verifyPhoneOtp(
  db: Database,
  params: { userId: string; code: string },
  deps: PhoneVerificationDeps = {}
): VerifyPhoneOtpResult {
  const env = getEnv(deps);
  const secretResult = resolveHmacSecret(env);
  if (!secretResult.ok) {
    return {
      ok: false,
      status: 503,
      code: 'OTP_SECRET_NOT_CONFIGURED',
      error: secretResult.error
    };
  }

  const cleanCode = (params.code ?? '').trim();
  if (!OTP_CODE_PATTERN.test(cleanCode)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_OTP',
      error: 'Enter the 6-digit verification code.'
    };
  }

  const nowDate = getNow(deps);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  try {
    return runTransaction<VerifyPhoneOtpResult>(db, () => {
      const userRow = fetchUserRow(db, params.userId);
      const eligibility = checkWorkerEligibility(userRow);
      if (!eligibility.ok) {
        return {
          ok: false,
          status: eligibility.status,
          code: eligibility.code,
          error: eligibility.error
        };
      }

      const user = eligibility.row;
      if (Boolean(user.phone_verified)) {
        return {
          ok: false,
          status: 409,
          code: 'ALREADY_VERIFIED',
          error: 'Your phone number is already verified.'
        };
      }

      const activeOtp = queryOne<PhoneVerificationRow>(
        db,
        `SELECT id, user_id, phone_e164, channel, otp_hash, attempts, max_attempts,
                expires_at, verified_at, invalidated_at, delivery_status, created_at
         FROM phone_verifications
         WHERE user_id = ?
           AND verified_at IS NULL
           AND invalidated_at IS NULL
           AND delivery_status = 'SENT'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
        [user.id]
      );

      if (!activeOtp) {
        const latestAny = queryOne<PhoneVerificationRow>(
          db,
          `SELECT id, user_id, phone_e164, channel, otp_hash, attempts, max_attempts,
                  expires_at, verified_at, invalidated_at, delivery_status, created_at
           FROM phone_verifications
           WHERE user_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 1`,
          [user.id]
        );
        if (latestAny?.verified_at) {
          return {
            ok: false,
            status: 409,
            code: 'OTP_ALREADY_USED',
            error: 'This verification code has already been used.'
          };
        }
        if (latestAny && Number(latestAny.attempts) >= Number(latestAny.max_attempts)) {
          return {
            ok: false,
            status: 429,
            code: 'OTP_LOCKED',
            remainingAttempts: 0,
            error: 'Too many failed attempts. Request a new verification code.'
          };
        }
        if (latestAny && latestAny.delivery_status === 'SENT' && new Date(latestAny.expires_at).getTime() <= nowMs) {
          return {
            ok: false,
            status: 400,
            code: 'OTP_EXPIRED',
            error: 'This verification code has expired. Request a new code.'
          };
        }
        return {
          ok: false,
          status: 400,
          code: 'OTP_NOT_FOUND',
          error: 'No active verification code found. Request a new code.'
        };
      }

      if (new Date(activeOtp.expires_at).getTime() <= nowMs) {
        runStmt(
          db,
          `UPDATE phone_verifications SET invalidated_at = ? WHERE id = ? AND verified_at IS NULL`,
          [nowIso, activeOtp.id]
        );
        return {
          ok: false,
          status: 400,
          code: 'OTP_EXPIRED',
          error: 'This verification code has expired. Request a new code.'
        };
      }

      const maxAttempts = Number(activeOtp.max_attempts) || PHONE_OTP_MAX_ATTEMPTS;
      const currentAttempts = Number(activeOtp.attempts) || 0;
      if (currentAttempts >= maxAttempts) {
        runStmt(
          db,
          `UPDATE phone_verifications SET invalidated_at = ? WHERE id = ? AND verified_at IS NULL`,
          [nowIso, activeOtp.id]
        );
        return {
          ok: false,
          status: 429,
          code: 'OTP_LOCKED',
          remainingAttempts: 0,
          error: 'Too many failed attempts. Request a new verification code.'
        };
      }

      if (
        !activeOtp.phone_e164 ||
        !E164_PATTERN.test(activeOtp.phone_e164) ||
        user.phone_e164 !== activeOtp.phone_e164
      ) {
        runStmt(
          db,
          `UPDATE phone_verifications SET invalidated_at = ? WHERE id = ? AND verified_at IS NULL`,
          [nowIso, activeOtp.id]
        );
        return {
          ok: false,
          status: 400,
          code: 'OTP_NOT_FOUND',
          error: 'This verification code is no longer valid. Request a new code.'
        };
      }

      const expectedHash = hashPhoneOtp(
        cleanCode,
        {
          recordId: activeOtp.id,
          userId: user.id,
          phoneE164: activeOtp.phone_e164
        },
        secretResult.secret
      );

      if (!constantTimeHexEqual(expectedHash, String(activeOtp.otp_hash))) {
        runStmt(
          db,
          `UPDATE phone_verifications
           SET attempts = attempts + 1,
               invalidated_at = CASE WHEN attempts + 1 >= max_attempts THEN ? ELSE invalidated_at END
           WHERE id = ?
             AND verified_at IS NULL
             AND invalidated_at IS NULL`,
          [nowIso, activeOtp.id]
        );
        const updated = queryOne<{ attempts: number }>(
          db,
          `SELECT attempts FROM phone_verifications WHERE id = ?`,
          [activeOtp.id]
        );
        const newAttempts = Number(updated?.attempts ?? currentAttempts + 1);
        const remainingAttempts = Math.max(0, maxAttempts - newAttempts);
        if (remainingAttempts === 0) {
          return {
            ok: false,
            status: 429,
            code: 'OTP_LOCKED',
            remainingAttempts: 0,
            error: 'Too many failed attempts. Request a new verification code.'
          };
        }
        return {
          ok: false,
          status: 400,
          code: 'INVALID_OTP',
          remainingAttempts,
          error: `Incorrect verification code. ${remainingAttempts} ${remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`
        };
      }

      // Check uniqueness before marking verified (unique index below enforces atomically too).
      if (isDuplicateVerifiedPhone(db, activeOtp.phone_e164, user.id)) {
        runStmt(
          db,
          `UPDATE phone_verifications SET invalidated_at = ? WHERE id = ? AND verified_at IS NULL`,
          [nowIso, activeOtp.id]
        );
        return {
          ok: false,
          status: 409,
          code: 'DUPLICATE_PHONE',
          error: DUPLICATE_VERIFIED_PHONE_MESSAGE
        };
      }

      // Atomically consume OTP single-use.
      runStmt(
        db,
        `UPDATE phone_verifications
         SET verified_at = ?,
             attempts = attempts + 1
         WHERE id = ?
           AND verified_at IS NULL
           AND invalidated_at IS NULL
           AND expires_at > ?
           AND attempts < max_attempts`,
        [nowIso, activeOtp.id, nowIso]
      );
      if (db.getRowsModified() !== 1) {
        throw new RollbackResultError<VerifyPhoneOtpResult>({
          ok: false,
          status: 409,
          code: 'OTP_ALREADY_USED',
          error: 'This verification code has already been used.'
        });
      }

      invalidateActiveOtpsForUser(db, user.id, nowIso, activeOtp.id);

      try {
        runStmt(
          db,
          `UPDATE users
           SET phone_e164 = ?,
               verified_phone_e164 = ?,
               phone_verified = 1,
               phone_verified_at = ?,
               onboarding_status = 'VERIFIED_PENDING_ONBOARDING',
               updated_at = ?
           WHERE id = ?
             AND role = 'USER'
             AND phone_verified = 0
             AND deleted_at IS NULL
             AND is_suspended = 0`,
          [
            activeOtp.phone_e164,
            activeOtp.phone_e164,
            nowIso,
            nowIso,
            user.id
          ]
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/UNIQUE constraint failed/i.test(msg)) {
          throw new RollbackResultError<VerifyPhoneOtpResult>({
            ok: false,
            status: 409,
            code: 'DUPLICATE_PHONE',
            error: DUPLICATE_VERIFIED_PHONE_MESSAGE
          });
        }
        throw err;
      }

      if (db.getRowsModified() !== 1) {
        throw new RollbackResultError<VerifyPhoneOtpResult>({
          ok: false,
          status: 409,
          code: 'ALREADY_VERIFIED',
          error: 'Your phone number is already verified.'
        });
      }

      return {
        ok: true,
        status: 200,
        verified: true,
        phoneVerifiedAt: nowIso,
        maskedPhone: maskPhoneNumber(activeOtp.phone_e164),
        onboardingStatus: 'VERIFIED_PENDING_ONBOARDING',
        message: 'Phone number verified successfully.'
      };
    });
  } catch (err) {
    if (err instanceof RollbackResultError) {
      return err.result as VerifyPhoneOtpResult;
    }
    throw err;
  }
}
