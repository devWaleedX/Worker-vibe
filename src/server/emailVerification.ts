import crypto from 'node:crypto';
import type { Response, Request } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Database } from 'sql.js';
import { getDb, persistDb, queryAll, queryOne, runStmt, runTransaction } from './db.ts';
import {
  sendVerificationEmail,
  type EmailProviderAdapter,
  type EmailServiceOptions
} from './emailService.ts';

export const PENDING_SESSION_COOKIE_NAME = 'goh_pending_verification';
export const PENDING_SESSION_TOKEN_TYPE = 'pending_email_verification';
export const PENDING_SESSION_TTL_SECONDS = 30 * 60;
export const PENDING_SESSION_COOKIE_PATH = '/api/auth';

export const EMAIL_VERIFICATION_TTL_MS = 30 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const RESEND_WINDOW_MS = 60 * 60 * 1000;
export const RESEND_MAX_PER_HOUR = 5;
export const CHANGE_EMAIL_MAX_TOTAL_PER_HOUR = RESEND_MAX_PER_HOUR * 2;

const TOKEN_RANDOM_BYTES = 32;

export interface PendingVerificationJwtPayload {
  sub: string;
  role: 'USER';
  typ: typeof PENDING_SESSION_TOKEN_TYPE;
  email: string;
  jti: string;
}

export interface PendingVerificationUser {
  id: string;
  email: string;
  fullName: string;
  role: 'USER';
  emailVerified: false;
  isLegacyAccount: false;
  onboardingStatus: 'EMAIL_VERIFICATION_PENDING';
}

export type VerifyTokenResult =
  | {
      ok: true;
      userId: string;
      email: string;
      emailVerifiedAt: string;
      onboardingStatus: 'PHONE_VERIFICATION_PENDING';
    }
  | {
      ok: false;
      status: number;
      code:
        | 'INVALID_TOKEN'
        | 'TOKEN_EXPIRED'
        | 'TOKEN_ALREADY_USED'
        | 'TOKEN_INVALIDATED'
        | 'EMAIL_MISMATCH';
      error: string;
    };

export type ResendVerificationResult =
  | {
      ok: true;
      status: 200;
      emailSent: true;
      deliveryStatus: 'SENT';
      expiresAt: string;
      cooldownSeconds: number;
      message: string;
    }
  | {
      ok: false;
      status: 403 | 429 | 502 | 503;
      code:
        | 'NOT_ELIGIBLE'
        | 'COOLDOWN_ACTIVE'
        | 'HOURLY_LIMIT_REACHED'
        | 'DELIVERY_FAILED';
      emailSent: false;
      deliveryStatus?: 'FAILED';
      retryable?: boolean;
      retryAfterSeconds?: number;
      error: string;
    };

export type ChangePendingEmailResult =
  | {
      ok: true;
      status: 200;
      emailUpdated: true;
      emailSent: true;
      deliveryStatus: 'SENT';
      email: string;
      expiresAt: string;
      cooldownSeconds: number;
      message: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 409 | 429 | 502 | 503;
      code:
        | 'NOT_ELIGIBLE'
        | 'INVALID_PASSWORD'
        | 'SAME_EMAIL'
        | 'EMAIL_TAKEN'
        | 'HOURLY_LIMIT_REACHED'
        | 'DELIVERY_FAILED';
      emailUpdated: boolean;
      emailSent: false;
      deliveryStatus?: 'FAILED';
      email?: string;
      retryable?: boolean;
      retryAfterSeconds?: number;
      error: string;
    };

export interface VerificationEmailDeps {
  emailOptions?: EmailServiceOptions;
  emailProvider?: EmailProviderAdapter;
}

// Per-user in-process async mutex so concurrent resend/change requests cannot interleave.
const userVerificationLocks = new Map<string, Promise<void>>();

export async function withUserVerificationLock<T>(
  userId: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = userVerificationLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  userVerificationLocks.set(userId, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (userVerificationLocks.get(userId) === chained) {
      userVerificationLocks.delete(userId);
    }
  }
}

