import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getDb, queryOne } from './db.ts';

export const PENDING_PHONE_SESSION_COOKIE_NAME = 'goh_pending_phone_verification';
export const PENDING_PHONE_SESSION_TOKEN_TYPE = 'pending_phone_verification';
export const PENDING_PHONE_SESSION_TTL_SECONDS = 30 * 60;
export const PENDING_PHONE_SESSION_COOKIE_PATH = '/api/auth';

export interface PendingPhoneVerificationJwtPayload {
  sub: string;
  role: 'USER';
  typ: typeof PENDING_PHONE_SESSION_TOKEN_TYPE;
  email: string;
  emailVerifiedAt: string;
  jti: string;
  exp?: number;
}

export interface PendingPhoneVerificationUser {
  id: string;
  email: string;
  fullName: string;
  role: 'USER';
  emailVerified: true;
  emailVerifiedAt: string;
  phoneVerified: false;
  isLegacyAccount: false;
  onboardingStatus: 'PHONE_VERIFICATION_PENDING';
  jti: string;
}

// Bounded in-memory revocation map (jti -> expiry epoch ms) for immediate logout/completion
// revocation as defense-in-depth alongside live DB status validation.
const revokedPendingPhoneJtis = new Map<string, number>();
const MAX_REVOKED_ENTRIES = 10_000;