/**
 * Generates a 256-bit CSPRNG token and its SHA-256 hex digest.
 * Only `tokenHash` is persisted in `email_verifications.token`.
 */
export function generateVerificationToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(TOKEN_RANDOM_BYTES).toString('base64url');
  const tokenHash = hashVerificationToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashVerificationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Domain-separated signing key for temporary restricted verification sessions.
 * Prevents restricted session JWTs from verifying as normal access tokens.
 */
function derivePendingSessionSecret(baseSecret: string): string {
  return crypto
    .createHmac('sha256', baseSecret)
    .update('goh:pending_email_verification:v1', 'utf8')
    .digest('hex');
}

function getCookieSecureFlag(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
}

/**
 * Issues a short-lived (30m), HttpOnly restricted session cookie exclusively
 * for pending email verification actions. Does not return the raw token.
 */
export function setPendingVerificationCookie(
  res: Response,
  baseJwtSecret: string,
  userId: string,
  email: string
): void {
  const payload: PendingVerificationJwtPayload = {
    sub: userId,
    role: 'USER',
    typ: PENDING_SESSION_TOKEN_TYPE,
    email: email.trim().toLowerCase(),
    jti: crypto.randomUUID()
  };
  const secret = derivePendingSessionSecret(baseJwtSecret);
  const token = jwt.sign(payload, secret, { expiresIn: PENDING_SESSION_TTL_SECONDS });

  res.cookie(PENDING_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getCookieSecureFlag(),
    maxAge: PENDING_SESSION_TTL_SECONDS * 1000,
    path: PENDING_SESSION_COOKIE_PATH
  });
}

export function clearPendingVerificationCookie(res: Response): void {
  res.clearCookie(PENDING_SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getCookieSecureFlag(),
    path: PENDING_SESSION_COOKIE_PATH
  });
}

function isEligiblePendingWorkerRow(row: Record<string, unknown> | null): boolean {
  if (!row) return false;
  if (row.deleted_at) return false;
  if (Boolean(row.is_suspended)) return false;
  if (row.role !== 'USER') return false;
  if (Boolean(row.is_legacy_account)) return false;
  if (Boolean(row.email_verified)) return false;
  if (row.onboarding_status !== 'EMAIL_VERIFICATION_PENDING') return false;
  return true;
}

/**
 * Validates the temporary restricted session cookie against the current DB record.
 * Never accepts normal `goh_session` cookies or Bearer tokens.
 */
export async function resolvePendingVerificationUser(
  req: Request,
  baseJwtSecret: string
): Promise<PendingVerificationUser | null> {
  const cookieToken = req.cookies?.[PENDING_SESSION_COOKIE_NAME];
  if (typeof cookieToken !== 'string' || !cookieToken) {
    return null;
  }

  let decoded: PendingVerificationJwtPayload;
  try {
    const secret = derivePendingSessionSecret(baseJwtSecret);
    const verified = jwt.verify(cookieToken, secret);
    if (!verified || typeof verified !== 'object') {
      return null;
    }
    const candidate = verified as Partial<PendingVerificationJwtPayload>;
    if (
      candidate.typ !== PENDING_SESSION_TOKEN_TYPE ||
      candidate.role !== 'USER' ||
      typeof candidate.sub !== 'string' ||
      !candidate.sub ||
      typeof candidate.email !== 'string' ||
      !candidate.email
    ) {
      return null;
    }
    decoded = candidate as PendingVerificationJwtPayload;
  } catch {
    return null;
  }

  const db = await getDb();
  const row = queryOne<Record<string, unknown>>(
    db,
    `SELECT id, email, full_name, role, email_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
     FROM users WHERE id = ?`,
    [decoded.sub]
  );
  if (!isEligiblePendingWorkerRow(row)) {
    return null;
  }

  const currentEmail = String(row!.email).trim().toLowerCase();
  if (currentEmail !== decoded.email.trim().toLowerCase()) {
    return null;
  }

  return {
    id: String(row!.id),
    email: currentEmail,
    fullName: String(row!.full_name),
    role: 'USER',
    emailVerified: false,
    isLegacyAccount: false,
    onboardingStatus: 'EMAIL_VERIFICATION_PENDING'
  };
}

function getRateLimitStatus(
  db: Database,
  userId: string,
  nowMs: number
):
  | { ok: true }
  | { ok: false; code: 'COOLDOWN_ACTIVE' | 'HOURLY_LIMIT_REACHED'; retryAfterSeconds: number; error: string } {
  const oneHourAgoIso = new Date(nowMs - RESEND_WINDOW_MS).toISOString();
  const recentRows = queryAll<{ created_at: string }>(
    db,
    `SELECT created_at
     FROM email_verifications
     WHERE user_id = ?
       AND created_at IS NOT NULL
       AND created_at >= ?
     ORDER BY created_at DESC`,
    [userId, oneHourAgoIso]
  );

  if (recentRows.length > 0) {
    const latestMs = Date.parse(recentRows[0].created_at);
    if (Number.isFinite(latestMs)) {
      const elapsed = nowMs - latestMs;
      if (elapsed >= 0 && elapsed < RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000));
        return {
          ok: false,
          code: 'COOLDOWN_ACTIVE',
          retryAfterSeconds,
          error: `Please wait ${retryAfterSeconds} seconds before requesting another verification email.`
        };
      }
    }
  }

  if (recentRows.length >= RESEND_MAX_PER_HOUR) {
    const oldestInWindowMs = Date.parse(recentRows[recentRows.length - 1].created_at);
    const retryAfterSeconds = Number.isFinite(oldestInWindowMs)
      ? Math.max(1, Math.ceil((oldestInWindowMs + RESEND_WINDOW_MS - nowMs) / 1000))
      : 3600;
    return {
      ok: false,
      code: 'HOURLY_LIMIT_REACHED',
      retryAfterSeconds,
      error: 'Too many verification emails requested. Please try again later.'
    };
  }

  return { ok: true };
}

function invalidateActiveTokensForUser(
  db: Database,
  userId: string,
  nowIso: string,
  excludeVerificationId?: string
): void {
  if (excludeVerificationId) {
    runStmt(
      db,
      `UPDATE email_verifications
       SET invalidated_at = ?
       WHERE user_id = ?
         AND id != ?
         AND used_at IS NULL
         AND invalidated_at IS NULL`,
      [nowIso, userId, excludeVerificationId]
    );
    return;
  }

  runStmt(
    db,
    `UPDATE email_verifications
     SET invalidated_at = ?
     WHERE user_id = ?
       AND used_at IS NULL
       AND invalidated_at IS NULL`,
    [nowIso, userId]
  );
}

function recordDeliveryOutcome(
  db: Database,
  verificationId: string,
  deliveryStatus: 'SENT' | 'FAILED',
  sanitizedError: string | null,
  failedAtIso?: string
): void {
  try {
    if (deliveryStatus === 'SENT') {
      runStmt(
        db,
        `UPDATE email_verifications
         SET delivery_status = 'SENT',
             last_error = NULL
         WHERE id = ?`,
        [verificationId]
      );
    } else {
      // Only update this specific row; COALESCE protects any prior invalidation timestamp.
      runStmt(
        db,
        `UPDATE email_verifications
         SET delivery_status = 'FAILED',
             last_error = ?,
             invalidated_at = COALESCE(invalidated_at, ?)
         WHERE id = ?`,
        [sanitizedError || 'Email delivery failed.', failedAtIso || new Date().toISOString(), verificationId]
      );
    }
    persistDb();
  } catch {
    // Avoid throwing internal DB errors or exposing sensitive context after delivery attempt.
  }
}