function pruneRevokedJtis(nowMs: number = Date.now()): void {
  for (const [jti, expMs] of revokedPendingPhoneJtis) {
    if (expMs <= nowMs) {
      revokedPendingPhoneJtis.delete(jti);
    }
  }
  if (revokedPendingPhoneJtis.size > MAX_REVOKED_ENTRIES) {
    const excess = revokedPendingPhoneJtis.size - MAX_REVOKED_ENTRIES;
    let removed = 0;
    for (const key of revokedPendingPhoneJtis.keys()) {
      revokedPendingPhoneJtis.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function revokePendingPhoneJti(jti: string, expSeconds?: number): void {
  if (!jti) return;
  const nowMs = Date.now();
  pruneRevokedJtis(nowMs);
  const expMs =
    typeof expSeconds === 'number' && Number.isFinite(expSeconds)
      ? Math.max(nowMs + 1000, expSeconds * 1000)
      : nowMs + PENDING_PHONE_SESSION_TTL_SECONDS * 1000;
  revokedPendingPhoneJtis.set(jti, expMs);
}

export function isPendingPhoneJtiRevoked(jti: string): boolean {
  const expMs = revokedPendingPhoneJtis.get(jti);
  if (expMs === undefined) return false;
  if (expMs <= Date.now()) {
    revokedPendingPhoneJtis.delete(jti);
    return false;
  }
  return true;
}

/**
 * Domain-separated signing key for short-lived restricted phone-verification handoff sessions.
 * Ensures these cookies cannot verify as normal access tokens or email-pending tokens.
 */
function derivePendingPhoneSessionSecret(baseSecret: string): string {
  return crypto
    .createHmac('sha256', baseSecret)
    .update('goh:pending_phone_verification:v1', 'utf8')
    .digest('hex');
}

function getCookieSecureFlag(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
}

function isEligiblePendingPhoneWorkerRow(row: Record<string, unknown> | null): boolean {
  if (!row) return false;
  if (row.deleted_at) return false;
  if (Boolean(row.is_suspended)) return false;
  if (row.role !== 'USER') return false;
  if (Boolean(row.is_legacy_account)) return false;
  if (!Boolean(row.email_verified)) return false;
  if (Boolean(row.phone_verified)) return false;
  if (row.onboarding_status !== 'PHONE_VERIFICATION_PENDING') return false;
  if (!row.email_verified_at) return false;
  return true;
}

/**
 * Issues a short-lived (30m), HttpOnly restricted session cookie scoped strictly to
 * /api/auth for completing phone verification right after email verification.
 */
export function setPendingPhoneVerificationCookie(
  res: Response,
  baseJwtSecret: string,
  params: {
    userId: string;
    email: string;
    emailVerifiedAt: string;
  }
): string {
  const jti = crypto.randomUUID();
  const payload: PendingPhoneVerificationJwtPayload = {
    sub: params.userId,
    role: 'USER',
    typ: PENDING_PHONE_SESSION_TOKEN_TYPE,
    email: params.email.trim().toLowerCase(),
    emailVerifiedAt: params.emailVerifiedAt,
    jti
  };
  const secret = derivePendingPhoneSessionSecret(baseJwtSecret);
  const token = jwt.sign(payload, secret, {
    algorithm: 'HS256',
    expiresIn: PENDING_PHONE_SESSION_TTL_SECONDS
  });

  res.cookie(PENDING_PHONE_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getCookieSecureFlag(),
    maxAge: PENDING_PHONE_SESSION_TTL_SECONDS * 1000,
    path: PENDING_PHONE_SESSION_COOKIE_PATH
  });

  return jti;
}

export function clearPendingPhoneVerificationCookie(res: Response): void {
  res.clearCookie(PENDING_PHONE_SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getCookieSecureFlag(),
    path: PENDING_PHONE_SESSION_COOKIE_PATH
  });
}

function verifyPendingPhoneJwt(
  cookieToken: string,
  baseJwtSecret: string
): PendingPhoneVerificationJwtPayload | null {
  try {
    const secret = derivePendingPhoneSessionSecret(baseJwtSecret);
    const verified = jwt.verify(cookieToken, secret, { algorithms: ['HS256'] });
    if (!verified || typeof verified !== 'object') {
      return null;
    }
    const candidate = verified as Partial<PendingPhoneVerificationJwtPayload>;
    if (
      candidate.typ !== PENDING_PHONE_SESSION_TOKEN_TYPE ||
      candidate.role !== 'USER' ||
      typeof candidate.sub !== 'string' ||
      !candidate.sub ||
      typeof candidate.email !== 'string' ||
      !candidate.email ||
      typeof candidate.emailVerifiedAt !== 'string' ||
      !candidate.emailVerifiedAt ||
      typeof candidate.jti !== 'string' ||
      !candidate.jti
    ) {
      return null;
    }
    return candidate as PendingPhoneVerificationJwtPayload;
  } catch {
    return null;
  }
}

/**
 * If a valid restricted phone-verification cookie is present on the request,
 * records its jti as revoked so replaying the token later is immediately rejected.
 */
export function revokePendingPhoneSessionFromRequest(
  req: Request,
  baseJwtSecret: string
): void {
  const cookieToken = req.cookies?.[PENDING_PHONE_SESSION_COOKIE_NAME];
  if (typeof cookieToken !== 'string' || !cookieToken) {
    return;
  }
  const decoded = verifyPendingPhoneJwt(cookieToken, baseJwtSecret);
  if (decoded) {
    revokePendingPhoneJti(decoded.jti, decoded.exp);
  }
}

/**
 * Validates the restricted phone-verification handoff cookie against revocation
 * state and the live database record. Never accepts goh_session, email-pending
 * cookies, or Authorization Bearer tokens.
 */
export async function resolvePendingPhoneVerificationUser(
  req: Request,
  baseJwtSecret: string
): Promise<PendingPhoneVerificationUser | null> {
  const cookieToken = req.cookies?.[PENDING_PHONE_SESSION_COOKIE_NAME];
  if (typeof cookieToken !== 'string' || !cookieToken) {
    return null;
  }

  const decoded = verifyPendingPhoneJwt(cookieToken, baseJwtSecret);
  if (!decoded) {
    return null;
  }
  if (isPendingPhoneJtiRevoked(decoded.jti)) {
    return null;
  }

  const db = await getDb();
  const row = queryOne<Record<string, unknown>>(
    db,
    `SELECT id, email, full_name, role, email_verified, email_verified_at,
            phone_verified, is_legacy_account, onboarding_status, is_suspended, deleted_at
     FROM users
     WHERE id = ?`,
    [decoded.sub]
  );
  if (!isEligiblePendingPhoneWorkerRow(row)) {
    return null;
  }

  const currentEmail = String(row!.email).trim().toLowerCase();
  if (currentEmail !== decoded.email.trim().toLowerCase()) {
    return null;
  }

  const currentEmailVerifiedAt = String(row!.email_verified_at);
  if (currentEmailVerifiedAt !== decoded.emailVerifiedAt) {
    return null;
  }

  return {
    id: String(row!.id),
    email: currentEmail,
    fullName: String(row!.full_name),
    role: 'USER',
    emailVerified: true,
    emailVerifiedAt: currentEmailVerifiedAt,
    phoneVerified: false,
    isLegacyAccount: false,
    onboardingStatus: 'PHONE_VERIFICATION_PENDING',
    jti: decoded.jti
  };
}