/**
 * Verifies a single-use email verification token atomically.
 * Never modifies phone verification status or phone numbers.
 */
export function verifyEmailToken(
  db: Database,
  rawToken: string
): VerifyTokenResult {
  const tokenHash = hashVerificationToken(rawToken.trim());
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  class RollbackVerifyError extends Error {
    public readonly result: VerifyTokenResult;
    constructor(result: VerifyTokenResult) {
      super(result.ok ? 'ok' : result.code);
      this.result = result;
    }
  }

  try {
    return runTransaction(db, (): VerifyTokenResult => {
      const verif = queryOne<Record<string, unknown>>(
        db,
        `SELECT id, user_id, token, sent_email, expires_at, used_at, invalidated_at
         FROM email_verifications
         WHERE token = ?`,
        [tokenHash]
      );

      if (!verif || !timingSafeEqualHex(String(verif.token), tokenHash)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_TOKEN',
          error: 'This verification link is invalid or has expired.'
        };
      }

      if (verif.used_at) {
        return {
          ok: false,
          status: 400,
          code: 'TOKEN_ALREADY_USED',
          error: 'This verification link has already been used.'
        };
      }

      if (verif.invalidated_at) {
        return {
          ok: false,
          status: 400,
          code: 'TOKEN_INVALIDATED',
          error: 'This verification link is no longer valid. Please request a new one.'
        };
      }

      const expiresAtStr = String(verif.expires_at || '');
      const expiresAtMs = Date.parse(expiresAtStr);
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
        return {
          ok: false,
          status: 400,
          code: 'TOKEN_EXPIRED',
          error: 'This verification link has expired. Please request a new one.'
        };
      }

      const userId = String(verif.user_id);
      const user = queryOne<Record<string, unknown>>(
        db,
        `SELECT id, email, role, email_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
         FROM users
         WHERE id = ?`,
        [userId]
      );

      if (!isEligiblePendingWorkerRow(user)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_TOKEN',
          error: 'This verification link is invalid or has expired.'
        };
      }

      const sentEmail = String(verif.sent_email || '').trim().toLowerCase();
      const currentEmail = String(user!.email).trim().toLowerCase();
      if (!sentEmail || sentEmail !== currentEmail) {
        return {
          ok: false,
          status: 400,
          code: 'EMAIL_MISMATCH',
          error: 'This verification link does not match your current email address.'
        };
      }

      const verifId = String(verif.id);
      runStmt(
        db,
        `UPDATE email_verifications
         SET used_at = ?
         WHERE id = ?
           AND token = ?
           AND used_at IS NULL
           AND invalidated_at IS NULL
           AND expires_at > ?`,
        [nowIso, verifId, tokenHash, nowIso]
      );
      if (db.getRowsModified() !== 1) {
        throw new RollbackVerifyError({
          ok: false,
          status: 400,
          code: 'TOKEN_ALREADY_USED',
          error: 'This verification link has already been used.'
        });
      }

      invalidateActiveTokensForUser(db, userId, nowIso, verifId);

      runStmt(
        db,
        `UPDATE users
         SET email_verified = 1,
             email_verified_at = ?,
             onboarding_status = 'PHONE_VERIFICATION_PENDING',
             updated_at = ?
         WHERE id = ?
           AND role = 'USER'
           AND is_legacy_account = 0
           AND email_verified = 0
           AND LOWER(email) = LOWER(?)
           AND deleted_at IS NULL
           AND is_suspended = 0`,
        [nowIso, nowIso, userId, currentEmail]
      );
      if (db.getRowsModified() !== 1) {
        throw new RollbackVerifyError({
          ok: false,
          status: 400,
          code: 'INVALID_TOKEN',
          error: 'This verification link is invalid or has expired.'
        });
      }

      return {
        ok: true,
        userId,
        email: currentEmail,
        emailVerifiedAt: nowIso,
        onboardingStatus: 'PHONE_VERIFICATION_PENDING'
      };
    });
  } catch (err) {
    if (err instanceof RollbackVerifyError) {
      return err.result;
    }
    throw err;
  }
}

/**
 * Issues a new verification token for an eligible pending worker inside a DB transaction,
 * then sends the email outside the transaction and persists delivery_status / last_error.
 */
export async function issueAndSendVerificationEmail(
  db: Database,
  params: {
    userId: string;
    expectedEmail: string;
    enforceCooldownAndQuota: boolean;
  },
  deps: VerificationEmailDeps = {}
): Promise<ResendVerificationResult> {
  return withUserVerificationLock(params.userId, async () => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + EMAIL_VERIFICATION_TTL_MS).toISOString();
    const verificationId = `ev_${crypto.randomUUID()}`;
    const { rawToken, tokenHash } = generateVerificationToken();

    let recipientEmail = '';
    let recipientName = '';

    const txOutcome = runTransaction(
      db,
      ():
        | { ok: true; email: string; fullName: string }
        | { ok: false; result: ResendVerificationResult } => {
        const user = queryOne<Record<string, unknown>>(
          db,
          `SELECT id, email, full_name, role, email_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
           FROM users WHERE id = ?`,
          [params.userId]
        );
        if (!isEligiblePendingWorkerRow(user)) {
          return {
            ok: false,
            result: {
              ok: false,
              status: 403,
              code: 'NOT_ELIGIBLE',
              emailSent: false,
              error: 'This account is not eligible for email verification resend.'
            }
          };
        }

        const currentEmail = String(user!.email).trim().toLowerCase();
        if (currentEmail !== params.expectedEmail.trim().toLowerCase()) {
          return {
            ok: false,
            result: {
              ok: false,
              status: 403,
              code: 'NOT_ELIGIBLE',
              emailSent: false,
              error: 'This session is no longer valid for the current email address.'
            }
          };
        }

        if (params.enforceCooldownAndQuota) {
          const limitCheck = getRateLimitStatus(db, params.userId, nowMs);
          if (!limitCheck.ok) {
            return {
              ok: false,
              result: {
                ok: false,
                status: 429,
                code: limitCheck.code,
                emailSent: false,
                retryAfterSeconds: limitCheck.retryAfterSeconds,
                error: limitCheck.error
              }
            };
          }
        }

        invalidateActiveTokensForUser(db, params.userId, nowIso);

        runStmt(
          db,
          `INSERT INTO email_verifications (
             id, user_id, token, sent_email, delivery_status, last_error,
             invalidated_at, created_at, expires_at, used_at
           ) VALUES (?, ?, ?, ?, 'PENDING', NULL, NULL, ?, ?, NULL)`,
          [verificationId, params.userId, tokenHash, currentEmail, nowIso, expiresAt]
        );

        return {
          ok: true,
          email: currentEmail,
          fullName: String(user!.full_name || '')
        };
      }
    );

    if (!txOutcome.ok) {
      return txOutcome.result;
    }

    recipientEmail = txOutcome.email;
    recipientName = txOutcome.fullName;

    // Network call intentionally executed outside the DB transaction.
    const sendResult = await sendVerificationEmail(
      {
        to: recipientEmail,
        token: rawToken,
        recipientName,
        expiresInMinutes: 30,
        idempotencyKey: verificationId
      },
      deps.emailOptions,
      deps.emailProvider
    );

    if (sendResult.ok) {
      recordDeliveryOutcome(db, verificationId, 'SENT', null);
      return {
        ok: true,
        status: 200,
        emailSent: true,
        deliveryStatus: 'SENT',
        expiresAt,
        cooldownSeconds: Math.round(RESEND_COOLDOWN_MS / 1000),
        message: 'A new verification email has been sent.'
      };
    }

    recordDeliveryOutcome(db, verificationId, 'FAILED', sendResult.error, new Date().toISOString());
    return {
      ok: false,
      status: sendResult.retryable ? 503 : 502,
      code: 'DELIVERY_FAILED',
      emailSent: false,
      deliveryStatus: 'FAILED',
      retryable: sendResult.retryable,
      error: 'We could not send the verification email right now. Please try again later.'
    };
  });
}

/**
 * Changes the email address for an eligible pending worker after verifying
 * their current password, invalidates old tokens, issues a fresh token hash,
 * and sends a new verification email outside the transaction.
 */
export async function changePendingWorkerEmail(
  db: Database,
  params: {
    userId: string;
    currentEmail: string;
    currentPassword: string;
    newEmail: string;
  },
  deps: VerificationEmailDeps = {}
): Promise<ChangePendingEmailResult> {
  const normalizedNewEmail = params.newEmail.trim().toLowerCase();

  return withUserVerificationLock(params.userId, async () => {
    const userRow = queryOne<Record<string, unknown>>(
      db,
      `SELECT id, email, password_hash, full_name, role, email_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
       FROM users WHERE id = ?`,
      [params.userId]
    );

    if (!isEligiblePendingWorkerRow(userRow)) {
      return {
        ok: false,
        status: 403,
        code: 'NOT_ELIGIBLE',
        emailUpdated: false,
        emailSent: false,
        error: 'Only accounts pending email verification can change their email here.'
      };
    }

    const dbEmail = String(userRow!.email).trim().toLowerCase();
    if (dbEmail !== params.currentEmail.trim().toLowerCase()) {
      return {
        ok: false,
        status: 403,
        code: 'NOT_ELIGIBLE',
        emailUpdated: false,
        emailSent: false,
        error: 'This session is no longer valid for the current email address.'
      };
    }

    const passwordValid = await bcrypt.compare(
      params.currentPassword,
      String(userRow!.password_hash)
    );
    if (!passwordValid) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_PASSWORD',
        emailUpdated: false,
        emailSent: false,
        error: 'Current password is incorrect.'
      };
    }

    if (normalizedNewEmail === dbEmail) {
      return {
        ok: false,
        status: 400,
        code: 'SAME_EMAIL',
        emailUpdated: false,
        emailSent: false,
        error: 'Please enter a different email address.'
      };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + EMAIL_VERIFICATION_TTL_MS).toISOString();
    const verificationId = `ev_${crypto.randomUUID()}`;
    const { rawToken, tokenHash } = generateVerificationToken();

    class UniqueEmailRaceError extends Error {}

    let recipientName = '';
    try {
      const txOutcome = runTransaction(
        db,
        ():
          | { ok: true; fullName: string }
          | { ok: false; result: ChangePendingEmailResult } => {
          const freshUser = queryOne<Record<string, unknown>>(
            db,
            `SELECT id, email, full_name, role, email_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
             FROM users WHERE id = ?`,
            [params.userId]
          );
          if (!isEligiblePendingWorkerRow(freshUser)) {
            return {
              ok: false,
              result: {
                ok: false,
                status: 403,
                code: 'NOT_ELIGIBLE',
                emailUpdated: false,
                emailSent: false,
                error: 'Only accounts pending email verification can change their email here.'
              }
            };
          }

          const oneHourAgoIso = new Date(nowMs - RESEND_WINDOW_MS).toISOString();
          const recentChangeRows = queryAll<{ created_at: string }>(
            db,
            `SELECT created_at
             FROM email_verifications
             WHERE user_id = ?
               AND created_at IS NOT NULL
               AND created_at >= ?
             ORDER BY created_at DESC`,
            [params.userId, oneHourAgoIso]
          );
          if (recentChangeRows.length >= CHANGE_EMAIL_MAX_TOTAL_PER_HOUR) {
            const oldestMs = Date.parse(recentChangeRows[recentChangeRows.length - 1].created_at);
            const retryAfterSeconds = Number.isFinite(oldestMs)
              ? Math.max(1, Math.ceil((oldestMs + RESEND_WINDOW_MS - nowMs) / 1000))
              : 3600;
            return {
              ok: false,
              result: {
                ok: false,
                status: 429,
                code: 'HOURLY_LIMIT_REACHED',
                emailUpdated: false,
                emailSent: false,
                retryAfterSeconds,
                error: 'Too many verification emails requested. Please try again later.'
              }
            };
          }

          const duplicate = queryOne<{ id: string }>(
            db,
            `SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?`,
            [normalizedNewEmail, params.userId]
          );
          if (duplicate) {
            return {
              ok: false,
              result: {
                ok: false,
                status: 409,
                code: 'EMAIL_TAKEN',
                emailUpdated: false,
                emailSent: false,
                error: 'An account with this email address already exists.'
              }
            };
          }

          try {
            runStmt(
              db,
              `UPDATE users
               SET email = ?,
                   email_verified = 0,
                   email_verified_at = NULL,
                   onboarding_status = 'EMAIL_VERIFICATION_PENDING',
                   updated_at = ?
               WHERE id = ?
                 AND role = 'USER'
                 AND is_legacy_account = 0
                 AND email_verified = 0
                 AND deleted_at IS NULL
                 AND is_suspended = 0`,
              [normalizedNewEmail, nowIso, params.userId]
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (/UNIQUE constraint failed/i.test(message)) {
              throw new UniqueEmailRaceError();
            }
            throw err;
          }

          if (db.getRowsModified() !== 1) {
            return {
              ok: false,
              result: {
                ok: false,
                status: 403,
                code: 'NOT_ELIGIBLE',
                emailUpdated: false,
                emailSent: false,
                error: 'Only accounts pending email verification can change their email here.'
              }
            };
          }

          invalidateActiveTokensForUser(db, params.userId, nowIso);

          runStmt(
            db,
            `INSERT INTO email_verifications (
               id, user_id, token, sent_email, delivery_status, last_error,
               invalidated_at, created_at, expires_at, used_at
             ) VALUES (?, ?, ?, ?, 'PENDING', NULL, NULL, ?, ?, NULL)`,
            [verificationId, params.userId, tokenHash, normalizedNewEmail, nowIso, expiresAt]
          );

          return {
            ok: true,
            fullName: String(freshUser!.full_name || '')
          };
        }
      );

      if (!txOutcome.ok) {
        return txOutcome.result;
      }
      recipientName = txOutcome.fullName;
    } catch (err) {
      if (err instanceof UniqueEmailRaceError) {
        return {
          ok: false,
          status: 409,
          code: 'EMAIL_TAKEN',
          emailUpdated: false,
          emailSent: false,
          error: 'An account with this email address already exists.'
        };
      }
      throw err;
    }

    // Network call intentionally executed outside the DB transaction.
    const sendResult = await sendVerificationEmail(
      {
        to: normalizedNewEmail,
        token: rawToken,
        recipientName,
        expiresInMinutes: 30,
        idempotencyKey: verificationId
      },
      deps.emailOptions,
      deps.emailProvider
    );

    if (sendResult.ok) {
      recordDeliveryOutcome(db, verificationId, 'SENT', null);
      return {
        ok: true,
        status: 200,
        emailUpdated: true,
        emailSent: true,
        deliveryStatus: 'SENT',
        email: normalizedNewEmail,
        expiresAt,
        cooldownSeconds: Math.round(RESEND_COOLDOWN_MS / 1000),
        message: 'Email address updated. Please check your inbox to verify it.'
      };
    }

    recordDeliveryOutcome(db, verificationId, 'FAILED', sendResult.error, new Date().toISOString());
    return {
      ok: false,
      status: sendResult.retryable ? 503 : 502,
      code: 'DELIVERY_FAILED',
      emailUpdated: true,
      emailSent: false,
      deliveryStatus: 'FAILED',
      email: normalizedNewEmail,
      retryable: sendResult.retryable,
      error:
        'Your email address was updated, but we could not send the verification email right now. Please try resending it.'
    };
  });
}
