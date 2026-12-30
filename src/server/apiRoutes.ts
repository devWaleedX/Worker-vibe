import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import {
  getDb,
  persistDb,
  queryAll,
  queryOne,
  runStmt,
  runTransaction,
  hydrateOpportunityRow,
  getFullApplicantProfile
} from './db.ts';
import { queryCache } from './cache.ts';
import { evaluateOpportunityMatch } from './recommendationEngine.ts';
import type { EmailProviderAdapter, EmailServiceOptions } from './emailService.ts';
import {
  PENDING_SESSION_COOKIE_NAME,
  changePendingWorkerEmail,
  clearPendingVerificationCookie,
  issueAndSendVerificationEmail,
  resolvePendingVerificationUser,
  setPendingVerificationCookie,
  verifyEmailToken,
  type PendingVerificationUser
} from './emailVerification.ts';
import {
  changePendingPhoneAndSendOtp,
  getPhoneVerificationStatus,
  sendPhoneOtp,
  verifyPhoneOtp,
  type PhoneVerificationDeps
} from './phoneVerification.ts';
import {
  PENDING_PHONE_SESSION_COOKIE_NAME,
  clearPendingPhoneVerificationCookie,
  resolvePendingPhoneVerificationUser,
  revokePendingPhoneJti,
  revokePendingPhoneSessionFromRequest,
  setPendingPhoneVerificationCookie
} from './pendingPhoneSession.ts';
import {
  confirmRegistrationFeeDemo,
  getRegistrationFeeStatus
} from './registrationFee.ts';
import {
  IDENTITY_ALLOWED_DOCUMENT_TYPES,
  IDENTITY_MAX_SINGLE_UPLOAD_REQUEST_BYTES,
  IDENTITY_MAX_SUBMIT_REQUEST_BYTES,
  MultipartValidationError,
  checkIdentityVerificationEligibility,
  deleteWorkerIdentityDocument,
  getRequiredDocumentCategories,
  getWorkerIdentityHistory,
  getWorkerIdentityOcrDiagnostics,
  getWorkerIdentityStatus,
  isDevIdentityTestingAllowed,
  parseIdentityMultipartRequest,
  readWorkerOwnIdentityDocument,
  submitWorkerIdentityVerification,
  uploadWorkerIdentityDocument,
  upsertWorkerIdentityDraft,
  type IdentityVerificationDeps
} from './identityVerification.ts';
import {
  DEPENDENT_USER_TABLES,
  DEV_RESET_CONFIRMATION_PHRASE,
  DEV_RESET_CSRF_HEADER,
  DEV_RESET_CSRF_HEADER_VALUE,
  DEV_RESET_KEY_HEADER,
  deleteAllConfirmedTestAccounts,
  inspectDevTestAccounts,
  isDevBulkResetEnabled,
  verifyDevResetSecret,
  type DevResetCaller
} from './devTestReset.ts';
import {
  deleteUserIdentityDatabaseRecordsTx,
  drainPendingIdentityStorageDeletions,
  getDefaultIdentityStorageDeletionAdapter
} from './identityAccountCleanup.ts';
import {
  companyRegisterSchema,
  loginSchema,
  opportunityInputSchema,
  internalApplicationSchema,
  reportOpportunitySchema,
  newsletterSchema,
  paidProjectInputSchema,
  projectProposalSchema,
  workerAccountCreationSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  changePendingEmailSchema,
  sendPhoneOtpSchema,
  verifyPhoneOtpSchema,
  changePendingPhoneSchema
} from '../shared/validation.ts';
import { normalizePhoneToE164 } from '../shared/phone.ts';
import {
  buildOnboardingDeadlineInfo,
  isRegistrationFeeExemptAccount,
  isRegistrationFeePaid,
  type AuthUser,
  type FullApplicantProfile,
  type IdentityDocumentType,
  type IdentityVerificationStatus,
  type OnboardingStatus,
  type PaidProjectRecord,
  type PlatformStats,
  type ProjectProposalRecord,
  type RegistrationFeeCurrency,
  type RegistrationFeeMode,
  type RegistrationFeeStatus,
  type UserRole
} from '../shared/types.ts';

function mapPaidProject(row: Record<string, unknown>): PaidProjectRecord {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    summary: String(row.summary),
    description: String(row.description),
    category: String(row.category),
    budgetType: row.budget_type as PaidProjectRecord['budgetType'],
    budgetMin: Number(row.budget_min),
    budgetMax: Number(row.budget_max),
    currency: String(row.currency),
    duration: String(row.duration),
    deadline: row.deadline ? String(row.deadline) : null,
    skills: JSON.parse(String(row.skills_json || '[]')) as string[],
    status: row.status as PaidProjectRecord['status'],
    createdAt: String(row.created_at),
    viewsCount: Number(row.views_count),
    proposalCount: Number(row.proposal_count || 0),
    companyId: String(row.company_id),
    companyName: String(row.company_name),
    companySlug: String(row.company_slug),
    companyLogo: row.company_logo ? String(row.company_logo) : null,
    companyCountry: String(row.company_country),
    companyIndustry: String(row.company_industry),
    companyVerified: Boolean(row.company_verified)
  };
}

function scorePaidProjectMatch(
  profile: FullApplicantProfile,
  project: PaidProjectRecord
): Pick<PaidProjectRecord, 'matchScore' | 'matchReasons'> {
  const projectSkills = project.skills.map((skill) => skill.toLowerCase().trim()).filter(Boolean);
  const profileSkills = profile.skills.map((skill) => skill.name.toLowerCase().trim()).filter(Boolean);
  const matchingSkills = projectSkills.filter((skill) =>
    profileSkills.some((profileSkill) => profileSkill === skill)
  );
  const skillScore = projectSkills.length
    ? Math.round((matchingSkills.length / projectSkills.length) * 60)
    : 0;

  const interestPhrases = [
    profile.headline,
    profile.fieldOfStudy || '',
    ...profile.preferences.careerInterests
  ]
    .map((value) => value.toLowerCase().trim())
    .filter((value) => value.length >= 3);
  const projectText = [
    project.title,
    project.summary,
    project.category,
    project.description,
    ...project.skills
  ]
    .join(' ')
    .toLowerCase();
  const matchingInterests = interestPhrases.filter((interest) => projectText.includes(interest));
  const interestScore = interestPhrases.length
    ? Math.round((matchingInterests.length / interestPhrases.length) * 25)
    : 0;

  const stopWords = new Set([
    'about', 'across', 'after', 'also', 'and', 'are', 'from', 'have', 'into',
    'more', 'over', 'that', 'their', 'this', 'with', 'your'
  ]);
  const profileText = [
    profile.headline,
    profile.fieldOfStudy || '',
    profile.summary,
    ...profile.preferences.careerInterests,
    ...profile.experiences.map((experience) => `${experience.jobTitle} ${experience.description}`),
    ...profile.cvVersions.map((version) => `${version.targetTrack} ${version.skillsCsv}`)
  ]
    .join(' ')
    .toLowerCase();
  const profileTerms = [...new Set(
    profileText.split(/[^a-z0-9+#.]+/).filter((term) => term.length >= 4 && !stopWords.has(term))
  )];
  const matchingTerms = profileTerms.filter((term) => projectText.includes(term));
  const textScore = Math.min(10, matchingTerms.length * 2);

  const preferredCountries = profile.preferences.preferredCountries.map((country) =>
    country.toLowerCase()
  );
  const countryMatch =
    preferredCountries.includes(project.companyCountry.toLowerCase()) ||
    profile.user.country.toLowerCase() === project.companyCountry.toLowerCase();
  const locationScore = countryMatch ? 5 : 0;
  const reasons: string[] = [];
  if (matchingSkills.length) {
    reasons.push(`${matchingSkills.length} matching ${matchingSkills.length === 1 ? 'skill' : 'skills'}`);
  }
  if (matchingInterests.length) reasons.push('matches your interests');
  if (countryMatch) reasons.push('in a preferred location');

  return {
    matchScore: Math.min(100, skillScore + interestScore + textScore + locationScore),
    matchReasons: reasons
  };
}

const JWT_SECRET = process.env.JWT_ACCESS_SECRET || 'goh-dev-jwt-secret-key-2026-secure';
const COOKIE_NAME = 'goh_session';

interface JwtPayload {
  sub: string;
  role: UserRole;
  typ?: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

interface PendingVerificationRequest extends Request {
  pendingUser?: PendingVerificationUser;
}

interface PhoneVerificationActorRequest extends Request {
  phoneActor?: {
    userId: string;
    viaRestrictedSession: boolean;
    pendingPhoneJti?: string;
  };
}

export interface ApiRouterOptions {
  emailOptions?: EmailServiceOptions;
  emailProvider?: EmailProviderAdapter;
  phoneVerificationDeps?: PhoneVerificationDeps;
  identityVerificationDeps?: IdentityVerificationDeps;
}

// Lightweight rate limiter for auth endpoints
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxReqs: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || 'local';
    const key = `${req.path}:${ip}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxReqs) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    bucket.count += 1;
    next();
  };
}

function scopedRateLimit(scope: string, maxReqs: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    const key = `${scope}:${ip}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxReqs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        code: 'IP_RATE_LIMIT_REACHED',
        retryAfterSeconds,
        error: 'Too many requests from this network. Please wait and try again.'
      });
      return;
    }
    bucket.count += 1;
    next();
  };
}

function scopedUserRateLimit(scope: string, maxReqs: number, windowMs: number) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const actor = req.user?.id || req.ip || req.socket.remoteAddress || 'local';
    const key = `${scope}:user:${actor}`;
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxReqs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        code: 'RATE_LIMIT_REACHED',
        retryAfterSeconds,
        error: 'Too many requests. Please wait and try again.'
      });
      return;
    }
    bucket.count += 1;
    next();
  };
}

function requireSameOriginWhenPresent(req: Request, res: Response, next: NextFunction) {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    next();
    return;
  }
  const forwardedHost = req.get('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = (forwardedHost || req.get('host') || '').trim().toLowerCase();
  if (!hostHeader) {
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return;
  }
  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    if (originHost !== hostHeader) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return;
  }
  next();
}

function setSessionCookie(res: Response, userId: string, role: UserRole): string {
  const token = jwt.sign({ sub: userId, role }, JWT_SECRET, { expiresIn: '7d' });
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
  return token;
}

async function resolveAuthUser(req: Request): Promise<AuthUser | null> {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  const headerAuth = req.headers.authorization;
  const bearerToken = headerAuth?.startsWith('Bearer ') ? headerAuth.slice(7) : null;
  const token = cookieToken || bearerToken;
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as JwtPayload;
    // Reject temporary restricted verification tokens or any unknown token type.
    if (decoded.typ && decoded.typ !== 'access') return null;
    const db = await getDb();
    const row = queryOne<Record<string, unknown>>(
      db,
      `SELECT id, email, full_name, role, country, email_verified, email_verified_at,
              phone_verified, is_legacy_account, onboarding_status,
              registration_fee_status, registration_fee_mode,
              registration_fee_amount_cents, registration_fee_currency,
              registration_fee_updated_at,
              identity_verification_status, registration_fee_paid_at,
              onboarding_deadline_at, onboarding_completed_at,
              is_suspended, deleted_at
       FROM users WHERE id = ?`,
      [decoded.sub]
    );
    if (!row || row.deleted_at || Boolean(row.is_suspended)) return null;

    const isLegacyAccount = Boolean(row.is_legacy_account);
    const emailVerified = Boolean(row.email_verified);
    if (row.role === 'USER' && !isLegacyAccount && !emailVerified) {
      return null;
    }

    let companyId: string | null = null;
    let companySlug: string | null = null;
    if (row.role === 'COMPANY') {
      const cm = queryOne<{ company_id: string; slug: string }>(
        db,
        `SELECT cm.company_id, c.slug
         FROM company_members cm
         JOIN companies c ON c.id = cm.company_id
         WHERE cm.user_id = ? LIMIT 1`,
        [String(row.id)]
      );
      companyId = cm?.company_id ?? null;
      companySlug = cm?.slug ?? null;
    }

    return {
      id: String(row.id),
      email: String(row.email),
      fullName: String(row.full_name),
      role: row.role as UserRole,
      country: String(row.country),
      emailVerified,
      emailVerifiedAt: row.email_verified_at ? String(row.email_verified_at) : null,
      phoneVerified: Boolean(row.phone_verified),
      isLegacyAccount,
      onboardingStatus: row.onboarding_status
        ? (String(row.onboarding_status) as OnboardingStatus)
        : undefined,
      registrationFeeStatus: row.registration_fee_status
        ? (String(row.registration_fee_status) as RegistrationFeeStatus)
        : undefined,
      registrationFeeMode: row.registration_fee_mode
        ? (String(row.registration_fee_mode) as RegistrationFeeMode)
        : undefined,
      registrationFeeAmountCents:
        row.registration_fee_amount_cents !== undefined && row.registration_fee_amount_cents !== null
          ? Number(row.registration_fee_amount_cents)
          : undefined,
      registrationFeeCurrency: row.registration_fee_currency
        ? (String(row.registration_fee_currency) as RegistrationFeeCurrency)
        : undefined,
      registrationFeeUpdatedAt: row.registration_fee_updated_at
        ? String(row.registration_fee_updated_at)
        : null,
      identityVerificationStatus: row.identity_verification_status
        ? (String(row.identity_verification_status) as IdentityVerificationStatus)
        : 'NOT_STARTED',
      registrationFeePaidAt: row.registration_fee_paid_at
        ? String(row.registration_fee_paid_at)
        : null,
      onboardingDeadlineAt: row.onboarding_deadline_at
        ? String(row.onboarding_deadline_at)
        : null,
      onboardingCompletedAt: row.onboarding_completed_at
        ? String(row.onboarding_completed_at)
        : null,
      companyId,
      companySlug
    };
  } catch {
    return null;
  }
}

function requireAuth(roles?: UserRole[]) {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const user = await resolveAuthUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (roles && !roles.includes(user.role)) {
      res.status(403).json({ error: 'Insufficient role permissions for this resource.' });
      return;
    }
    req.user = user;
    next();
  };
}

function isPhoneVerificationRequired(user: AuthUser): boolean {
  return (
    user.role === 'USER' &&
    !user.isLegacyAccount &&
    Boolean(user.emailVerified) &&
    !user.phoneVerified
  );
}

function sendPhoneVerificationRequired(res: Response, message?: string): void {
  res.status(403).json({
    code: 'PHONE_VERIFICATION_REQUIRED',
    verificationRequired: true,
    onboardingStatus: 'PHONE_VERIFICATION_PENDING',
    error: message || 'Verify your phone number before accessing your dashboard.'
  });
}

function requirePhoneVerifiedIfNewWorker(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.user && isPhoneVerificationRequired(req.user)) {
    sendPhoneVerificationRequired(res);
    return;
  }
  next();
}

function isRegistrationFeeUnpaidForNewWorker(user: AuthUser): boolean {
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    user.registrationFeeStatus !== 'DEMO_COMPLETED' &&
    !isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  );
}

function isDemoOnboardingRestrictedForNewWorker(user: AuthUser): boolean {
  return (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    user.registrationFeeStatus === 'DEMO_COMPLETED' &&
    user.registrationFeeMode === 'DEMO' &&
    !isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  );
}

function sendRegistrationFeeOrOnboardingBlocked(
  res: Response,
  user: AuthUser,
  context: 'dashboard' | 'apply' | 'proposal' | 'notifications'
): boolean {
  if (isRegistrationFeeUnpaidForNewWorker(user)) {
    const errorByContext = {
      dashboard: 'Complete the one-time Worker registration fee before accessing your dashboard.',
      apply: 'Complete the one-time Worker registration fee before submitting applications.',
      proposal: 'Complete the one-time Worker registration fee before sending project proposals.',
      notifications: 'Complete the one-time Worker registration fee before viewing notifications.'
    };
    res.status(403).json({
      code: 'REGISTRATION_FEE_REQUIRED',
      feeRequired: true,
      isPaid: false,
      registrationFeeStatus: user.registrationFeeStatus ?? 'UNPAID',
      registrationFeeMode: user.registrationFeeMode ?? 'NONE',
      error: errorByContext[context]
    });
    return true;
  }

  if (isDemoOnboardingRestrictedForNewWorker(user)) {
    const errorByContext = {
      dashboard:
        'Demo registration fee step completed. No real payment was made. Your Worker dashboard remains restricted until identity verification and professional onboarding are completed.',
      apply:
        'Your Worker account is waiting for identity verification and professional onboarding before submitting applications. No real payment was made.',
      proposal:
        'Your Worker account is waiting for identity verification and professional onboarding before sending project proposals. No real payment was made.',
      notifications:
        'Your Worker account is waiting for identity verification and professional onboarding before accessing notifications. No real payment was made.'
    };
    res.status(403).json({
      code: 'ONBOARDING_REQUIRED',
      feeRequired: false,
      onboardingRequired: true,
      isPaid: false,
      registrationFeeStatus: 'DEMO_COMPLETED',
      registrationFeeMode: 'DEMO',
      error: errorByContext[context]
    });
    return true;
  }

  if (
    !isRegistrationFeeExemptAccount(user) &&
    Boolean(user.emailVerified) &&
    Boolean(user.phoneVerified) &&
    isRegistrationFeePaid(user.registrationFeeStatus, user.registrationFeeMode)
  ) {
    const idvStatus: IdentityVerificationStatus = user.identityVerificationStatus ?? 'NOT_STARTED';
    const deadline = buildOnboardingDeadlineInfo({
      registrationFeeStatus: user.registrationFeeStatus,
      registrationFeeMode: user.registrationFeeMode,
      registrationFeePaidAt: user.registrationFeePaidAt,
      onboardingDeadlineAt: user.onboardingDeadlineAt,
      onboardingCompletedAt: user.onboardingCompletedAt
    });

    if (deadline.isExpired) {
      const preservedNote =
        idvStatus === 'APPROVED'
          ? ' Your previously approved identity verification remains preserved.'
          : '';
      res.status(403).json({
        code: 'ONBOARDING_DEADLINE_EXPIRED',
        feeRequired: true,
        onboardingRequired: true,
        deadlineExpired: true,
        identityVerificationStatus: idvStatus,
        onboardingDeadlineAt: deadline.onboardingDeadlineAt,
        error: `Your 30-day onboarding window has expired. A new real $1 USD registration fee payment is required to start a new 30-day window.${preservedNote}`
      });
      return true;
    }

    if (idvStatus === 'PENDING_REVIEW') {
      const errorByContext = {
        dashboard:
          'Your identity verification is pending review. Dashboard access remains restricted until review is approved and onboarding is completed.',
        apply:
          'Your identity verification is pending review. Applications remain restricted until review is approved and onboarding is completed.',
        proposal:
          'Your identity verification is pending review. Proposals remain restricted until review is approved and onboarding is completed.',
        notifications:
          'Your identity verification is pending review. Notifications remain restricted until review is approved and onboarding is completed.'
      };
      res.status(403).json({
        code: 'IDENTITY_PENDING_REVIEW',
        onboardingRequired: true,
        identityVerificationStatus: idvStatus,
        error: errorByContext[context]
      });
      return true;
    }

    if (idvStatus !== 'APPROVED') {
      const errorByContext = {
        dashboard: 'Complete Worker identity verification before accessing your dashboard.',
        apply: 'Complete Worker identity verification before submitting applications.',
        proposal: 'Complete Worker identity verification before sending project proposals.',
        notifications: 'Complete Worker identity verification before accessing notifications.'
      };
      res.status(403).json({
        code: 'IDENTITY_VERIFICATION_REQUIRED',
        onboardingRequired: true,
        identityVerificationStatus: idvStatus,
        error: errorByContext[context]
      });
      return true;
    }

    if (!user.onboardingCompletedAt) {
      const errorByContext = {
        dashboard:
          'Your identity is approved. Complete Professional Onboarding before accessing your dashboard.',
        apply:
          'Your identity is approved. Complete Professional Onboarding before submitting applications.',
        proposal:
          'Your identity is approved. Complete Professional Onboarding before sending project proposals.',
        notifications:
          'Your identity is approved. Complete Professional Onboarding before accessing notifications.'
      };
      res.status(403).json({
        code: 'PROFESSIONAL_ONBOARDING_REQUIRED',
        onboardingRequired: true,
        identityVerificationStatus: idvStatus,
        error: errorByContext[context]
      });
      return true;
    }
  }

  return false;
}

function requireRegistrationFeeAndOnboardingIfNewWorker(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.user && sendRegistrationFeeOrOnboardingBlocked(res, req.user, 'dashboard')) {
    return;
  }
  next();
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 90);
}

const COUNTRY_COORDS: Record<string, { region: string; lat: number; lng: number }> = {
  Germany: { region: 'Europe', lat: 51.16, lng: 10.45 },
  Switzerland: { region: 'Europe', lat: 46.81, lng: 8.22 },
  Sweden: { region: 'Europe', lat: 60.12, lng: 18.64 },
  'United Kingdom': { region: 'Europe', lat: 55.37, lng: -3.43 },
  Austria: { region: 'Europe', lat: 47.51, lng: 14.55 },
  Canada: { region: 'North America', lat: 56.13, lng: -106.34 },
  'United States': { region: 'North America', lat: 37.09, lng: -95.71 },
  Japan: { region: 'Asia-Pacific', lat: 36.2, lng: 138.25 },
  Singapore: { region: 'Asia-Pacific', lat: 1.35, lng: 103.81 }
};

function requirePendingVerification() {
  return async (req: PendingVerificationRequest, res: Response, next: NextFunction) => {
    const pendingUser = await resolvePendingVerificationUser(req, JWT_SECRET);
    if (!pendingUser) {
      res.status(401).json({
        error: 'A valid pending email verification session is required.'
      });
      return;
    }
    req.pendingUser = pendingUser;
    next();
  };
}

/**
 * Allows either a normal authenticated Worker session (including legacy Workers)
 * or the short-lived restricted phone-verification handoff session issued right
 * after email verification. Rejects Company, Admin, Super Admin, and unverified sessions.
 */
function requirePhoneVerificationActor() {
  return async (req: PhoneVerificationActorRequest, res: Response, next: NextFunction) => {
    const user = await resolveAuthUser(req);
    if (user) {
      if (user.role !== 'USER') {
        res.status(403).json({ error: 'Insufficient role permissions for this resource.' });
        return;
      }
      req.phoneActor = {
        userId: user.id,
        viaRestrictedSession: false
      };
      next();
      return;
    }

    const pendingPhoneUser = await resolvePendingPhoneVerificationUser(req, JWT_SECRET);
    if (pendingPhoneUser) {
      req.phoneActor = {
        userId: pendingPhoneUser.id,
        viaRestrictedSession: true,
        pendingPhoneJti: pendingPhoneUser.jti
      };
      next();
      return;
    }

    res.status(401).json({ error: 'Authentication required.' });
  };
}

export function createApiRouter(options: ApiRouterOptions = {}): express.Router {
  const router = express.Router();
  const verificationEmailDeps = {
    emailOptions: options.emailOptions,
    emailProvider: options.emailProvider
  };
  const phoneVerificationDeps = options.phoneVerificationDeps ?? {};
  const identityDeps = options.identityVerificationDeps;
  const attachDevIdentityTestingFlag = <T extends AuthUser>(user: T): T => {
    const allowed =
      isDevIdentityTestingAllowed(identityDeps?.env ?? process.env) &&
      user.role === 'USER' &&
      !Boolean(user.isLegacyAccount) &&
      Boolean(user.emailVerified) &&
      Boolean(user.phoneVerified);
    return allowed ? { ...user, devIdentityTestingAllowed: true } : user;
  };

  // ============================================================================
  // 1. AUTHENTICATION & SESSION MANAGEMENT
  // ============================================================================
  router.get('/auth/me', async (req, res) => {
    const user = await resolveAuthUser(req);
    res.json({ user: user ? attachDevIdentityTestingFlag(user) : null });
  });

  router.post('/auth/register/applicant', rateLimit(15, 60_000), async (req, res) => {
    const parsed = workerAccountCreationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
      return;
    }

    const { fullName, email, password, country, phone, phoneCountry } = parsed.data;
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedName = fullName.trim();
    const residenceCountry = country.trim();

    // Defensive server-side E.164 normalization before persistence.
    const phoneCheck = normalizePhoneToE164(phone, phoneCountry);
    if (!phoneCheck.ok) {
      res.status(400).json({ error: phoneCheck.error });
      return;
    }
    const normalizedPhoneE164 = phoneCheck.e164;

    const db = await getDb();
    const existing = queryOne<{ id: string }>(
      db,
      `SELECT id FROM users WHERE LOWER(email) = LOWER(?)`,
      [normalizedEmail]
    );
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const existingVerifiedPhone = queryOne<{ id: string }>(
      db,
      `SELECT id FROM users WHERE verified_phone_e164 = ?`,
      [normalizedPhoneE164]
    );
    if (existingVerifiedPhone) {
      res.status(409).json({
        error: 'This phone number cannot be used for a new account. Please use a different number or sign in.'
      });
      return;
    }

    const userId = `usr_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const passwordHash = await bcrypt.hash(password, 10);

    try {
      runTransaction(db, () => {
        const duplicateInTx = queryOne<{ id: string }>(
          db,
          `SELECT id FROM users WHERE LOWER(email) = LOWER(?)`,
          [normalizedEmail]
        );
        if (duplicateInTx) {
          throw new Error('UNIQUE_EMAIL_CONFLICT');
        }

        const duplicateVerifiedPhoneInTx = queryOne<{ id: string }>(
          db,
          `SELECT id FROM users WHERE verified_phone_e164 = ?`,
          [normalizedPhoneE164]
        );
        if (duplicateVerifiedPhoneInTx) {
          throw new Error('UNIQUE_VERIFIED_PHONE_CONFLICT');
        }

        runStmt(
          db,
          `INSERT INTO users (
             id, email, password_hash, full_name, role, country,
             email_verified, email_verified_at,
             phone_e164, verified_phone_e164, phone_verified, phone_verified_at,
             is_legacy_account, onboarding_status, is_suspended, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'USER', ?, 0, NULL, ?, NULL, 0, NULL, 0, 'EMAIL_VERIFICATION_PENDING', 0, ?, ?)`,
          [
            userId,
            normalizedEmail,
            passwordHash,
            normalizedName,
            residenceCountry,
            normalizedPhoneE164,
            now,
            now
          ]
        );
        // Never copy country of residence into nationality or fabricate profile defaults.
        runStmt(
          db,
          `INSERT INTO user_profiles (
             id, user_id, nationality, highest_degree, field_of_study, years_of_experience, updated_at
           ) VALUES (?, ?, NULL, NULL, NULL, NULL, ?)`,
          [`prof_${crypto.randomUUID()}`, userId, now]
        );
        runStmt(
          db,
          `INSERT INTO user_preferences (id, user_id, preferred_countries, updated_at)
           VALUES (?, ?, '', ?)`,
          [`pref_${crypto.randomUUID()}`, userId, now]
        );
        runStmt(
          db,
          `INSERT INTO notifications (id, user_id, type, title, message, action_url, is_read, created_at)
           VALUES (?, ?, 'WELCOME', 'Welcome to Global Opportunity Hub', 'Verify your email address to activate your account and complete your profile.', '/verify-email', 0, ?)`,
          [`notif_${crypto.randomUUID()}`, userId, now]
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'UNIQUE_VERIFIED_PHONE_CONFLICT') {
        res.status(409).json({
          error: 'This phone number cannot be used for a new account. Please use a different number or sign in.'
        });
        return;
      }
      if (msg === 'UNIQUE_EMAIL_CONFLICT' || /UNIQUE constraint failed/i.test(msg)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      res.status(500).json({ error: 'Unable to create account right now.' });
      return;
    }

    queryCache.invalidatePrefix('stats:');

    // Clear any stale normal or phone-handoff session cookie and issue only the restricted pending email cookie.
    revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
    res.clearCookie(COOKIE_NAME, { path: '/' });
    clearPendingPhoneVerificationCookie(res);
    setPendingVerificationCookie(res, JWT_SECRET, userId, normalizedEmail);

    // Token issuance commits first; Resend network call runs outside any DB transaction.
    const sendResult = await issueAndSendVerificationEmail(
      db,
      {
        userId,
        expectedEmail: normalizedEmail,
        enforceCooldownAndQuota: false
      },
      verificationEmailDeps
    );

    const pendingUserPayload = {
      id: userId,
      email: normalizedEmail,
      fullName: normalizedName,
      role: 'USER' as const,
      country: residenceCountry,
      emailVerified: false,
      emailVerifiedAt: null,
      phoneVerified: false,
      isLegacyAccount: false,
      onboardingStatus: 'EMAIL_VERIFICATION_PENDING' as const
    };

    if (sendResult.ok) {
      res.status(201).json({
        verificationRequired: true,
        emailSent: true,
        deliveryStatus: 'SENT',
        expiresAt: sendResult.expiresAt,
        cooldownSeconds: sendResult.cooldownSeconds,
        message: 'Account created. Please check your email to verify your address.',
        user: pendingUserPayload
      });
      return;
    }

    res.status(201).json({
      verificationRequired: true,
      emailSent: false,
      deliveryStatus: 'FAILED',
      retryable: sendResult.retryable,
      message:
        'Account created, but we could not send the verification email right now. Please try resending it.',
      user: pendingUserPayload
    });
  });

  router.post('/auth/register/company', rateLimit(15, 60_000), async (req, res) => {
    const parsed = companyRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
      return;
    }

    const { companyName, officialEmail, website, country, city, industry, description, password } =
      parsed.data;
    const db = await getDb();
    const existing = queryOne<{ id: string }>(
      db,
      `SELECT id FROM users WHERE LOWER(email) = LOWER(?)`,
      [officialEmail]
    );
    if (existing) {
      res.status(409).json({ error: 'An account with this official email already exists.' });
      return;
    }

    const userId = `usr_comp_${Date.now()}`;
    const companyId = `comp_${Date.now()}`;
    const compSlug = `${slugify(companyName)}-${Date.now().toString().slice(-4)}`;
    const now = new Date().toISOString();
    const passwordHash = await bcrypt.hash(password, 10);

    runTransaction(db, () => {
      runStmt(
        db,
        `INSERT INTO users (id, email, password_hash, full_name, role, country, email_verified, onboarding_status, is_suspended, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'COMPANY', ?, 1, 'NOT_APPLICABLE', 0, ?, ?)`,
        [userId, officialEmail.trim().toLowerCase(), passwordHash, companyName.trim(), country, now, now]
      );
      runStmt(
        db,
        `INSERT INTO companies (id, name, slug, official_email, website, country, city, industry, description, is_verified, approval_status, is_suspended, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING', 0, ?, ?)`,
        [
          companyId,
          companyName.trim(),
          compSlug,
          officialEmail.trim().toLowerCase(),
          website,
          country,
          city || '',
          industry,
          description,
          now,
          now
        ]
      );
      runStmt(
        db,
        `INSERT INTO company_members (id, company_id, user_id, member_role, created_at) VALUES (?, ?, ?, 'OWNER', ?)`,
        [`cm_${Date.now()}`, companyId, userId, now]
      );
    });

    queryCache.invalidatePrefix('stats:');
    if (req.cookies?.[PENDING_SESSION_COOKIE_NAME]) {
      clearPendingVerificationCookie(res);
    }
    if (req.cookies?.[PENDING_PHONE_SESSION_COOKIE_NAME]) {
      revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
      clearPendingPhoneVerificationCookie(res);
    }
    const token = setSessionCookie(res, userId, 'COMPANY');
    res.status(201).json({
      token,
      user: {
        id: userId,
        email: officialEmail.trim().toLowerCase(),
        fullName: companyName.trim(),
        role: 'COMPANY' as const,
        country,
        emailVerified: true,
        companyId,
        companySlug: compSlug
      }
    });
  });

  router.post('/auth/login', rateLimit(25, 60_000), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid email and password.' });
      return;
    }

    const db = await getDb();
    const row = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM users WHERE LOWER(email) = LOWER(?) AND deleted_at IS NULL`,
      [parsed.data.email.trim()]
    );
    if (!row) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (Boolean(row.is_suspended)) {
      res.status(403).json({ error: 'This account has been suspended by platform moderation.' });
      return;
    }

    const match = await bcrypt.compare(parsed.data.password, String(row.password_hash));
    if (!match) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const role = row.role as UserRole;
    const isLegacyAccount = Boolean(row.is_legacy_account);
    const emailVerified = Boolean(row.email_verified);
    const onboardingStatus = row.onboarding_status
      ? (String(row.onboarding_status) as OnboardingStatus)
      : undefined;

    if (role === 'USER' && !isLegacyAccount && !emailVerified) {
      revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
      res.clearCookie(COOKIE_NAME, { path: '/' });
      clearPendingPhoneVerificationCookie(res);
      setPendingVerificationCookie(res, JWT_SECRET, String(row.id), String(row.email));
      res.status(403).json({
        code: 'EMAIL_VERIFICATION_REQUIRED',
        verificationRequired: true,
        onboardingStatus: 'EMAIL_VERIFICATION_PENDING',
        email: String(row.email),
        error: 'Please verify your email address before signing in.'
      });
      return;
    }

    revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
    clearPendingVerificationCookie(res);
    clearPendingPhoneVerificationCookie(res);
    const token = setSessionCookie(res, String(row.id), role);

    let companyId: string | null = null;
    let companySlug: string | null = null;
    if (role === 'COMPANY') {
      const cm = queryOne<{ company_id: string; slug: string }>(
        db,
        `SELECT cm.company_id, c.slug
         FROM company_members cm
         JOIN companies c ON c.id = cm.company_id
         WHERE cm.user_id = ? LIMIT 1`,
        [String(row.id)]
      );
      companyId = cm?.company_id ?? null;
      companySlug = cm?.slug ?? null;
    }

    res.json({
      token,
      user: attachDevIdentityTestingFlag({
        id: String(row.id),
        email: String(row.email),
        fullName: String(row.full_name),
        role,
        country: String(row.country),
        emailVerified,
        emailVerifiedAt: row.email_verified_at ? String(row.email_verified_at) : null,
        phoneVerified: Boolean(row.phone_verified),
        isLegacyAccount,
        onboardingStatus,
        registrationFeeStatus: row.registration_fee_status
          ? (String(row.registration_fee_status) as RegistrationFeeStatus)
          : undefined,
        registrationFeeMode: row.registration_fee_mode
          ? (String(row.registration_fee_mode) as RegistrationFeeMode)
          : undefined,
        registrationFeeAmountCents:
          row.registration_fee_amount_cents !== undefined && row.registration_fee_amount_cents !== null
            ? Number(row.registration_fee_amount_cents)
            : undefined,
        registrationFeeCurrency: row.registration_fee_currency
          ? (String(row.registration_fee_currency) as RegistrationFeeCurrency)
          : undefined,
        registrationFeeUpdatedAt: row.registration_fee_updated_at
          ? String(row.registration_fee_updated_at)
          : null,
        identityVerificationStatus: row.identity_verification_status
          ? (String(row.identity_verification_status) as IdentityVerificationStatus)
          : 'NOT_STARTED',
        registrationFeePaidAt: row.registration_fee_paid_at
          ? String(row.registration_fee_paid_at)
          : null,
        onboardingDeadlineAt: row.onboarding_deadline_at
          ? String(row.onboarding_deadline_at)
          : null,
        onboardingCompletedAt: row.onboarding_completed_at
          ? String(row.onboarding_completed_at)
          : null,
        companyId,
        companySlug
      })
    });
  });

  router.post('/auth/logout', (req, res) => {
    revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
    res.clearCookie(COOKIE_NAME, { path: '/' });
    clearPendingVerificationCookie(res);
    clearPendingPhoneVerificationCookie(res);
    res.json({ success: true });
  });

  // ============================================================================
  // 1B. EMAIL VERIFICATION WORKFLOW (Phase 2, Step 3)
  // ============================================================================
  router.post(
    '/auth/verify-email',
    requireSameOriginWhenPresent,
    rateLimit(20, 60_000),
    async (req, res) => {
      const parsed = verifyEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'INVALID_TOKEN',
          error: 'This verification link is invalid or has expired.'
        });
        return;
      }

      try {
        const db = await getDb();
        const result = verifyEmailToken(db, parsed.data.token);
        if (!result.ok) {
          res.status(result.status).json({
            code: result.code,
            error: result.error
          });
          return;
        }

        // Prevent duplicate or stale sessions: revoke any old handoff cookie, clear pending email
        // and any stale normal session cookie, then issue only the restricted phone-verification cookie.
        revokePendingPhoneSessionFromRequest(req, JWT_SECRET);
        clearPendingVerificationCookie(res);
        res.clearCookie(COOKIE_NAME, { path: '/' });
        setPendingPhoneVerificationCookie(res, JWT_SECRET, {
          userId: result.userId,
          email: result.email,
          emailVerifiedAt: result.emailVerifiedAt
        });

        res.status(200).json({
          success: true,
          verified: true,
          onboardingStatus: result.onboardingStatus,
          phoneVerificationSessionIssued: true,
          redirectTo: '/verify-phone',
          message: 'Email address verified successfully. Please verify your phone number to continue.'
        });
      } catch {
        res.status(500).json({ error: 'Unable to verify email address right now.' });
      }
    }
  );

  router.post(
    '/auth/resend-verification',
    rateLimit(20, 60_000),
    requirePendingVerification(),
    async (req: PendingVerificationRequest, res) => {
      const parsed = resendVerificationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
        return;
      }

      try {
        const db = await getDb();
        const pendingUser = req.pendingUser!;
        // Always send to the authenticated pending account's DB email, never body.email.
        const result = await issueAndSendVerificationEmail(
          db,
          {
            userId: pendingUser.id,
            expectedEmail: pendingUser.email,
            enforceCooldownAndQuota: true
          },
          verificationEmailDeps
        );

        if (!result.ok) {
          if (result.retryAfterSeconds !== undefined) {
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
          }
          res.status(result.status).json({
            success: false,
            code: result.code,
            emailSent: false,
            deliveryStatus: result.deliveryStatus,
            retryable: result.retryable,
            retryAfterSeconds: result.retryAfterSeconds,
            error: result.error
          });
          return;
        }

        res.status(200).json({
          success: true,
          emailSent: true,
          deliveryStatus: result.deliveryStatus,
          expiresAt: result.expiresAt,
          cooldownSeconds: result.cooldownSeconds,
          message: result.message
        });
      } catch {
        res.status(500).json({ error: 'Unable to resend verification email right now.' });
      }
    }
  );

  router.post(
    '/auth/change-pending-email',
    rateLimit(10, 60_000),
    requirePendingVerification(),
    async (req: PendingVerificationRequest, res) => {
      const parsed = changePendingEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
        return;
      }

      try {
        const db = await getDb();
        const pendingUser = req.pendingUser!;
        const result = await changePendingWorkerEmail(
          db,
          {
            userId: pendingUser.id,
            currentEmail: pendingUser.email,
            currentPassword: parsed.data.currentPassword,
            newEmail: parsed.data.newEmail
          },
          verificationEmailDeps
        );

        // Rotate the restricted session cookie when email changed so retries target the new email.
        if (result.emailUpdated && result.email) {
          setPendingVerificationCookie(res, JWT_SECRET, pendingUser.id, result.email);
        }

        if (!result.ok) {
          if (result.retryAfterSeconds !== undefined) {
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
          }
          res.status(result.status).json({
            success: false,
            code: result.code,
            emailUpdated: result.emailUpdated,
            emailSent: false,
            deliveryStatus: result.deliveryStatus,
            email: result.email,
            retryable: result.retryable,
            retryAfterSeconds: result.retryAfterSeconds,
            error: result.error
          });
          return;
        }

        res.status(200).json({
          success: true,
          emailUpdated: true,
          emailSent: true,
          deliveryStatus: result.deliveryStatus,
          email: result.email,
          expiresAt: result.expiresAt,
          cooldownSeconds: result.cooldownSeconds,
          message: result.message
        });
      } catch {
        res.status(500).json({ error: 'Unable to update email address right now.' });
      }
    }
  );

  // ============================================================================
  // 1C. PHONE VERIFICATION WORKFLOW (Phase 3, Step 3)
  // SMS-only OTP via TextBee REST API. Strictly Worker-only.
  // ============================================================================
  router.get(
    '/auth/phone/status',
    scopedRateLimit('phone-status-min', 30, 60_000),
    requirePhoneVerificationActor(),
    async (req: PhoneVerificationActorRequest, res) => {
      try {
        const db = await getDb();
        const result = getPhoneVerificationStatus(db, req.phoneActor!.userId, phoneVerificationDeps);
        if (!result.ok) {
          res.status(result.status).json({
            code: result.code,
            error: result.error
          });
          return;
        }
        res.status(200).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to load phone verification status right now.' });
      }
    }
  );

  router.post(
    '/auth/phone/send-otp',
    requireSameOriginWhenPresent,
    scopedRateLimit('phone-send-auth-guard', 30, 60_000),
    requirePhoneVerificationActor(),
    scopedRateLimit('phone-send-min', 5, 60_000),
    scopedRateLimit('phone-send-hour', 10, 60 * 60_000),
    async (req: PhoneVerificationActorRequest, res) => {
      const parsed = sendPhoneOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'INVALID_PHONE',
          error: parsed.error.issues[0]?.message || 'Enter a valid phone number.'
        });
        return;
      }

      try {
        const db = await getDb();
        const result = await sendPhoneOtp(
          db,
          {
            userId: req.phoneActor!.userId,
            phone: parsed.data.phone,
            phoneCountry: parsed.data.phoneCountry
          },
          phoneVerificationDeps
        );

        if (!result.ok) {
          if (result.retryAfterSeconds !== undefined) {
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
          }
          res.status(result.status).json({
            success: false,
            code: result.code,
            smsSent: false,
            deliveryStatus: result.deliveryStatus,
            retryable: result.retryable,
            retryAfterSeconds: result.retryAfterSeconds,
            error: result.error
          });
          return;
        }

        res.status(200).json({
          success: true,
          smsSent: true,
          deliveryStatus: result.deliveryStatus,
          channel: result.channel,
          maskedPhone: result.maskedPhone,
          expiresAt: result.expiresAt,
          cooldownSeconds: result.cooldownSeconds,
          remainingAttempts: result.remainingAttempts,
          message: result.message
        });
      } catch {
        res.status(500).json({ error: 'Unable to send verification code right now.' });
      }
    }
  );

  router.post(
    '/auth/phone/verify-otp',
    requireSameOriginWhenPresent,
    scopedRateLimit('phone-verify-auth-guard', 30, 60_000),
    requirePhoneVerificationActor(),
    scopedRateLimit('phone-verify-min', 10, 60_000),
    async (req: PhoneVerificationActorRequest, res) => {
      const parsed = verifyPhoneOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'INVALID_OTP',
          error: parsed.error.issues[0]?.message || 'Enter the 6-digit verification code.'
        });
        return;
      }

      try {
        const db = await getDb();
        const actor = req.phoneActor!;
        const result = verifyPhoneOtp(
          db,
          {
            userId: actor.userId,
            code: parsed.data.code
          },
          phoneVerificationDeps
        );

        if (!result.ok) {
          if (
            actor.viaRestrictedSession &&
            (result.code === 'ALREADY_VERIFIED' || result.code === 'NOT_ELIGIBLE')
          ) {
            if (actor.pendingPhoneJti) {
              revokePendingPhoneJti(actor.pendingPhoneJti);
            }
            clearPendingPhoneVerificationCookie(res);
          }
          res.status(result.status).json({
            success: false,
            verified: false,
            code: result.code,
            remainingAttempts: result.remainingAttempts,
            error: result.error
          });
          return;
        }

        // Complete the restricted handoff safely without upgrading an email-link session
        // into a full password-authenticated session cookie.
        if (actor.viaRestrictedSession) {
          if (actor.pendingPhoneJti) {
            revokePendingPhoneJti(actor.pendingPhoneJti);
          }
          clearPendingPhoneVerificationCookie(res);
          res.status(200).json({
            success: true,
            verified: true,
            phoneVerifiedAt: result.phoneVerifiedAt,
            maskedPhone: result.maskedPhone,
            onboardingStatus: result.onboardingStatus,
            sessionTransition: 'LOGIN_REQUIRED',
            message: 'Phone number verified successfully. Please sign in to continue onboarding.'
          });
          return;
        }

        clearPendingPhoneVerificationCookie(res);
        res.status(200).json({
          success: true,
          verified: true,
          phoneVerifiedAt: result.phoneVerifiedAt,
          maskedPhone: result.maskedPhone,
          onboardingStatus: result.onboardingStatus,
          sessionTransition: 'AUTHENTICATED',
          message: result.message
        });
      } catch {
        res.status(500).json({ error: 'Unable to verify phone number right now.' });
      }
    }
  );

  router.post(
    '/auth/phone/change-pending-phone',
    requireSameOriginWhenPresent,
    scopedRateLimit('phone-change-auth-guard', 30, 60_000),
    requirePhoneVerificationActor(),
    scopedRateLimit('phone-change-min', 5, 60_000),
    scopedRateLimit('phone-change-hour', 10, 60 * 60_000),
    async (req: PhoneVerificationActorRequest, res) => {
      const parsed = changePendingPhoneSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'INVALID_INPUT',
          error: parsed.error.issues[0]?.message || 'Invalid phone change request.'
        });
        return;
      }

      try {
        const db = await getDb();
        const result = await changePendingPhoneAndSendOtp(
          db,
          {
            userId: req.phoneActor!.userId,
            currentPassword: parsed.data.currentPassword,
            phone: parsed.data.phone,
            phoneCountry: parsed.data.phoneCountry
          },
          phoneVerificationDeps
        );

        if (!result.ok) {
          if (result.code !== 'INVALID_PASSWORD' && result.retryAfterSeconds !== undefined) {
            res.setHeader('Retry-After', String(result.retryAfterSeconds));
          }
          res.status(result.status).json({
            success: false,
            code: result.code,
            smsSent: false,
            deliveryStatus: result.code === 'INVALID_PASSWORD' ? undefined : result.deliveryStatus,
            retryable: result.code === 'INVALID_PASSWORD' ? undefined : result.retryable,
            retryAfterSeconds:
              result.code === 'INVALID_PASSWORD' ? undefined : result.retryAfterSeconds,
            error: result.error
          });
          return;
        }

        res.status(200).json({
          success: true,
          smsSent: true,
          deliveryStatus: result.deliveryStatus,
          channel: result.channel,
          maskedPhone: result.maskedPhone,
          expiresAt: result.expiresAt,
          cooldownSeconds: result.cooldownSeconds,
          remainingAttempts: result.remainingAttempts,
          message: result.message
        });
      } catch {
        res.status(500).json({ error: 'Unable to update phone number right now.' });
      }
    }
  );

  // ============================================================================
  // 1D. WORKER $1 USD REGISTRATION FEE — DEMO MODE ONLY (Phase 4, Step 3)
  // No real payment processing. Requires REGISTRATION_FEE_DEMO_MODE=true to confirm.
  // ============================================================================
  router.get(
    '/auth/registration-fee/status',
    scopedRateLimit('reg-fee-status-min', 30, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const result = getRegistrationFeeStatus(db, req.user!.id, identityDeps?.env);
        if (!result.ok) {
          res.status(result.status).json({
            code: result.code,
            error: result.error
          });
          return;
        }
        res.status(200).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to load registration fee status right now.' });
      }
    }
  );

  router.post(
    '/auth/registration-fee/demo-confirm',
    requireSameOriginWhenPresent,
    scopedRateLimit('reg-fee-demo-auth-guard', 30, 60_000),
    requireAuth(['USER']),
    scopedRateLimit('reg-fee-demo-min', 10, 60_000),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');

      // Strictly reject any payload fields (never accept card, bank, token,
      // transaction, amount, currency, status, or mode details).
      const rawBody: unknown = req.body === undefined || req.body === null ? {} : req.body;
      if (
        typeof rawBody !== 'object' ||
        Array.isArray(rawBody) ||
        Object.keys(rawBody as Record<string, unknown>).length > 0
      ) {
        res.status(400).json({
          code: 'UNEXPECTED_PAYMENT_PAYLOAD',
          realPaymentProcessed: false,
          error:
            'Demo confirmation does not accept card, bank, payment token, transaction, or custom fee details.'
        });
        return;
      }

      try {
        const db = await getDb();
        const result = confirmRegistrationFeeDemo(
          db,
          req.user!.id,
          undefined,
          identityDeps?.env
        );
        if (!result.ok) {
          res.status(result.status).json({
            success: false,
            code: result.code,
            alreadyCompleted: result.alreadyCompleted,
            demoMode: result.demoMode,
            realPaymentProcessed: result.realPaymentProcessed ?? false,
            isPaid: result.isPaid,
            status: result.feeStatus,
            mode: result.mode,
            amountCents: result.amountCents,
            currency: result.currency,
            updatedAt: result.updatedAt,
            ...(result.devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {}),
            error: result.error
          });
          return;
        }
        res.status(200).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to record demo registration fee confirmation right now.' });
      }
    }
  );

  // ============================================================================
  // 1E. WORKER IDENTITY VERIFICATION APIS (Phase 5, Step 4)
  // Worker-only, email+phone verified, real PAID/LIVE registration fee required.
  // No Admin review UI, no frontend pages, no paid KYC API calls.
  // ============================================================================
  const ALLOWED_IDENTITY_META_KEYS = new Set([
    'documentType',
    'legalFullName',
    'dateOfBirth',
    'documentCountry',
    'documentNumber'
  ]);

  const rejectUnexpectedIdentityKeys = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    return Object.keys(raw as Record<string, unknown>).every((k) =>
      ALLOWED_IDENTITY_META_KEYS.has(k)
    );
  };

  router.get(
    '/auth/identity/status',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-status-auth', 60, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const result = getWorkerIdentityStatus(db, req.user!.id, identityDeps);
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to load identity verification status right now.' });
      }
    }
  );

  router.get(
    '/auth/identity/history',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-history-auth', 60, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const result = getWorkerIdentityHistory(db, req.user!.id, identityDeps);
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to load identity submission history right now.' });
      }
    }
  );

  router.get(
    '/auth/identity/ocr-diagnostics',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-ocr-diagnostics-auth', 60, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const result = getWorkerIdentityOcrDiagnostics(db, req.user!.id, identityDeps);
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to load OCR diagnostics right now.' });
      }
    }
  );

  router.get(
    '/auth/identity/requirements',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-requirements-auth', 60, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const elig = checkIdentityVerificationEligibility(db, req.user!.id, identityDeps);
        if (!elig.ok) {
          res.status(elig.status).json({ code: elig.code, error: elig.error });
          return;
        }
        const rawType = typeof req.query.documentType === 'string'
          ? req.query.documentType.trim().toUpperCase()
          : '';
        if (rawType && !IDENTITY_ALLOWED_DOCUMENT_TYPES.includes(rawType as IdentityDocumentType)) {
          res.status(400).json({
            code: 'INVALID_DOCUMENT_TYPE',
            error: 'Supported document types are NATIONAL_ID, PASSPORT, and DRIVERS_LICENSE.'
          });
          return;
        }
        res.status(200).json({
          requiredDocuments: getRequiredDocumentCategories(
            rawType ? (rawType as IdentityDocumentType) : undefined
          )
        });
      } catch {
        res.status(500).json({ error: 'Unable to load document requirements right now.' });
      }
    }
  );

  router.post(
    '/auth/identity/draft',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-draft-auth', 40, 60_000),
    requireAuth(['USER']),
    scopedUserRateLimit('identity-draft-write', 15, 60_000),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!rejectUnexpectedIdentityKeys(req.body)) {
        res.status(400).json({
          code: 'UNEXPECTED_FIELD',
          error: 'Only documentType, legalFullName, dateOfBirth, documentCountry, and documentNumber are accepted.'
        });
        return;
      }

      try {
        const db = await getDb();
        const body = req.body as Record<string, unknown>;
        const result = upsertWorkerIdentityDraft(
          db,
          req.user!.id,
          {
            documentType: body.documentType,
            legalFullName: body.legalFullName,
            dateOfBirth: body.dateOfBirth,
            documentCountry: body.documentCountry,
            documentNumber: body.documentNumber
          },
          identityDeps
        );
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to save identity verification details right now.' });
      }
    }
  );

  router.post(
    '/auth/identity/documents',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-upload-auth', 60, 60_000),
    requireAuth(['USER']),
    scopedUserRateLimit('identity-upload-write', 20, 60_000),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const elig = checkIdentityVerificationEligibility(db, req.user!.id, identityDeps);
        if (!elig.ok) {
          res.status(elig.status).json({ code: elig.code, error: elig.error });
          return;
        }

        const parsed = await parseIdentityMultipartRequest(req, {
          maxFiles: 1,
          maxTotalBytes: IDENTITY_MAX_SINGLE_UPLOAD_REQUEST_BYTES,
          allowedFileFields: ['file', 'document']
        });

        if (parsed.files.length !== 1) {
          res.status(400).json({
            code: 'FILE_REQUIRED',
            error: 'Upload exactly one document image per request.'
          });
          return;
        }

        const allowedTextKeys = new Set(['kind', 'documentType', 'replace']);
        for (const key of Object.keys(parsed.fields)) {
          if (!allowedTextKeys.has(key)) {
            res.status(400).json({
              code: 'UNEXPECTED_FIELD',
              error: 'Unexpected form field in document upload.'
            });
            return;
          }
        }

        const uploadedFile = parsed.files[0];
        const replace = parsed.fields.replace === 'true';
        const result = await uploadWorkerIdentityDocument({
          db,
          userId: req.user!.id,
          kindRaw: parsed.fields.kind,
          documentTypeRaw: parsed.fields.documentType,
          replace,
          file: {
            buffer: uploadedFile.buffer,
            declaredMimeType: uploadedFile.declaredMimeType,
            originalFileName: uploadedFile.originalFileName
          },
          deps: identityDeps
        });

        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch (err) {
        if (err instanceof MultipartValidationError) {
          res.status(err.status).json({ code: err.code, error: err.message });
          return;
        }
        res.status(500).json({ error: 'Unable to upload identity document right now.' });
      }
    }
  );

  router.get(
    '/auth/identity/documents/:documentId/content',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-doc-read', 40, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      try {
        const documentId = String(req.params.documentId || '').trim();
        if (!/^idoc_[0-9a-f]{24}$/i.test(documentId)) {
          res.status(400).json({ code: 'INVALID_DOCUMENT_ID', error: 'Invalid document ID.' });
          return;
        }
        const db = await getDb();
        const result = await readWorkerOwnIdentityDocument(
          db,
          req.user!.id,
          documentId,
          identityDeps
        );
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        const ext =
          result.mimeType === 'image/png'
            ? 'png'
            : result.mimeType === 'image/webp'
              ? 'webp'
              : 'jpg';
        res.setHeader('Content-Type', result.mimeType);
        res.setHeader('Content-Disposition', `attachment; filename="identity-document.${ext}"`);
        res.status(200).send(result.buffer);
      } catch {
        res.status(500).json({ error: 'Unable to retrieve identity document right now.' });
      }
    }
  );

  router.delete(
    '/auth/identity/documents/:documentId',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-doc-delete', 20, 60_000),
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const documentId = String(req.params.documentId || '').trim();
        if (!/^idoc_[0-9a-f]{24}$/i.test(documentId)) {
          res.status(400).json({ code: 'INVALID_DOCUMENT_ID', error: 'Invalid document ID.' });
          return;
        }
        const db = await getDb();
        const result = await deleteWorkerIdentityDocument(
          db,
          req.user!.id,
          documentId,
          identityDeps
        );
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        res.status(result.status).json(result.data);
      } catch {
        res.status(500).json({ error: 'Unable to delete identity document right now.' });
      }
    }
  );

  router.post(
    '/auth/identity/submit',
    requireSameOriginWhenPresent,
    scopedRateLimit('identity-submit-auth', 40, 60_000),
    requireAuth(['USER']),
    scopedUserRateLimit('identity-submit-write', 10, 60_000),
    async (req: AuthedRequest, res) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const db = await getDb();
        const elig = checkIdentityVerificationEligibility(db, req.user!.id, identityDeps);
        if (!elig.ok) {
          res.status(elig.status).json({ code: elig.code, error: elig.error });
          return;
        }

        const contentType = String(req.headers['content-type'] || '');
        if (/^multipart\/form-data\s*;/i.test(contentType)) {
          const parsed = await parseIdentityMultipartRequest(req, {
            maxFiles: 4,
            maxTotalBytes: IDENTITY_MAX_SUBMIT_REQUEST_BYTES,
            allowedFileFields: [
              'DOCUMENT_FRONT',
              'DOCUMENT_BACK',
              'DOCUMENT_DATA_PAGE',
              'SELFIE'
            ]
          });

          const fieldKeys = Object.keys(parsed.fields);
          for (const key of fieldKeys) {
            if (!ALLOWED_IDENTITY_META_KEYS.has(key)) {
              res.status(400).json({
                code: 'UNEXPECTED_FIELD',
                error: 'Unexpected form field in identity submission.'
              });
              return;
            }
          }

          const hasMeta = fieldKeys.length > 0;
          const result = await submitWorkerIdentityVerification({
            db,
            userId: req.user!.id,
            metadataInput: hasMeta
              ? {
                  documentType: parsed.fields.documentType,
                  legalFullName: parsed.fields.legalFullName,
                  dateOfBirth: parsed.fields.dateOfBirth,
                  documentCountry: parsed.fields.documentCountry,
                  documentNumber: parsed.fields.documentNumber
                }
              : undefined,
            uploadedFiles: parsed.files,
            deps: identityDeps
          });

          if (!result.ok) {
            res.status(result.status).json({
              code: result.code,
              error: result.error,
              ...(result.details ? { details: result.details } : {})
            });
            return;
          }
          res.status(result.status).json(result.data);
          return;
        }

        // JSON submission (uses previously uploaded draft documents)
        const rawBody: unknown = req.body === undefined || req.body === null ? {} : req.body;
        if (typeof rawBody !== 'object' || Array.isArray(rawBody)) {
          res.status(400).json({ code: 'INVALID_BODY', error: 'Invalid request payload.' });
          return;
        }
        const bodyObj = rawBody as Record<string, unknown>;
        const bodyKeys = Object.keys(bodyObj);
        if (bodyKeys.length > 0 && !rejectUnexpectedIdentityKeys(bodyObj)) {
          res.status(400).json({
            code: 'UNEXPECTED_FIELD',
            error: 'Unexpected field in identity submission payload.'
          });
          return;
        }

        const result = await submitWorkerIdentityVerification({
          db,
          userId: req.user!.id,
          metadataInput:
            bodyKeys.length > 0
              ? {
                  documentType: bodyObj.documentType,
                  legalFullName: bodyObj.legalFullName,
                  dateOfBirth: bodyObj.dateOfBirth,
                  documentCountry: bodyObj.documentCountry,
                  documentNumber: bodyObj.documentNumber
                }
              : undefined,
          deps: identityDeps
        });

        if (!result.ok) {
          res.status(result.status).json({
            code: result.code,
            error: result.error,
            ...(result.details ? { details: result.details } : {})
          });
          return;
        }
        res.status(result.status).json(result.data);
      } catch (err) {
        if (err instanceof MultipartValidationError) {
          res.status(err.status).json({ code: err.code, error: err.message });
          return;
        }
        res.status(500).json({ error: 'Unable to submit identity verification right now.' });
      }
    }
  );

  // ============================================================================
  // TEMPORARY DEVELOPMENT-ONLY BULK TEST ACCOUNT RESET UTILITY
  // Unregistered in production and whenever NODE_ENV is undefined.
  // ============================================================================
  if (isDevBulkResetEnabled()) {
    const devDeleteAllSchema = z.object({
      accountIds: z
        .array(
          z
            .string()
            .regex(
              /^usr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
              'Invalid test account ID format.'
            )
        )
        .min(1, 'At least one eligible test account must be selected.')
        .max(50, 'Too many accounts selected in a single reset.'),
      confirmation: z.literal(DEV_RESET_CONFIRMATION_PHRASE)
    });

    const resolveCurrentSessionId = async (req: Request): Promise<string | null> => {
      const authed = await resolveAuthUser(req);
      if (authed) return authed.id;
      const pending = await resolvePendingVerificationUser(req, JWT_SECRET);
      if (pending) return pending.id;
      return null;
    };

    const verifyDevResetCsrf = (req: Request): boolean => {
      const headerVal = String(req.headers[DEV_RESET_CSRF_HEADER] || '');
      if (headerVal !== DEV_RESET_CSRF_HEADER_VALUE) {
        return false;
      }
      const origin = req.headers.origin;
      if (typeof origin === 'string' && origin.trim().length > 0) {
        try {
          const originHost = new URL(origin).host.toLowerCase();
          const forwardedRaw = req.headers['x-forwarded-host'];
          const forwardedHost =
            typeof forwardedRaw === 'string'
              ? forwardedRaw.split(',')[0].trim().toLowerCase()
              : '';
          const requestHost = String(req.headers.host || '').trim().toLowerCase();
          const allowedHosts = [forwardedHost, requestHost].filter(Boolean);
          if (allowedHosts.length === 0 || !allowedHosts.includes(originHost)) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    };

    const authorizeDevOwner = (
      req: Request,
      res: Response
    ): boolean => {
      if (!isDevBulkResetEnabled()) {
        res.status(404).json({ error: 'Not found.' });
        return false;
      }
      if (!verifyDevResetCsrf(req)) {
        res.status(403).json({ error: 'Invalid request origin or missing safety header.' });
        return false;
      }
      const providedKey =
        typeof req.headers[DEV_RESET_KEY_HEADER] === 'string'
          ? req.headers[DEV_RESET_KEY_HEADER]
          : undefined;
      const keyCheck = verifyDevResetSecret(providedKey);
      if (!keyCheck.ok) {
        res.status(keyCheck.status).json({ error: keyCheck.error });
        return false;
      }
      return true;
    };

    router.post('/dev/test-accounts/preview', rateLimit(20, 60_000), async (req, res) => {
      if (!authorizeDevOwner(req, res)) return;
      try {
        const currentSessionId = await resolveCurrentSessionId(req);
        const ownerCaller: DevResetCaller = {
          id: currentSessionId || 'dev_owner',
          email: 'dev-owner@local',
          role: 'ADMIN',
          authType: 'dev_reset_secret'
        };
        const db = await getDb();
        res.status(200).json(inspectDevTestAccounts(db, ownerCaller));
      } catch {
        res.status(500).json({ error: 'Unable to inspect local test accounts.' });
      }
    });

    router.post('/dev/test-accounts/delete-all', rateLimit(10, 60_000), async (req, res) => {
      if (!authorizeDevOwner(req, res)) return;

      const parsed = devDeleteAllSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid deletion confirmation payload.'
        });
        return;
      }

      try {
        const currentSessionId = await resolveCurrentSessionId(req);
        const ownerCaller: DevResetCaller = {
          id: currentSessionId || 'dev_owner',
          email: 'dev-owner@local',
          role: 'ADMIN',
          authType: 'dev_reset_secret'
        };
        const db = await getDb();
        const result = deleteAllConfirmedTestAccounts(
          db,
          ownerCaller,
          parsed.data.accountIds,
          process.env,
          persistDb
        );
        if (!result.ok) {
          res.status(result.status).json({ code: result.code, error: result.error });
          return;
        }
        const cleanupAdapter =
          identityDeps?.storage ?? getDefaultIdentityStorageDeletionAdapter();
        const storageCleanup = await drainPendingIdentityStorageDeletions(db, cleanupAdapter, {
          extraKeys: result.queuedStorageKeys,
          persistFn: persistDb,
          now: identityDeps?.now
        });
        if (result.deletedSelf) {
          res.clearCookie(COOKIE_NAME, { path: '/' });
          clearPendingVerificationCookie(res);
          clearPendingPhoneVerificationCookie(res);
        }
        res.status(200).json({
          success: true,
          deletedAccounts: result.deletedAccounts,
          deletedCounts: result.deletedCounts,
          totalRowsDeleted: result.totalRowsDeleted,
          deletedSelf: result.deletedSelf,
          prunedOrphanedRegistryRows: result.prunedOrphanedRegistryRows,
          storageCleanupComplete: storageCleanup.complete,
          deletedIdentityFiles: storageCleanup.deletedFiles,
          failedStorageDeletions: storageCleanup.failedFiles,
          pendingStorageDeletions: storageCleanup.pendingFiles,
          ...(storageCleanup.complete
            ? {}
            : {
                warning:
                  'Account database records were deleted, but one or more encrypted identity files could not be removed yet. Cleanup remains queued for safe retry.'
              })
        });
      } catch {
        res.status(500).json({ error: 'Unable to delete local test accounts right now.' });
      }
    });
  }

  router.post('/auth/forgot-password', rateLimit(10, 60_000), async (req, res) => {
    const email = String(req.body?.email || '').trim();
    if (!email) {
      res.status(400).json({ error: 'Email is required.' });
      return;
    }
    const db = await getDb();
    const user = queryOne<{ id: string }>(
      db,
      `SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND deleted_at IS NULL`,
      [email]
    );
    let resetToken: string | null = null;
    if (user) {
      resetToken = `rst_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
      const exp = new Date(Date.now() + 3600_000).toISOString();
      runStmt(
        db,
        `INSERT INTO password_resets (id, user_id, token, expires_at) VALUES (?, ?, ?, ?)`,
        [`pr_${Date.now()}`, user.id, resetToken, exp]
      );
      persistDb();
    }
    res.json({
      message: 'If an account exists for that email, a password recovery token has been issued.',
      demoResetToken: resetToken
    });
  });

  router.post('/auth/reset-password', async (req, res) => {
    const { token, newPassword } = req.body || {};
    if (!token || !newPassword || String(newPassword).length < 8) {
      res.status(400).json({ error: 'Valid reset token and 8+ character password required.' });
      return;
    }
    const db = await getDb();
    const pr = queryOne<{ id: string; user_id: string; expires_at: string; used_at: string | null }>(
      db,
      `SELECT * FROM password_resets WHERE token = ?`,
      [String(token)]
    );
    if (!pr || pr.used_at || new Date(pr.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'Reset token is invalid or expired.' });
      return;
    }
    const hash = await bcrypt.hash(String(newPassword), 10);
    const now = new Date().toISOString();
    runTransaction(db, () => {
      runStmt(db, `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, [
        hash,
        now,
        pr.user_id
      ]);
      runStmt(db, `UPDATE password_resets SET used_at = ? WHERE id = ?`, [now, pr.id]);
    });
    res.json({ success: true });
  });

  // ============================================================================
  // 2. PUBLIC PLATFORM STATISTICS, SEARCH & OPPORTUNITY DIRECTORY
  // ============================================================================
  router.get('/stats', async (_req, res) => {
    const cached = queryCache.get<PlatformStats>('stats:public');
    if (cached) {
      res.json(cached);
      return;
    }

    const db = await getDb();
    const publishedRows = queryAll<{ type: string; country: string; category_slug: string }>(
      db,
      `SELECT type, country, category_slug FROM opportunities
       WHERE status = 'PUBLISHED' AND deleted_at IS NULL`
    );

    const categoryCounts: Record<string, number> = { all: publishedRows.length };
    const countryMap = new Map<string, number>();
    let totalJobs = 0;
    let totalScholarships = 0;
    let totalInternships = 0;
    let totalCertifications = 0;

    for (const r of publishedRows) {
      categoryCounts[r.category_slug] = (categoryCounts[r.category_slug] || 0) + 1;
      countryMap.set(r.country, (countryMap.get(r.country) || 0) + 1);
      if (r.type === 'INTERNATIONAL_JOB' || r.type === 'REMOTE_JOB') totalJobs++;
      else if (r.type === 'INTERNATIONAL_INTERNSHIP') totalInternships++;
      else if (
        r.type === 'FREE_CERTIFICATION' ||
        r.type === 'FREE_COURSE' ||
        r.type === 'TRAINING_PROGRAM'
      ) {
        totalCertifications++;
      } else {
        totalScholarships++;
      }
    }

    const verifiedOrgsRow = queryOne<{ cnt: number }>(
      db,
      `SELECT COUNT(DISTINCT organization_name) as cnt FROM opportunities WHERE organization_verified = 1 AND deleted_at IS NULL`
    );
    const usersRow = queryOne<{ cnt: number }>(
      db,
      `SELECT COUNT(*) as cnt FROM users WHERE deleted_at IS NULL`
    );

    const countryCounts = Array.from(countryMap.entries())
      .map(([country, count]) => {
        const meta = COUNTRY_COORDS[country] || { region: 'Global', lat: 20, lng: 0 };
        return { country, count, ...meta };
      })
      .sort((a, b) => b.count - a.count);

    const stats: PlatformStats = {
      totalPublishedOpportunities: publishedRows.length,
      totalJobs,
      totalScholarships,
      totalInternships,
      totalCertifications,
      totalCountries: countryMap.size,
      verifiedOrganizations: Number(verifiedOrgsRow?.cnt || 0),
      totalRegisteredUsers: Number(usersRow?.cnt || 0),
      countryCounts,
      categoryCounts
    };

    queryCache.set('stats:public', stats, 90);
    res.json(stats);
  });

  router.get('/opportunities', async (req, res) => {
    const db = await getDb();
    const user = await resolveAuthUser(req);

    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || '').trim();
    const type = String(req.query.type || '').trim();
    const country = String(req.query.country || '').trim();
    const workMode = String(req.query.workMode || '').trim();
    const fundingType = String(req.query.fundingType || '').trim();
    const degree = String(req.query.degree || '').trim();
    const noExperience = req.query.noExperience === 'true';
    const featuredOnly = req.query.featured === 'true';
    const includeExpired = req.query.includeExpired === 'true';
    const deadlineWindow = String(req.query.deadlineWindow || '').trim(); // '30d', '90d'
    const sort = String(req.query.sort || 'latest');
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 12)));

    const where: string[] = ['deleted_at IS NULL'];
    const params: (string | number | null)[] = [];

    if (includeExpired) {
      where.push(`status IN ('PUBLISHED', 'EXPIRED')`);
    } else {
      where.push(`status = 'PUBLISHED'`);
    }

    if (q) {
      where.push(
        `(LOWER(title) LIKE ? OR LOWER(organization_name) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(country) LIKE ? OR LOWER(city) LIKE ? OR LOWER(field_of_study) LIKE ?)`
      );
      const like = `%${q.toLowerCase()}%`;
      params.push(like, like, like, like, like, like);
    }

    if (category && category !== 'all') {
      if (category === 'jobs-group') {
        where.push(`type IN ('INTERNATIONAL_JOB', 'REMOTE_JOB')`);
      } else if (category === 'scholarships-group') {
        where.push(
          `type IN ('FULLY_FUNDED_SCHOLARSHIP', 'UNDERGRADUATE_SCHOLARSHIP', 'MASTERS_SCHOLARSHIP', 'PHD_SCHOLARSHIP', 'EXCHANGE_PROGRAM', 'FELLOWSHIP')`
        );
      } else if (category === 'certifications-group') {
        where.push(`type IN ('FREE_CERTIFICATION', 'FREE_COURSE', 'TRAINING_PROGRAM')`);
      } else {
        where.push(`category_slug = ?`);
        params.push(category);
      }
    }

    if (type && type !== 'ALL') {
      where.push(`type = ?`);
      params.push(type);
    }

    if (country && country !== 'ALL') {
      where.push(`LOWER(country) = LOWER(?)`);
      params.push(country);
    }

    if (workMode && workMode !== 'ALL') {
      where.push(`work_mode = ?`);
      params.push(workMode);
    }

    if (fundingType && fundingType !== 'ALL') {
      where.push(`funding_type = ?`);
      params.push(fundingType);
    }

    if (degree && degree !== 'ALL') {
      where.push(`(required_degree = ? OR required_degree = 'ANY')`);
      params.push(degree);
    }

    if (noExperience) {
      where.push(`min_experience_years = 0`);
    }

    if (featuredOnly) {
      where.push(`is_featured = 1`);
    }

    if (deadlineWindow === '30d' || deadlineWindow === '90d') {
      const days = deadlineWindow === '30d' ? 30 : 90;
      const maxDate = new Date(Date.now() + days * 86400_000).toISOString();
      where.push(`deadline <= ? AND deadline >= ?`);
      params.push(maxDate, new Date().toISOString());
    }

    let orderBy = 'is_featured DESC, published_at DESC';
    if (sort === 'deadline') orderBy = 'deadline ASC';
    else if (sort === 'popular') orderBy = 'views_count DESC';
    else if (sort === 'latest') orderBy = 'published_at DESC';

    const whereClause = where.join(' AND ');
    const countRow = queryOne<{ total: number }>(
      db,
      `SELECT COUNT(*) as total FROM opportunities WHERE ${whereClause}`,
      params
    );
    const total = Number(countRow?.total || 0);
    const offset = (page - 1) * limit;

    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE ${whereClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const items = rows.map((r) => hydrateOpportunityRow(db, r, user?.id));

    res.json({
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    });
  });

  router.get('/search/suggestions', async (req, res) => {
    const query = String(req.query.q || '').trim().toLowerCase();
    const scope = req.query.scope === 'projects' ? 'projects' : 'opportunities';
    if (query.length < 2) {
      res.json({ suggestions: [] });
      return;
    }

    const db = await getDb();
    const pattern = `%${query}%`;
    if (scope === 'projects') {
      const suggestions = queryAll<{
        id: string;
        title: string;
        summary: string;
        category: string;
        company_name: string;
        slug: string;
      }>(
        db,
        `SELECT p.id, p.title, p.summary, p.category, c.name AS company_name, p.slug
         FROM paid_projects p
         JOIN companies c ON c.id = p.company_id
         WHERE p.status = 'PUBLISHED' AND p.deleted_at IS NULL
           AND (p.deadline IS NULL OR p.deadline >= ?)
           AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0
           AND (
             LOWER(p.title) LIKE ? OR LOWER(p.summary) LIKE ? OR LOWER(p.category) LIKE ?
             OR LOWER(p.description) LIKE ? OR LOWER(p.skills_json) LIKE ? OR LOWER(c.name) LIKE ?
           )
         ORDER BY
           CASE WHEN LOWER(p.title) LIKE ? THEN 0
                WHEN LOWER(p.category) LIKE ? THEN 1 ELSE 2 END,
           p.created_at DESC
         LIMIT 7`,
        [
          new Date().toISOString(),
          pattern,
          pattern,
          pattern,
          pattern,
          pattern,
          pattern,
          pattern,
          pattern
        ]
      ).map((row) => ({
        id: String(row.id),
        title: String(row.title),
        subtitle: `${row.category} · ${row.company_name}`,
        href: `/paid-projects/${encodeURIComponent(row.slug)}`
      }));
      res.json({ suggestions });
      return;
    }

    const rows = queryAll<{
      id: string;
      title: string;
      slug: string;
      type: string;
      country: string;
      organization_name: string;
    }>(
      db,
      `SELECT id, title, slug, type, country, organization_name
       FROM opportunities
       WHERE status = 'PUBLISHED' AND deleted_at IS NULL AND deadline >= ?
         AND (
           LOWER(title) LIKE ? OR LOWER(organization_name) LIKE ? OR LOWER(country) LIKE ?
           OR LOWER(summary) LIKE ?
           OR EXISTS (
             SELECT 1 FROM opportunity_tags ot
             WHERE ot.opportunity_id = opportunities.id AND LOWER(ot.tag) LIKE ?
           )
           OR EXISTS (
             SELECT 1 FROM opportunity_skills os
             JOIN skills s ON s.id = os.skill_id
             WHERE os.opportunity_id = opportunities.id AND LOWER(s.name) LIKE ?
           )
         )
       ORDER BY CASE WHEN LOWER(title) LIKE ? THEN 0 ELSE 1 END, published_at DESC
       LIMIT 7`,
      [
        new Date().toISOString(),
        pattern,
        pattern,
        pattern,
        pattern,
        pattern,
        pattern,
        pattern
      ]
    );
    const opportunityPath = (type: string, slug: string) => {
      if (type === 'INTERNATIONAL_JOB' || type === 'REMOTE_JOB') return `/jobs/${slug}`;
      if (type === 'INTERNATIONAL_INTERNSHIP') return `/internships/${slug}`;
      if (
        type === 'FREE_CERTIFICATION' ||
        type === 'FREE_COURSE' ||
        type === 'TRAINING_PROGRAM'
      ) {
        return `/certifications/${slug}`;
      }
      return `/scholarships/${slug}`;
    };
    const suggestions = rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      subtitle: `${row.organization_name} · ${row.country}`,
      href: opportunityPath(String(row.type), String(row.slug))
    }));
    res.json({ suggestions });
  });

  router.get('/paid-projects', async (req, res) => {
    const db = await getDb();
    const search = String(req.query.q || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim();
    const sort = String(req.query.sort || 'latest');
    const requestedPage = Number(req.query.page || 1);
    const requestedLimit = Number(req.query.limit || 12);
    const page = Number.isFinite(requestedPage) ? Math.max(1, Math.floor(requestedPage)) : 1;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(30, Math.max(1, Math.floor(requestedLimit)))
      : 12;
    const now = new Date().toISOString();
    const where = [
      `p.status = 'PUBLISHED'`,
      `p.deleted_at IS NULL`,
      `(p.deadline IS NULL OR p.deadline >= ?)`,
      `c.is_verified = 1`,
      `c.approval_status = 'APPROVED'`,
      `c.is_suspended = 0`
    ];
    const params: (string | number | null)[] = [];
    params.push(now);

    if (search) {
      where.push(`(
        LOWER(p.title) LIKE ? OR LOWER(p.summary) LIKE ? OR LOWER(p.description) LIKE ?
        OR LOWER(p.category) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(p.skills_json) LIKE ?
      )`);
      const like = `%${search}%`;
      params.push(like, like, like, like, like, like);
    }
    if (category && category !== 'ALL') {
      where.push(`LOWER(p.category) = LOWER(?)`);
      params.push(category);
    }

    const orderBy =
      sort === 'budget'
        ? 'p.budget_max DESC, p.created_at DESC'
        : sort === 'proposals'
          ? 'proposal_count DESC, p.created_at DESC'
          : 'p.created_at DESC';
    const whereSql = where.join(' AND ');
    const categories = queryAll<{ category: string }>(
      db,
      `SELECT DISTINCT p.category
       FROM paid_projects p JOIN companies c ON c.id = p.company_id
       WHERE p.status = 'PUBLISHED' AND p.deleted_at IS NULL
         AND (p.deadline IS NULL OR p.deadline >= ?)
         AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0
       ORDER BY p.category`,
      [now]
    ).map((row) => row.category);
    const currentUser = await resolveAuthUser(req);
    const profile =
      currentUser?.role === 'USER' ? getFullApplicantProfile(db, currentUser.id) : null;
    const personalized = sort === 'recommended' && Boolean(profile);
    const total = Number(
      queryOne<{ total: number }>(
        db,
        `SELECT COUNT(*) AS total FROM paid_projects p JOIN companies c ON c.id = p.company_id WHERE ${whereSql}`,
        params
      )?.total || 0
    );
    const rowSql = `SELECT p.*, c.name AS company_name, c.slug AS company_slug,
              c.logo_url AS company_logo, c.country AS company_country,
              c.industry AS company_industry, c.is_verified AS company_verified,
              (SELECT COUNT(*) FROM project_proposals pp WHERE pp.project_id = p.id) AS proposal_count
       FROM paid_projects p
       JOIN companies c ON c.id = p.company_id
       WHERE ${whereSql}
       ORDER BY ${orderBy}`;
    const rows = queryAll<Record<string, unknown>>(
      db,
      personalized ? rowSql : `${rowSql} LIMIT ? OFFSET ?`,
      personalized ? params : [...params, limit, (page - 1) * limit]
    );
    const projectRows = rows.map((row) => {
      const project = mapPaidProject(row);
      return personalized && profile
        ? { ...project, ...scorePaidProjectMatch(profile, project) }
        : project;
    });
    if (personalized) {
      projectRows.sort(
        (a, b) =>
          (b.matchScore || 0) - (a.matchScore || 0) ||
          b.createdAt.localeCompare(a.createdAt)
      );
    }
    res.json({
      projects: personalized
        ? projectRows.slice((page - 1) * limit, page * limit)
        : projectRows,
      categories,
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      personalized
    });
  });

  router.get('/paid-projects/:slug', async (req, res) => {
    const db = await getDb();
    const row = queryOne<Record<string, unknown>>(
      db,
      `SELECT p.*, c.name AS company_name, c.slug AS company_slug,
              c.logo_url AS company_logo, c.country AS company_country,
              c.industry AS company_industry, c.is_verified AS company_verified,
              (SELECT COUNT(*) FROM project_proposals pp WHERE pp.project_id = p.id) AS proposal_count
       FROM paid_projects p
       JOIN companies c ON c.id = p.company_id
       WHERE p.slug = ? AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
         AND (p.deadline IS NULL OR p.deadline >= ?)
         AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0`,
      [req.params.slug, new Date().toISOString()]
    );
    if (!row) {
      res.status(404).json({ error: 'Paid project not found.' });
      return;
    }
    runStmt(db, `UPDATE paid_projects SET views_count = views_count + 1 WHERE id = ?`, [
      String(row.id)
    ]);
    persistDb();
    res.json({ project: mapPaidProject({ ...row, views_count: Number(row.views_count) + 1 }) });
  });

  router.post(
    '/paid-projects/:id/proposals',
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      const parsed = projectProposalSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid proposal.' });
        return;
      }
      const user = req.user!;
      if (!user.emailVerified && !user.isLegacyAccount) {
        res.status(403).json({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          error: 'Verify your email before sending project proposals.'
        });
        return;
      }
      if (isPhoneVerificationRequired(user)) {
        sendPhoneVerificationRequired(
          res,
          'Verify your phone number before sending project proposals.'
        );
        return;
      }
      if (sendRegistrationFeeOrOnboardingBlocked(res, user, 'proposal')) {
        return;
      }
      const db = await getDb();
      const project = queryOne<{
        id: string;
        currency: string;
        budget_min: number;
        budget_max: number;
      }>(
        db,
        `SELECT p.id, p.currency, p.budget_min, p.budget_max, p.deadline
         FROM paid_projects p JOIN companies c ON c.id = p.company_id
         WHERE p.id = ? AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
             AND (p.deadline IS NULL OR p.deadline >= ?)
             AND c.is_verified = 1 AND c.approval_status = 'APPROVED' AND c.is_suspended = 0`,
          [req.params.id, new Date().toISOString()]
        );
      if (!project) {
        res.status(404).json({ error: 'This paid project is no longer available.' });
        return;
      }
      if (parsed.data.bidAmount < Number(project.budget_min) || parsed.data.bidAmount > Number(project.budget_max)) {
        res.status(400).json({ error: `Your bid must be between ${project.currency} ${project.budget_min} and ${project.budget_max}.` });
        return;
      }
      const existing = queryOne<{ id: string }>(
        db,
        `SELECT id FROM project_proposals WHERE project_id = ? AND user_id = ?`,
        [project.id, user.id]
      );
      if (existing) {
        res.status(409).json({ error: 'You have already sent a proposal for this project.' });
        return;
      }
      const now = new Date().toISOString();
      const id = `proposal_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      runStmt(
        db,
        `INSERT INTO project_proposals
         (id, project_id, user_id, cover_letter, bid_amount, delivery_days, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?)`,
        [
          id,
          project.id,
          user.id,
          parsed.data.coverLetter.trim(),
          parsed.data.bidAmount,
          parsed.data.deliveryDays,
          now,
          now
        ]
      );
      persistDb();
      res.status(201).json({ proposalId: id });
    }
  );

  router.get('/company/paid-projects', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId;
    if (!companyId) {
      res.status(404).json({ error: 'No organization is associated with this account.' });
      return;
    }
    const company = queryOne<{ is_verified: number; approval_status: string }>(
      db,
      `SELECT is_verified, approval_status FROM companies WHERE id = ? AND is_suspended = 0`,
      [companyId]
    );
    if (!company) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT p.*, c.name AS company_name, c.slug AS company_slug,
              c.logo_url AS company_logo, c.country AS company_country,
              c.industry AS company_industry, c.is_verified AS company_verified,
              (SELECT COUNT(*) FROM project_proposals pp WHERE pp.project_id = p.id) AS proposal_count
       FROM paid_projects p JOIN companies c ON c.id = p.company_id
       WHERE p.company_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at DESC`,
      [companyId]
    );
    const proposalRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT pp.*, p.title AS project_title, p.slug AS project_slug,
              p.currency, u.full_name AS freelancer_name, u.country AS freelancer_country,
              up.headline AS freelancer_headline
       FROM project_proposals pp
       JOIN paid_projects p ON p.id = pp.project_id
       JOIN users u ON u.id = pp.user_id
       LEFT JOIN user_profiles up ON up.user_id = u.id
       WHERE p.company_id = ? ORDER BY pp.created_at DESC`,
      [companyId]
    );
    const proposals: ProjectProposalRecord[] = proposalRows.map((proposal) => ({
      id: String(proposal.id),
      projectId: String(proposal.project_id),
      projectTitle: String(proposal.project_title),
      projectSlug: String(proposal.project_slug),
      freelancerName: String(proposal.freelancer_name),
      freelancerCountry: String(proposal.freelancer_country),
      freelancerHeadline: String(proposal.freelancer_headline || ''),
      coverLetter: String(proposal.cover_letter),
      bidAmount: Number(proposal.bid_amount),
      currency: String(proposal.currency),
      deliveryDays: Number(proposal.delivery_days),
      status: proposal.status as ProjectProposalRecord['status'],
      createdAt: String(proposal.created_at)
    }));
    res.json({
      isVerified: Boolean(company.is_verified) && company.approval_status === 'APPROVED',
      projects: rows.map(mapPaidProject),
      proposals
    });
  });

  router.post('/company/paid-projects', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const parsed = paidProjectInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid project details.' });
      return;
    }
    const user = req.user!;
    if (!user.emailVerified) {
      res.status(403).json({ error: 'Verify your account email before publishing a project.' });
      return;
    }
    const db = await getDb();
    const company = user.companyId
      ? queryOne<{ id: string; is_verified: number; approval_status: string; is_suspended: number }>(
          db,
          `SELECT id, is_verified, approval_status, is_suspended FROM companies WHERE id = ?`,
          [user.companyId]
        )
      : null;
    if (!company || company.is_suspended) {
      res.status(404).json({ error: 'Active organization not found for this account.' });
      return;
    }
    if (!company.is_verified || company.approval_status !== 'APPROVED') {
      res.status(403).json({
        error: 'Paid projects can only be published by platform-verified organizations.'
      });
      return;
    }
    const now = new Date().toISOString();
    const id = `project_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const baseSlug = slugify(parsed.data.title) || 'paid-project';
    const slug = `${baseSlug}-${Date.now().toString(36)}`;
    runStmt(
      db,
      `INSERT INTO paid_projects
       (id, slug, company_id, title, summary, description, category, budget_type,
        budget_min, budget_max, currency, duration, deadline, skills_json,
        status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PUBLISHED', ?, ?)`,
      [
        id,
        slug,
        company.id,
        parsed.data.title.trim(),
        parsed.data.summary.trim(),
        parsed.data.description.trim(),
        parsed.data.category.trim(),
        parsed.data.budgetType,
        parsed.data.budgetMin,
        parsed.data.budgetMax,
        parsed.data.currency,
        parsed.data.duration.trim(),
        parsed.data.deadline || null,
        JSON.stringify([...new Set(parsed.data.skills.map((skill) => skill.trim()).filter(Boolean))]),
        now,
        now
      ]
    );
    persistDb();
    res.status(201).json({ id, slug, status: 'PUBLISHED' });
  });

  router.patch(
    '/company/project-proposals/:id',
    requireAuth(['COMPANY']),
    async (req: AuthedRequest, res) => {
      const status = String(req.body?.status || '');
      if (!['SHORTLISTED', 'ACCEPTED', 'DECLINED'].includes(status)) {
        res.status(400).json({ error: 'Choose a valid proposal status.' });
        return;
      }
      const db = await getDb();
      const proposal = queryOne<{ id: string }>(
        db,
        `SELECT pp.id FROM project_proposals pp
         JOIN paid_projects p ON p.id = pp.project_id
         WHERE pp.id = ? AND p.company_id = ?`,
        [req.params.id, req.user!.companyId || '']
      );
      if (!proposal) {
        res.status(404).json({ error: 'Proposal not found for this organization.' });
        return;
      }
      runStmt(
        db,
        `UPDATE project_proposals SET status = ?, updated_at = ? WHERE id = ?`,
        [status, new Date().toISOString(), proposal.id]
      );
      persistDb();
      res.json({ success: true });
    }
  );

  router.get('/opportunities/suggestions', async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q.length < 2) {
      res.json({ suggestions: [] });
      return;
    }
    const db = await getDb();
    const rows = queryAll<{ title: string; slug: string; type: string; country: string; organization_name: string }>(
      db,
      `SELECT title, slug, type, country, organization_name
       FROM opportunities
       WHERE status = 'PUBLISHED' AND deleted_at IS NULL
         AND (LOWER(title) LIKE ? OR LOWER(organization_name) LIKE ? OR LOWER(country) LIKE ?)
       LIMIT 6`,
      [`%${q}%`, `%${q}%`, `%${q}%`]
    );
    res.json({ suggestions: rows });
  });

  router.get('/opportunities/:slug', async (req, res) => {
    const db = await getDb();
    const user = await resolveAuthUser(req);
    const row = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE slug = ? AND deleted_at IS NULL`,
      [req.params.slug]
    );
    if (!row) {
      res.status(404).json({ error: 'Opportunity not found.' });
      return;
    }

    const oppId = String(row.id);
    runStmt(db, `UPDATE opportunities SET views_count = views_count + 1 WHERE id = ?`, [oppId]);

    if (user && user.role === 'USER') {
      const now = new Date().toISOString();
      runStmt(
        db,
        `INSERT INTO recently_viewed (id, user_id, opportunity_id, viewed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, opportunity_id) DO UPDATE SET viewed_at = excluded.viewed_at`,
        [`rv_${Date.now()}`, user.id, oppId, now]
      );
    }
    persistDb();

    const updatedRow = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE id = ?`,
      [oppId]
    )!;
    const opportunity = hydrateOpportunityRow(db, updatedRow, user?.id);

    const relatedRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities
       WHERE id != ? AND status = 'PUBLISHED' AND deleted_at IS NULL
         AND (type = ? OR country = ?)
       ORDER BY is_featured DESC, published_at DESC
       LIMIT 3`,
      [oppId, opportunity.type, opportunity.country]
    );
    const related = relatedRows.map((r) => hydrateOpportunityRow(db, r, user?.id));

    let hasApplied = false;
    if (user) {
      const existingApp = queryOne<{ id: string }>(
        db,
        `SELECT id FROM applications WHERE opportunity_id = ? AND user_id = ?`,
        [oppId, user.id]
      );
      hasApplied = Boolean(existingApp);
    }

    res.json({ opportunity, related, hasApplied });
  });

  router.post('/opportunities/:id/external-click', async (req, res) => {
    const db = await getDb();
    const user = await resolveAuthUser(req);
    const opp = queryOne<{ id: string; external_url: string | null }>(
      db,
      `SELECT id, external_url FROM opportunities WHERE id = ? AND deleted_at IS NULL`,
      [req.params.id]
    );
    if (!opp) {
      res.status(404).json({ error: 'Opportunity not found.' });
      return;
    }

    runStmt(
      db,
      `INSERT INTO external_clicks (id, opportunity_id, user_id, referrer_path, clicked_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        `clk_${Date.now()}`,
        opp.id,
        user?.id ?? null,
        String(req.body?.referrerPath || '/'),
        new Date().toISOString()
      ]
    );
    persistDb();
    res.json({ recorded: true, externalUrl: opp.external_url });
  });

  router.post('/opportunities/:id/report', rateLimit(10, 60_000), async (req, res) => {
    const parsed = reportOpportunitySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report details.' });
      return;
    }
    const db = await getDb();
    const user = await resolveAuthUser(req);
    runStmt(
      db,
      `INSERT INTO reports (id, opportunity_id, reporter_id, reason, details, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'OPEN', ?)`,
      [
        `rep_${Date.now()}`,
        req.params.id,
        user?.id ?? null,
        parsed.data.reason,
        parsed.data.details,
        new Date().toISOString()
      ]
    );
    persistDb();
    res.status(201).json({ success: true });
  });

  // ============================================================================
  // 3. PUBLIC COMPANIES, CAREER GUIDES & NEWSLETTER
  // ============================================================================
  router.get('/companies', async (_req, res) => {
    const db = await getDb();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM companies WHERE approval_status = 'APPROVED' AND is_suspended = 0 ORDER BY is_verified DESC, name ASC`
    );
    const items = rows.map((c) => {
      const cnt = queryOne<{ c: number }>(
        db,
        `SELECT COUNT(*) as c FROM opportunities WHERE company_id = ? AND status = 'PUBLISHED' AND deleted_at IS NULL`,
        [String(c.id)]
      );
      return {
        id: String(c.id),
        name: String(c.name),
        slug: String(c.slug),
        officialEmail: String(c.official_email),
        website: String(c.website),
        logoUrl: c.logo_url ? String(c.logo_url) : null,
        country: String(c.country),
        city: String(c.city || ''),
        industry: String(c.industry),
        description: String(c.description),
        isVerified: Boolean(c.is_verified),
        approvalStatus: c.approval_status,
        isSuspended: Boolean(c.is_suspended),
        createdAt: String(c.created_at),
        activeOpportunitiesCount: Number(cnt?.c || 0)
      };
    });
    res.json({ companies: items });
  });

  router.get('/companies/:slug', async (req, res) => {
    const db = await getDb();
    const user = await resolveAuthUser(req);
    const c = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM companies WHERE slug = ? AND is_suspended = 0`,
      [req.params.slug]
    );
    if (!c) {
      res.status(404).json({ error: 'Organization profile not found.' });
      return;
    }
    const oppRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE company_id = ? AND status = 'PUBLISHED' AND deleted_at IS NULL ORDER BY published_at DESC`,
      [String(c.id)]
    );
    res.json({
      company: {
        id: String(c.id),
        name: String(c.name),
        slug: String(c.slug),
        officialEmail: String(c.official_email),
        website: String(c.website),
        logoUrl: c.logo_url ? String(c.logo_url) : null,
        country: String(c.country),
        city: String(c.city || ''),
        industry: String(c.industry),
        description: String(c.description),
        isVerified: Boolean(c.is_verified),
        approvalStatus: c.approval_status,
        isSuspended: Boolean(c.is_suspended),
        createdAt: String(c.created_at)
      },
      opportunities: oppRows.map((r) => hydrateOpportunityRow(db, r, user?.id))
    });
  });

  router.get('/guides', async (_req, res) => {
    const db = await getDb();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT p.*, c.name as category_name, c.slug as category_slug
       FROM blog_posts p
       JOIN blog_categories c ON c.id = p.category_id
       ORDER BY p.published_at DESC`
    );
    res.json({
      guides: rows.map((r) => ({
        id: String(r.id),
        slug: String(r.slug),
        title: String(r.title),
        excerpt: String(r.excerpt),
        content: String(r.content),
        coverImage: String(r.cover_image),
        authorName: String(r.author_name),
        authorRole: String(r.author_role),
        readingTime: Number(r.reading_time),
        categoryName: String(r.category_name),
        categorySlug: String(r.category_slug),
        isGuide: Boolean(r.is_guide),
        publishedAt: String(r.published_at)
      }))
    });
  });

  router.get('/guides/:slug', async (req, res) => {
    const db = await getDb();
    const r = queryOne<Record<string, unknown>>(
      db,
      `SELECT p.*, c.name as category_name, c.slug as category_slug
       FROM blog_posts p
       JOIN blog_categories c ON c.id = p.category_id
       WHERE p.slug = ?`,
      [req.params.slug]
    );
    if (!r) {
      res.status(404).json({ error: 'Guide not found.' });
      return;
    }
    res.json({
      guide: {
        id: String(r.id),
        slug: String(r.slug),
        title: String(r.title),
        excerpt: String(r.excerpt),
        content: String(r.content),
        coverImage: String(r.cover_image),
        authorName: String(r.author_name),
        authorRole: String(r.author_role),
        readingTime: Number(r.reading_time),
        categoryName: String(r.category_name),
        categorySlug: String(r.category_slug),
        isGuide: Boolean(r.is_guide),
        publishedAt: String(r.published_at)
      }
    });
  });

  router.post('/newsletter/subscribe', rateLimit(10, 60_000), async (req, res) => {
    const parsed = newsletterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid email required.' });
      return;
    }
    const db = await getDb();
    runStmt(
      db,
      `INSERT INTO newsletter_subscribers (id, email, country, interests, is_active, subscribed_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(email) DO UPDATE SET is_active = 1, country = excluded.country, interests = excluded.interests`,
      [
        `sub_${Date.now()}`,
        parsed.data.email.trim().toLowerCase(),
        parsed.data.country,
        parsed.data.interests,
        new Date().toISOString()
      ]
    );
    persistDb();
    res.json({ success: true });
  });

  // ============================================================================
  // 4. APPLICANT DASHBOARD, DIGITAL CV, RECOMMENDATIONS & APPLICATIONS
  // ============================================================================
  // Block all /api/applicant/* dashboard endpoints for phone-pending, fee-unpaid,
  // and DEMO_COMPLETED (awaiting identity verification & onboarding) new Workers.
  // Legacy Workers (is_legacy_account = 1) and PAID/LIVE accounts retain access.
  router.use(
    '/applicant',
    requireAuth(['USER']),
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      if (req.method === 'DELETE' && (req.path === '/account' || req.path === '/account/')) {
        next();
        return;
      }
      requirePhoneVerifiedIfNewWorker(req, res, next);
    },
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      if (req.method === 'DELETE' && (req.path === '/account' || req.path === '/account/')) {
        next();
        return;
      }
      requireRegistrationFeeAndOnboardingIfNewWorker(req, res, next);
    }
  );

  router.get('/applicant/overview', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const userId = req.user!.id;
    const profile = getFullApplicantProfile(db, userId);

    const savedRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT o.* FROM saved_opportunities s
       JOIN opportunities o ON o.id = s.opportunity_id
       WHERE s.user_id = ? AND o.deleted_at IS NULL
       ORDER BY s.created_at DESC`,
      [userId]
    );
    const saved = savedRows.map((r) => hydrateOpportunityRow(db, r, userId));

    const recentRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT o.* FROM recently_viewed rv
       JOIN opportunities o ON o.id = rv.opportunity_id
       WHERE rv.user_id = ? AND o.deleted_at IS NULL
       ORDER BY rv.viewed_at DESC LIMIT 5`,
      [userId]
    );
    const recentlyViewed = recentRows.map((r) => hydrateOpportunityRow(db, r, userId));

    const appRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT a.*, o.title as opp_title, o.slug as opp_slug, o.type as opp_type, o.organization_name, o.country
       FROM applications a
       JOIN opportunities o ON o.id = a.opportunity_id
       WHERE a.user_id = ?
       ORDER BY a.created_at DESC`,
      [userId]
    );

    const activeOpps = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE status = 'PUBLISHED' AND deleted_at IS NULL`
    ).map((r) => hydrateOpportunityRow(db, r, userId));

    const recommendations = profile
      ? activeOpps
          .map((opp) => evaluateOpportunityMatch(profile, opp))
          .filter((m) => m.eligible)
          .sort((a, b) => b.score - a.score)
      : [];

    const upcomingDeadlines = [...saved, ...activeOpps]
      .filter((o, idx, arr) => arr.findIndex((x) => x.id === o.id) === idx)
      .filter((o) => new Date(o.deadline).getTime() > Date.now())
      .sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime())
      .slice(0, 5);

    res.json({
      profile,
      saved,
      recentlyViewed,
      applicationsCount: appRows.length,
      shortlistedCount: appRows.filter((a) =>
        ['SHORTLISTED', 'INTERVIEW', 'ACCEPTED'].includes(String(a.status))
      ).length,
      topRecommendations: recommendations.slice(0, 6),
      upcomingDeadlines
    });
  });

  router.get('/applicant/profile', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const profile = getFullApplicantProfile(db, req.user!.id);
    res.json({ profile });
  });

  const normalizeOptionalBlankToNull = (val: unknown) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    }
    return val;
  };

  const normalizeOptionalNumberToNull = (val: unknown) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') return null;
      return Number(trimmed);
    }
    return val;
  };

  const applicantProfileUpdateSchema = z
    .object({
      gpa: z.preprocess(
        normalizeOptionalNumberToNull,
        z
          .number({ error: 'GPA must be a valid number between 0 and 4.' })
          .finite('GPA must be a finite number between 0 and 4.')
          .min(0, 'GPA must be between 0 and 4.')
          .max(4, 'GPA must be between 0 and 4.')
          .nullable()
          .optional()
      ),
      highestDegree: z.preprocess(
        normalizeOptionalBlankToNull,
        z
          .enum(['HIGH_SCHOOL', 'BACHELORS', 'MASTERS', 'PHD'], {
            error:
              'Highest degree must be one of HIGH_SCHOOL, BACHELORS, MASTERS, or PHD.'
          })
          .nullable()
          .optional()
      ),
      nationality: z.preprocess(
        normalizeOptionalBlankToNull,
        z.string().max(100, 'Nationality must be at most 100 characters.').nullable().optional()
      ),
      fieldOfStudy: z.preprocess(
        normalizeOptionalBlankToNull,
        z.string().max(150, 'Field of study must be at most 150 characters.').nullable().optional()
      ),
      yearsOfExperience: z.preprocess(
        normalizeOptionalNumberToNull,
        z
          .number({ error: 'Years of experience must be a valid integer between 0 and 40.' })
          .finite('Years of experience must be a finite integer between 0 and 40.')
          .int('Years of experience must be a whole number.')
          .min(0, 'Years of experience must be 0 or greater.')
          .max(40, 'Years of experience must be 40 or less.')
          .nullable()
          .optional()
      )
    })
    .passthrough();

  router.put('/applicant/profile', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const parsed = applicantProfileUpdateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid profile input.'
      });
      return;
    }

    const db = await getDb();
    const userId = req.user!.id;
    const b = parsed.data as Record<string, any>;
    const now = new Date().toISOString();

    runTransaction(db, () => {
      if (b.fullName || b.country) {
        runStmt(
          db,
          `UPDATE users SET full_name = COALESCE(?, full_name), country = COALESCE(?, country), updated_at = ? WHERE id = ?`,
          [b.fullName || null, b.country || null, now, userId]
        );
      }

      const normalizedDegree = parsed.data.highestDegree ?? null;
      const normalizedNationality = parsed.data.nationality ?? null;
      const normalizedFieldOfStudy = parsed.data.fieldOfStudy ?? null;
      const normalizedYearsOfExperience = parsed.data.yearsOfExperience ?? null;
      const normalizedGpa = parsed.data.gpa ?? null;

      // Update editable contact/profile fields only; never alter users.phone_verified,
      // users.phone_verified_at, or users.verified_phone_e164 from unverified profile edits.
      runStmt(
        db,
        `UPDATE user_profiles SET
          headline = ?,
          phone = ?,
          city = ?,
          nationality = ?,
          summary = ?,
          gpa = ?,
          highest_degree = ?,
          field_of_study = ?,
          years_of_experience = ?,
          portfolio_url = ?,
          linkedin_url = ?,
          github_url = ?,
          visibility = ?,
          projects_json = ?,
          awards_json = ?,
          publications_json = ?,
          updated_at = ?
         WHERE user_id = ?`,
        [
          String(b.headline ?? ''),
          String(b.phone ?? ''),
          String(b.city ?? ''),
          normalizedNationality,
          String(b.summary ?? ''),
          normalizedGpa,
          normalizedDegree,
          normalizedFieldOfStudy,
          normalizedYearsOfExperience,
          String(b.portfolioUrl ?? ''),
          String(b.linkedinUrl ?? ''),
          String(b.githubUrl ?? ''),
          String(b.visibility || 'COMPANIES_ONLY'),
          JSON.stringify(Array.isArray(b.projects) ? b.projects : []),
          JSON.stringify(Array.isArray(b.awards) ? b.awards : []),
          JSON.stringify(Array.isArray(b.publications) ? b.publications : []),
          now,
          userId
        ]
      );

      if (Array.isArray(b.skills)) {
        runStmt(db, `DELETE FROM user_skills WHERE user_id = ?`, [userId]);
        b.skills.forEach(
          (sk: { name: string; category?: string; proficiency?: string }, idx: number) => {
            const cleanName = String(sk.name || '').trim();
            if (!cleanName) return;
            let skillRow = queryOne<{ id: string }>(
              db,
              `SELECT id FROM skills WHERE LOWER(name) = LOWER(?)`,
              [cleanName]
            );
            if (!skillRow) {
              const newId = `sk_${Date.now()}_${idx}`;
              runStmt(db, `INSERT INTO skills (id, name, category) VALUES (?, ?, ?)`, [
                newId,
                cleanName,
                sk.category === 'SOFT' ? 'SOFT' : 'TECHNICAL'
              ]);
              skillRow = { id: newId };
            }
            runStmt(
              db,
              `INSERT OR IGNORE INTO user_skills (id, user_id, skill_id, proficiency) VALUES (?, ?, ?, ?)`,
              [`usk_${Date.now()}_${idx}`, userId, skillRow.id, sk.proficiency || 'ADVANCED']
            );
          }
        );
      }

      if (b.preferences) {
        const p = b.preferences;
        runStmt(
          db,
          `UPDATE user_preferences SET
            preferred_countries = ?,
            preferred_types = ?,
            career_interests = ?,
            funding_requirement = ?,
            remote_only = ?,
            email_alerts = ?,
            deadline_reminders = ?,
            status_notifications = ?,
            updated_at = ?
           WHERE user_id = ?`,
          [
            Array.isArray(p.preferredCountries) ? p.preferredCountries.join(',') : '',
            Array.isArray(p.preferredTypes) ? p.preferredTypes.join(',') : '',
            Array.isArray(p.careerInterests) ? p.careerInterests.join(',') : '',
            String(p.fundingRequirement || 'ANY'),
            p.remoteOnly ? 1 : 0,
            p.emailAlerts !== false ? 1 : 0,
            p.deadlineReminders !== false ? 1 : 0,
            p.statusNotifications !== false ? 1 : 0,
            now,
            userId
          ]
        );
      }
    });

    queryCache.invalidatePrefix('rec:');
    const updated = getFullApplicantProfile(db, userId);
    res.json({ profile: updated });
  });

  router.post('/applicant/education', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const b = req.body || {};
    if (!b.institution || !b.degree) {
      res.status(400).json({ error: 'Institution and degree are required.' });
      return;
    }
    runStmt(
      db,
      `INSERT INTO education (id, user_id, institution, degree, major, field_of_study, graduation_year, gpa, achievements, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `edu_${Date.now()}`,
        req.user!.id,
        String(b.institution),
        String(b.degree),
        String(b.major || b.fieldOfStudy || ''),
        String(b.fieldOfStudy || b.major || ''),
        Number(b.graduationYear || 2025),
        String(b.gpa || ''),
        String(b.achievements || ''),
        new Date().toISOString()
      ]
    );
    persistDb();
    res.status(201).json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.delete('/applicant/education/:id', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    runStmt(db, `DELETE FROM education WHERE id = ? AND user_id = ?`, [req.params.id, req.user!.id]);
    persistDb();
    res.json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.post('/applicant/experience', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const b = req.body || {};
    if (!b.company || !b.jobTitle) {
      res.status(400).json({ error: 'Company and job title are required.' });
      return;
    }
    runStmt(
      db,
      `INSERT INTO experiences (id, user_id, company, job_title, start_date, end_date, description, achievements, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `exp_${Date.now()}`,
        req.user!.id,
        String(b.company),
        String(b.jobTitle),
        String(b.startDate || '2024-01'),
        String(b.endDate || 'Present'),
        String(b.description || ''),
        String(b.achievements || ''),
        new Date().toISOString()
      ]
    );
    persistDb();
    res.status(201).json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.delete('/applicant/experience/:id', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    runStmt(db, `DELETE FROM experiences WHERE id = ? AND user_id = ?`, [req.params.id, req.user!.id]);
    persistDb();
    res.json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.post('/applicant/cv-versions', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const b = req.body || {};
    if (!b.title || !b.summary) {
      res.status(400).json({ error: 'CV version title and tailored summary are required.' });
      return;
    }
    const now = new Date().toISOString();
    runTransaction(db, () => {
      if (b.isDefault) {
        runStmt(db, `UPDATE cv_versions SET is_default = 0 WHERE user_id = ?`, [req.user!.id]);
      }
      runStmt(
        db,
        `INSERT INTO cv_versions (id, user_id, title, target_track, summary, skills_csv, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `cv_${Date.now()}`,
          req.user!.id,
          String(b.title),
          String(b.targetTrack || 'International Opportunities'),
          String(b.summary),
          String(b.skillsCsv || ''),
          b.isDefault ? 1 : 0,
          now,
          now
        ]
      );
    });
    res.status(201).json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.delete('/applicant/cv-versions/:id', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    runStmt(db, `DELETE FROM cv_versions WHERE id = ? AND user_id = ?`, [req.params.id, req.user!.id]);
    persistDb();
    res.json({ profile: getFullApplicantProfile(db, req.user!.id) });
  });

  router.get('/applicant/recommendations', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const userId = req.user!.id;
    const profile = getFullApplicantProfile(db, userId);
    if (!profile) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }

    const activeRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE status = 'PUBLISHED' AND deleted_at IS NULL ORDER BY published_at DESC`
    );
    const opportunities = activeRows.map((r) => hydrateOpportunityRow(db, r, userId));
    const allEvaluated = opportunities.map((opp) => evaluateOpportunityMatch(profile, opp));

    const now = new Date().toISOString();
    runTransaction(db, () => {
      for (const m of allEvaluated) {
        runStmt(
          db,
          `INSERT INTO recommendations (id, user_id, opportunity_id, score, reasons_json, computed_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, opportunity_id) DO UPDATE SET score = excluded.score, reasons_json = excluded.reasons_json, computed_at = excluded.computed_at`,
          [
            `rec_${userId}_${m.opportunity.id}`,
            userId,
            m.opportunity.id,
            m.score,
            JSON.stringify(m.matchReasons),
            now
          ]
        );
      }
    });

    const eligibleMatches = allEvaluated
      .filter((m) => m.eligible)
      .sort((a, b) => b.score - a.score);
    const excludedMatches = allEvaluated.filter((m) => !m.eligible);

    res.json({
      bestMatches: eligibleMatches.filter((m) => m.score >= 78),
      educationMatches: eligibleMatches.filter((m) =>
        m.opportunity.type.includes('SCHOLARSHIP') || m.opportunity.type === 'FELLOWSHIP'
      ),
      skillMatches: eligibleMatches.filter((m) => m.matchingSkills.length >= 2),
      internationalMatches: eligibleMatches.filter(
        (m) => m.opportunity.country.toLowerCase() !== profile.user.country.toLowerCase()
      ),
      excludedMatches
    });
  });

  router.post('/applicant/saved/:opportunityId', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const userId = req.user!.id;
    const oppId = req.params.opportunityId;
    const existing = queryOne<{ id: string }>(
      db,
      `SELECT id FROM saved_opportunities WHERE user_id = ? AND opportunity_id = ?`,
      [userId, oppId]
    );
    if (existing) {
      runStmt(db, `DELETE FROM saved_opportunities WHERE id = ?`, [existing.id]);
      persistDb();
      res.json({ saved: false });
    } else {
      runStmt(
        db,
        `INSERT INTO saved_opportunities (id, user_id, opportunity_id, created_at) VALUES (?, ?, ?, ?)`,
        [`sav_${Date.now()}`, userId, oppId, new Date().toISOString()]
      );
      persistDb();
      res.json({ saved: true });
    }
  });

  router.get('/applicant/saved', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const userId = req.user!.id;
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT o.* FROM saved_opportunities s
       JOIN opportunities o ON o.id = s.opportunity_id
       WHERE s.user_id = ? AND o.deleted_at IS NULL
       ORDER BY s.created_at DESC`,
      [userId]
    );
    res.json({ items: rows.map((r) => hydrateOpportunityRow(db, r, userId)) });
  });

  router.get('/applicant/applications', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const userId = req.user!.id;
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT a.*, o.title as opp_title, o.slug as opp_slug, o.type as opp_type,
              o.organization_name, o.country, cv.title as cv_title
       FROM applications a
       JOIN opportunities o ON o.id = a.opportunity_id
       LEFT JOIN cv_versions cv ON cv.id = a.cv_version_id
       WHERE a.user_id = ?
       ORDER BY a.created_at DESC`,
      [userId]
    );

    const applications = rows.map((r) => {
      const docs = queryAll<{ id: string; file_name: string; file_type: string; file_size: number }>(
        db,
        `SELECT id, file_name, file_type, file_size FROM application_documents WHERE application_id = ?`,
        [String(r.id)]
      );
      return {
        id: String(r.id),
        opportunityId: String(r.opportunity_id),
        opportunityTitle: String(r.opp_title),
        opportunitySlug: String(r.opp_slug),
        opportunityType: r.opp_type,
        organizationName: String(r.organization_name),
        country: String(r.country),
        userId,
        coverLetter: String(r.cover_letter),
        cvVersionTitle: r.cv_title ? String(r.cv_title) : 'Primary Digital Profile CV',
        status: r.status,
        companyNotes: String(r.company_notes || ''),
        documents: docs.map((d) => ({
          id: d.id,
          fileName: d.file_name,
          fileType: d.file_type,
          fileSize: d.file_size
        })),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      };
    });
    res.json({ applications });
  });

  router.post('/opportunities/:id/apply', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const parsed = internalApplicationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid application payload.' });
      return;
    }

    const user = req.user!;
    if (!user.emailVerified && !user.isLegacyAccount) {
      res.status(403).json({
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before submitting applications.'
      });
      return;
    }
    if (isPhoneVerificationRequired(user)) {
      sendPhoneVerificationRequired(
        res,
        'Verify your phone number before submitting applications.'
      );
      return;
    }
    if (sendRegistrationFeeOrOnboardingBlocked(res, user, 'apply')) {
      return;
    }

    const db = await getDb();
    const userId = user.id;
    const opp = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE id = ? AND deleted_at IS NULL`,
      [req.params.id]
    );
    if (!opp) {
      res.status(404).json({ error: 'Opportunity not found.' });
      return;
    }
    if (
      String(opp.status) !== 'PUBLISHED' ||
      new Date(String(opp.deadline)).getTime() < Date.now()
    ) {
      res.status(400).json({ error: 'This opportunity is closed and no longer accepts applications.' });
      return;
    }
    if (String(opp.application_method) !== 'INTERNAL') {
      res.status(400).json({
        error: 'This opportunity uses an external official portal. Use the official application link.'
      });
      return;
    }

    const dup = queryOne<{ id: string }>(
      db,
      `SELECT id FROM applications WHERE opportunity_id = ? AND user_id = ?`,
      [String(opp.id), userId]
    );
    if (dup) {
      res.status(409).json({ error: 'You have already submitted an application for this listing.' });
      return;
    }

    const appId = `app_${Date.now()}`;
    const now = new Date().toISOString();

    runTransaction(db, () => {
      runStmt(
        db,
        `INSERT INTO applications (id, opportunity_id, user_id, cover_letter, cv_version_id, status, company_notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'SUBMITTED', '', ?, ?)`,
        [
          appId,
          String(opp.id),
          userId,
          parsed.data.coverLetter,
          parsed.data.cvVersionId || null,
          now,
          now
        ]
      );

      parsed.data.documents.forEach((doc, idx) => {
        runStmt(
          db,
          `INSERT INTO application_documents (id, application_id, file_name, file_type, file_size, storage_key, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            `doc_${Date.now()}_${idx}`,
            appId,
            doc.fileName,
            doc.fileType,
            doc.fileSize,
            `secure://applications/${appId}/${doc.fileName}`,
            now
          ]
        );
      });

      if (opp.company_id) {
        const companyOwners = queryAll<{ user_id: string }>(
          db,
          `SELECT user_id FROM company_members WHERE company_id = ?`,
          [String(opp.company_id)]
        );
        for (const owner of companyOwners) {
          runStmt(
            db,
            `INSERT INTO notifications (id, user_id, type, title, message, action_url, is_read, created_at)
             VALUES (?, ?, 'NEW_APPLICATION', ?, ?, '/company/applications', 0, ?)`,
            [
              `notif_${Date.now()}_${owner.user_id}`,
              owner.user_id,
              `New Application — ${String(opp.title)}`,
              `${req.user!.fullName} submitted an internal application with CV dossier.`,
              now
            ]
          );
        }
      }
    });

    res.status(201).json({ applicationId: appId, status: 'SUBMITTED' });
  });

  router.get('/notifications', requireAuth(), async (req: AuthedRequest, res) => {
    if (isPhoneVerificationRequired(req.user!)) {
      sendPhoneVerificationRequired(res);
      return;
    }
    if (sendRegistrationFeeOrOnboardingBlocked(res, req.user!, 'notifications')) {
      return;
    }
    const db = await getDb();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`,
      [req.user!.id]
    );
    res.json({
      notifications: rows.map((n) => ({
        id: String(n.id),
        type: String(n.type),
        title: String(n.title),
        message: String(n.message),
        actionUrl: n.action_url ? String(n.action_url) : null,
        isRead: Boolean(n.is_read),
        createdAt: String(n.created_at)
      }))
    });
  });

  router.post('/notifications/read-all', requireAuth(), async (req: AuthedRequest, res) => {
    if (isPhoneVerificationRequired(req.user!)) {
      sendPhoneVerificationRequired(res);
      return;
    }
    if (sendRegistrationFeeOrOnboardingBlocked(res, req.user!, 'notifications')) {
      return;
    }
    const db = await getDb();
    runStmt(db, `UPDATE notifications SET is_read = 1 WHERE user_id = ?`, [req.user!.id]);
    persistDb();
    res.json({ success: true });
  });

  router.get('/applicant/export-data', requireAuth(['USER']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const profile = getFullApplicantProfile(db, req.user!.id);
    const applications = queryAll(db, `SELECT * FROM applications WHERE user_id = ?`, [req.user!.id]);
    res.json({
      exportedAt: new Date().toISOString(),
      platform: 'Global Opportunity Hub',
      profile,
      applications
    });
  });

  router.delete(
    '/applicant/account',
    requireSameOriginWhenPresent,
    requireAuth(['USER']),
    async (req: AuthedRequest, res) => {
      try {
        const db = await getDb();
        const userId = req.user!.id;
        const nowIso = (identityDeps?.now ? identityDeps.now() : new Date()).toISOString();

        const txResult = runTransaction<
          | { ok: true; queuedStorageKeys: string[]; totalRowsDeleted: number }
          | { ok: false; status: 404 | 409; code: string; error: string }
        >(db, () => {
          db.run('PRAGMA foreign_keys = ON;');
          const existingUser = queryOne<{ id: string }>(
            db,
            `SELECT id FROM users WHERE id = ? AND role = 'USER' AND deleted_at IS NULL`,
            [userId]
          );
          if (!existingUser) {
            return {
              ok: false,
              status: 404,
              code: 'ACCOUNT_NOT_FOUND',
              error: 'Account was not found or has already been deleted.'
            };
          }

          const auditCount = Number(
            queryOne<{ n: number }>(
              db,
              `SELECT COUNT(*) AS n FROM audit_logs WHERE actor_id = ?`,
              [userId]
            )?.n || 0
          );
          if (auditCount > 0) {
            return {
              ok: false,
              status: 409,
              code: 'ACCOUNT_REFERENCED_BY_AUDIT_LOGS',
              error: 'This account is referenced by governance audit logs and cannot be permanently deleted automatically.'
            };
          }

          let totalRowsDeleted = 0;
          const identityCleanup = deleteUserIdentityDatabaseRecordsTx(db, userId, nowIso);
          totalRowsDeleted += identityCleanup.totalRowsDeleted;

          runStmt(
            db,
            `DELETE FROM application_documents
             WHERE application_id IN (SELECT id FROM applications WHERE user_id = ?)`,
            [userId]
          );
          totalRowsDeleted += db.getRowsModified();

          for (const table of DEPENDENT_USER_TABLES) {
            runStmt(db, `DELETE FROM "${table}" WHERE user_id = ?`, [userId]);
            totalRowsDeleted += db.getRowsModified();
          }

          runStmt(db, `DELETE FROM users WHERE id = ? AND role = 'USER'`, [userId]);
          if (db.getRowsModified() !== 1) {
            return {
              ok: false,
              status: 404,
              code: 'ACCOUNT_NOT_FOUND',
              error: 'Account was not found or has already been deleted.'
            };
          }
          totalRowsDeleted += 1;

          return {
            ok: true,
            queuedStorageKeys: identityCleanup.storageKeys,
            totalRowsDeleted
          };
        });

        if (!txResult.ok) {
          res.status(txResult.status).json({ code: txResult.code, error: txResult.error });
          return;
        }

        persistDb();

        const cleanupAdapter =
          identityDeps?.storage ?? getDefaultIdentityStorageDeletionAdapter();
        const storageCleanup = await drainPendingIdentityStorageDeletions(db, cleanupAdapter, {
          extraKeys: txResult.queuedStorageKeys,
          persistFn: persistDb,
          now: identityDeps?.now
        });

        res.clearCookie(COOKIE_NAME, { path: '/' });
        clearPendingVerificationCookie(res);
        clearPendingPhoneVerificationCookie(res);
        res.status(200).json({
          deleted: true,
          totalRowsDeleted: txResult.totalRowsDeleted,
          storageCleanupComplete: storageCleanup.complete,
          deletedIdentityFiles: storageCleanup.deletedFiles,
          failedStorageDeletions: storageCleanup.failedFiles,
          pendingStorageDeletions: storageCleanup.pendingFiles,
          ...(storageCleanup.complete
            ? {}
            : {
                warning:
                  'Your account and database records were permanently deleted, but one or more encrypted identity files could not be removed yet. Cleanup remains queued for safe retry.'
              })
        });
      } catch {
        res.status(500).json({ error: 'Unable to delete account right now.' });
      }
    }
  );

  // ============================================================================
  // 5. COMPANY DASHBOARD (STRICT TENANT ISOLATION)
  // ============================================================================
  router.get('/company/dashboard', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId;
    if (!companyId) {
      res.status(404).json({ error: 'No organization associated with this account.' });
      return;
    }

    const comp = queryOne<Record<string, unknown>>(db, `SELECT * FROM companies WHERE id = ?`, [
      companyId
    ]);
    if (!comp) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }

    const oppRows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE company_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`,
      [companyId]
    );
    const opportunities = oppRows.map((r) => hydrateOpportunityRow(db, r));

    const totalViews = opportunities.reduce((acc, o) => acc + o.viewsCount, 0);
    const totalApps = opportunities.reduce((acc, o) => acc + (o.applicationsCount || 0), 0);
    const shortlistedRow = queryOne<{ c: number }>(
      db,
      `SELECT COUNT(*) as c FROM applications a
       JOIN opportunities o ON o.id = a.opportunity_id
       WHERE o.company_id = ? AND a.status IN ('SHORTLISTED', 'INTERVIEW', 'ACCEPTED')`,
      [companyId]
    );

    res.json({
      company: {
        id: String(comp.id),
        name: String(comp.name),
        slug: String(comp.slug),
        officialEmail: String(comp.official_email),
        website: String(comp.website),
        logoUrl: comp.logo_url ? String(comp.logo_url) : null,
        country: String(comp.country),
        city: String(comp.city || ''),
        industry: String(comp.industry),
        description: String(comp.description),
        isVerified: Boolean(comp.is_verified),
        approvalStatus: comp.approval_status,
        isSuspended: Boolean(comp.is_suspended),
        createdAt: String(comp.created_at)
      },
      opportunities,
      analytics: {
        totalListings: opportunities.length,
        publishedListings: opportunities.filter((o) => o.status === 'PUBLISHED').length,
        pendingListings: opportunities.filter((o) => o.status === 'PENDING_APPROVAL').length,
        totalViews,
        totalApplications: totalApps,
        shortlistedCandidates: Number(shortlistedRow?.c || 0)
      }
    });
  });

  router.put('/company/profile', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId;
    if (!companyId) {
      res.status(404).json({ error: 'Organization not found.' });
      return;
    }
    const b = req.body || {};
    runStmt(
      db,
      `UPDATE companies SET
        name = COALESCE(?, name),
        website = COALESCE(?, website),
        country = COALESCE(?, country),
        city = COALESCE(?, city),
        industry = COALESCE(?, industry),
        description = COALESCE(?, description),
        updated_at = ?
       WHERE id = ?`,
      [
        b.name || null,
        b.website || null,
        b.country || null,
        b.city ?? null,
        b.industry || null,
        b.description || null,
        new Date().toISOString(),
        companyId
      ]
    );
    persistDb();
    res.json({ success: true });
  });

  router.post('/company/opportunities', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const parsed = opportunityInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job listing data.' });
      return;
    }

    const db = await getDb();
    const companyId = req.user!.companyId!;
    const comp = queryOne<Record<string, unknown>>(db, `SELECT * FROM companies WHERE id = ?`, [
      companyId
    ]);
    if (!comp || Boolean(comp.is_suspended)) {
      res.status(403).json({ error: 'Your organization is currently restricted from posting.' });
      return;
    }

    const d = parsed.data;
    // Duplicate detection check
    const duplicate = queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE company_id = ? AND LOWER(title) = LOWER(?) AND deleted_at IS NULL`,
      [companyId, d.title.trim()]
    );
    if (duplicate) {
      res.status(409).json({
        error: 'Duplicate listing detected: your organization already has a listing with this exact title.'
      });
      return;
    }

    // Verified + approved companies publish or enter moderation cleanly; unverified always enter PENDING_APPROVAL
    const initialStatus =
      Boolean(comp.is_verified) && comp.approval_status === 'APPROVED'
        ? 'PUBLISHED'
        : 'PENDING_APPROVAL';

    const oppId = `opp_${Date.now()}`;
    const slug = `${slugify(d.title)}-${slugify(d.country)}-${Date.now().toString().slice(-4)}`;
    const now = new Date().toISOString();

    const categorySlugMap: Record<string, string> = {
      INTERNATIONAL_JOB: 'international-jobs',
      REMOTE_JOB: 'remote-jobs',
      INTERNATIONAL_INTERNSHIP: 'internships',
      FULLY_FUNDED_SCHOLARSHIP: 'fully-funded-scholarships',
      UNDERGRADUATE_SCHOLARSHIP: 'undergraduate-scholarships',
      MASTERS_SCHOLARSHIP: 'masters-scholarships',
      PHD_SCHOLARSHIP: 'phd-scholarships',
      EXCHANGE_PROGRAM: 'exchange-programs',
      FREE_CERTIFICATION: 'free-certifications',
      FREE_COURSE: 'free-courses',
      FELLOWSHIP: 'fellowships',
      TRAINING_PROGRAM: 'training-programs'
    };

    runTransaction(db, () => {
      runStmt(
        db,
        `INSERT INTO opportunities (
          id, slug, title, organization_name, organization_verified, company_id, category_slug,
          type, country, city, work_mode, funding_type, compensation_text, salary_min, salary_max,
          currency, duration, deadline, published_at, status, is_featured, application_method,
          external_url, required_degree, minimum_gpa, eligible_nationalities, min_experience_years,
          field_of_study, summary, description, responsibilities_json, eligibility_json,
          benefits_json, required_documents_json, application_instructions, views_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          oppId,
          slug,
          d.title.trim(),
          String(comp.name),
          comp.is_verified ? 1 : 0,
          companyId,
          categorySlugMap[d.type] || 'international-jobs',
          d.type,
          d.country,
          d.city,
          d.workMode,
          d.fundingType,
          d.compensationText,
          d.salaryMin ?? null,
          d.salaryMax ?? null,
          d.currency,
          d.duration,
          new Date(d.deadline).toISOString(),
          now,
          initialStatus,
          d.applicationMethod,
          d.externalUrl ?? null,
          d.requiredDegree,
          d.minimumGpa ?? null,
          d.eligibleNationalities,
          d.minExperienceYears,
          d.fieldOfStudy,
          d.summary,
          d.description,
          JSON.stringify(d.responsibilities),
          JSON.stringify(d.eligibility),
          JSON.stringify(d.benefits),
          JSON.stringify(d.requiredDocuments),
          d.applicationInstructions,
          now,
          now
        ]
      );

      d.skills.forEach((sk, idx) => {
        const clean = sk.trim();
        if (!clean) return;
        let sRow = queryOne<{ id: string }>(
          db,
          `SELECT id FROM skills WHERE LOWER(name) = LOWER(?)`,
          [clean]
        );
        if (!sRow) {
          const newId = `sk_${Date.now()}_${idx}`;
          runStmt(db, `INSERT INTO skills (id, name, category) VALUES (?, ?, 'TECHNICAL')`, [
            newId,
            clean
          ]);
          sRow = { id: newId };
        }
        runStmt(
          db,
          `INSERT OR IGNORE INTO opportunity_skills (id, opportunity_id, skill_id, is_mandatory) VALUES (?, ?, ?, ?)`,
          [`osk_${Date.now()}_${idx}`, oppId, sRow.id, d.mandatorySkills.includes(clean) ? 1 : 0]
        );
      });
    });

    queryCache.invalidateOpportunityCaches();
    res.status(201).json({ id: oppId, slug, status: initialStatus });
  });

  router.patch('/company/opportunities/:id/archive', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId!;
    const row = queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE id = ? AND company_id = ?`,
      [req.params.id, companyId]
    );
    if (!row) {
      res.status(404).json({ error: 'Listing not found in your organization.' });
      return;
    }
    runStmt(db, `UPDATE opportunities SET status = 'ARCHIVED', updated_at = ? WHERE id = ?`, [
      new Date().toISOString(),
      row.id
    ]);
    persistDb();
    queryCache.invalidateOpportunityCaches();
    res.json({ success: true });
  });

  router.delete('/company/opportunities/:id', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId!;
    runStmt(
      db,
      `UPDATE opportunities SET deleted_at = ? WHERE id = ? AND company_id = ?`,
      [new Date().toISOString(), req.params.id, companyId]
    );
    persistDb();
    queryCache.invalidateOpportunityCaches();
    res.json({ success: true });
  });

  router.get('/company/applications', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId!;
    const search = String(req.query.q || '').trim().toLowerCase();

    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT a.*, o.title as opp_title, o.slug as opp_slug, o.type as opp_type, o.organization_name, o.country,
              u.full_name, u.email, u.country as user_country,
              up.headline, up.highest_degree, up.summary as user_summary, up.gpa, up.years_of_experience,
              cv.title as cv_title
       FROM applications a
       JOIN opportunities o ON o.id = a.opportunity_id
       JOIN users u ON u.id = a.user_id
       LEFT JOIN user_profiles up ON up.user_id = u.id
       LEFT JOIN cv_versions cv ON cv.id = a.cv_version_id
       WHERE o.company_id = ? AND o.deleted_at IS NULL
       ORDER BY a.created_at DESC`,
      [companyId]
    );

    const items = rows
      .map((r) => {
        const docs = queryAll<{ id: string; file_name: string; file_type: string; file_size: number }>(
          db,
          `SELECT id, file_name, file_type, file_size FROM application_documents WHERE application_id = ?`,
          [String(r.id)]
        );
        const uSkills = queryAll<{ name: string }>(
          db,
          `SELECT s.name FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ?`,
          [String(r.user_id)]
        );
        const applicantProfile = getFullApplicantProfile(db, String(r.user_id));

        return {
          id: String(r.id),
          opportunityId: String(r.opportunity_id),
          opportunityTitle: String(r.opp_title),
          opportunitySlug: String(r.opp_slug),
          opportunityType: r.opp_type,
          organizationName: String(r.organization_name),
          country: String(r.country),
          userId: String(r.user_id),
          applicantName: String(r.full_name),
          applicantEmail: String(r.email),
          applicantHeadline: String(r.headline || ''),
          applicantCountry: String(r.user_country || ''),
          applicantDegree: r.highest_degree ? String(r.highest_degree) : null,
          applicantSkills: uSkills.map((s) => s.name),
          applicantFullCv: applicantProfile,
          coverLetter: String(r.cover_letter),
          cvVersionTitle: r.cv_title ? String(r.cv_title) : 'Digital Profile CV',
          status: r.status,
          companyNotes: String(r.company_notes || ''),
          documents: docs.map((d) => ({
            id: d.id,
            fileName: d.file_name,
            fileType: d.file_type,
            fileSize: d.file_size
          })),
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at)
        };
      })
      .filter((item) => {
        if (!search) return true;
        return (
          item.applicantName.toLowerCase().includes(search) ||
          item.opportunityTitle.toLowerCase().includes(search) ||
          item.applicantSkills.some((s) => s.toLowerCase().includes(search))
        );
      });

    res.json({ applications: items });
  });

  router.patch('/company/applications/:id/status', requireAuth(['COMPANY']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const companyId = req.user!.companyId!;
    const { status, companyNotes } = req.body || {};

    const appRow = queryOne<{ id: string; user_id: string; opp_title: string }>(
      db,
      `SELECT a.id, a.user_id, o.title as opp_title
       FROM applications a
       JOIN opportunities o ON o.id = a.opportunity_id
       WHERE a.id = ? AND o.company_id = ?`,
      [req.params.id, companyId]
    );
    if (!appRow) {
      res.status(404).json({ error: 'Application not found in your organization.' });
      return;
    }

    const now = new Date().toISOString();
    runTransaction(db, () => {
      runStmt(
        db,
        `UPDATE applications SET status = ?, company_notes = COALESCE(?, company_notes), updated_at = ? WHERE id = ?`,
        [String(status), companyNotes ?? null, now, appRow.id]
      );
      runStmt(
        db,
        `INSERT INTO notifications (id, user_id, type, title, message, action_url, is_read, created_at)
         VALUES (?, ?, 'APPLICATION_STATUS', ?, ?, '/dashboard/applications', 0, ?)`,
        [
          `notif_${Date.now()}`,
          appRow.user_id,
          `Application Status Updated: ${String(status).replace('_', ' ')}`,
          `Your application for "${appRow.opp_title}" was updated to ${String(status).replace('_', ' ')}.`,
          now
        ]
      );
    });

    res.json({ success: true });
  });

  // ============================================================================
  // 6. ADMIN & SUPER ADMIN GOVERNANCE, MODERATION & ANALYTICS
  // ============================================================================
  router.get('/admin/overview', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (_req, res) => {
    const db = await getDb();
    const count = (sql: string) => Number(queryOne<{ c: number }>(db, sql)?.c || 0);

    const totalUsers = count(`SELECT COUNT(*) as c FROM users WHERE role = 'USER' AND deleted_at IS NULL`);
    const totalCompanies = count(`SELECT COUNT(*) as c FROM companies`);
    const totalJobs = count(
      `SELECT COUNT(*) as c FROM opportunities WHERE type IN ('INTERNATIONAL_JOB', 'REMOTE_JOB') AND deleted_at IS NULL`
    );
    const totalScholarships = count(
      `SELECT COUNT(*) as c FROM opportunities WHERE type IN ('FULLY_FUNDED_SCHOLARSHIP', 'UNDERGRADUATE_SCHOLARSHIP', 'MASTERS_SCHOLARSHIP', 'PHD_SCHOLARSHIP', 'EXCHANGE_PROGRAM', 'FELLOWSHIP') AND deleted_at IS NULL`
    );
    const totalInternships = count(
      `SELECT COUNT(*) as c FROM opportunities WHERE type = 'INTERNATIONAL_INTERNSHIP' AND deleted_at IS NULL`
    );
    const totalCertifications = count(
      `SELECT COUNT(*) as c FROM opportunities WHERE type IN ('FREE_CERTIFICATION', 'FREE_COURSE', 'TRAINING_PROGRAM') AND deleted_at IS NULL`
    );
    const activeOpportunities = count(
      `SELECT COUNT(*) as c FROM opportunities WHERE status = 'PUBLISHED' AND deleted_at IS NULL`
    );
    const pendingApprovals =
      count(`SELECT COUNT(*) as c FROM opportunities WHERE status = 'PENDING_APPROVAL' AND deleted_at IS NULL`) +
      count(`SELECT COUNT(*) as c FROM companies WHERE approval_status = 'PENDING'`);
    const totalApplications = count(`SELECT COUNT(*) as c FROM applications`);
    const externalClicks = count(`SELECT COUNT(*) as c FROM external_clicks`);
    const newsletterSubscribers = count(`SELECT COUNT(*) as c FROM newsletter_subscribers WHERE is_active = 1`);

    const openReports = queryAll<Record<string, unknown>>(
      db,
      `SELECT r.*, o.title as opp_title, o.slug as opp_slug
       FROM reports r
       JOIN opportunities o ON o.id = r.opportunity_id
       ORDER BY r.created_at DESC LIMIT 20`
    );

    const auditLogs = queryAll<Record<string, unknown>>(
      db,
      `SELECT a.*, u.full_name as actor_name, u.role as actor_role
       FROM audit_logs a
       JOIN users u ON u.id = a.actor_id
       ORDER BY a.created_at DESC LIMIT 25`
    );

    // Duplicate candidates check
    const duplicates = queryAll<Record<string, unknown>>(
      db,
      `SELECT LOWER(title) as norm_title, organization_name, COUNT(*) as cnt
       FROM opportunities
       WHERE deleted_at IS NULL
       GROUP BY LOWER(title), LOWER(organization_name)
       HAVING cnt > 1`
    );

    res.json({
      metrics: {
        totalUsers,
        totalCompanies,
        totalJobs,
        totalScholarships,
        totalInternships,
        totalCertifications,
        activeOpportunities,
        pendingApprovals,
        totalApplications,
        externalClicks,
        newsletterSubscribers
      },
      reports: openReports,
      auditLogs,
      duplicates
    });
  });

  router.get('/admin/opportunities', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (_req, res) => {
    const db = await getDb();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM opportunities WHERE deleted_at IS NULL ORDER BY created_at DESC`
    );
    res.json({ opportunities: rows.map((r) => hydrateOpportunityRow(db, r)) });
  });

  router.post('/admin/opportunities', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const parsed = opportunityInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid opportunity payload.' });
      return;
    }

    const db = await getDb();
    const d = parsed.data;
    const orgName = d.organizationName || 'Global Partner Institution';

    // Duplicate Detection
    const dup = queryOne<{ id: string }>(
      db,
      `SELECT id FROM opportunities WHERE LOWER(title) = LOWER(?) AND LOWER(organization_name) = LOWER(?) AND deleted_at IS NULL`,
      [d.title.trim(), orgName.trim()]
    );
    if (dup) {
      res.status(409).json({
        error: 'Duplicate opportunity detected with identical title and organization.'
      });
      return;
    }

    const oppId = `opp_${Date.now()}`;
    const slug = `${slugify(d.title)}-${slugify(d.country)}-${Date.now().toString().slice(-4)}`;
    const now = new Date().toISOString();

    const categorySlugMap: Record<string, string> = {
      INTERNATIONAL_JOB: 'international-jobs',
      REMOTE_JOB: 'remote-jobs',
      INTERNATIONAL_INTERNSHIP: 'internships',
      FULLY_FUNDED_SCHOLARSHIP: 'fully-funded-scholarships',
      UNDERGRADUATE_SCHOLARSHIP: 'undergraduate-scholarships',
      MASTERS_SCHOLARSHIP: 'masters-scholarships',
      PHD_SCHOLARSHIP: 'phd-scholarships',
      EXCHANGE_PROGRAM: 'exchange-programs',
      FREE_CERTIFICATION: 'free-certifications',
      FREE_COURSE: 'free-courses',
      FELLOWSHIP: 'fellowships',
      TRAINING_PROGRAM: 'training-programs'
    };

    runTransaction(db, () => {
      runStmt(
        db,
        `INSERT INTO opportunities (
          id, slug, title, organization_name, organization_verified, company_id, category_slug,
          type, country, city, work_mode, funding_type, compensation_text, salary_min, salary_max,
          currency, duration, deadline, published_at, status, is_featured, application_method,
          external_url, required_degree, minimum_gpa, eligible_nationalities, min_experience_years,
          field_of_study, summary, description, responsibilities_json, eligibility_json,
          benefits_json, required_documents_json, application_instructions, views_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PUBLISHED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          oppId,
          slug,
          d.title.trim(),
          orgName.trim(),
          categorySlugMap[d.type] || 'international-jobs',
          d.type,
          d.country,
          d.city,
          d.workMode,
          d.fundingType,
          d.compensationText,
          d.salaryMin ?? null,
          d.salaryMax ?? null,
          d.currency,
          d.duration,
          new Date(d.deadline).toISOString(),
          now,
          d.isFeatured ? 1 : 0,
          d.applicationMethod,
          d.externalUrl ?? null,
          d.requiredDegree,
          d.minimumGpa ?? null,
          d.eligibleNationalities,
          d.minExperienceYears,
          d.fieldOfStudy,
          d.summary,
          d.description,
          JSON.stringify(d.responsibilities),
          JSON.stringify(d.eligibility),
          JSON.stringify(d.benefits),
          JSON.stringify(d.requiredDocuments),
          d.applicationInstructions,
          now,
          now
        ]
      );

      runStmt(
        db,
        `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, metadata, created_at)
         VALUES (?, ?, 'CREATE_OPPORTUNITY', 'OPPORTUNITY', ?, ?, ?)`,
        [`aud_${Date.now()}`, req.user!.id, oppId, JSON.stringify({ title: d.title }), now]
      );
    });

    queryCache.invalidateOpportunityCaches();
    res.status(201).json({ id: oppId, slug });
  });

  router.patch('/admin/opportunities/:id', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const { status, isFeatured, deleted } = req.body || {};
    const now = new Date().toISOString();

    runTransaction(db, () => {
      if (deleted) {
        runStmt(db, `UPDATE opportunities SET deleted_at = ?, updated_at = ? WHERE id = ?`, [
          now,
          now,
          req.params.id
        ]);
      } else {
        if (status) {
          runStmt(db, `UPDATE opportunities SET status = ?, updated_at = ? WHERE id = ?`, [
            String(status),
            now,
            req.params.id
          ]);
        }
        if (typeof isFeatured === 'boolean') {
          runStmt(db, `UPDATE opportunities SET is_featured = ?, updated_at = ? WHERE id = ?`, [
            isFeatured ? 1 : 0,
            now,
            req.params.id
          ]);
        }
      }

      runStmt(
        db,
        `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, metadata, created_at)
         VALUES (?, ?, 'MODERATE_OPPORTUNITY', 'OPPORTUNITY', ?, ?, ?)`,
        [
          `aud_${Date.now()}`,
          req.user!.id,
          req.params.id,
          JSON.stringify({ status, isFeatured, deleted }),
          now
        ]
      );
    });

    queryCache.invalidateOpportunityCaches();
    res.json({ success: true });
  });

  router.get('/admin/companies', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (_req, res) => {
    const db = await getDb();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT * FROM companies ORDER BY created_at DESC`
    );
    res.json({
      companies: rows.map((c) => ({
        id: String(c.id),
        name: String(c.name),
        slug: String(c.slug),
        officialEmail: String(c.official_email),
        website: String(c.website),
        country: String(c.country),
        city: String(c.city || ''),
        industry: String(c.industry),
        description: String(c.description),
        isVerified: Boolean(c.is_verified),
        approvalStatus: c.approval_status,
        isSuspended: Boolean(c.is_suspended),
        createdAt: String(c.created_at)
      }))
    });
  });

  router.patch('/admin/companies/:id', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const { approvalStatus, isVerified, isSuspended } = req.body || {};
    const now = new Date().toISOString();

    runTransaction(db, () => {
      if (approvalStatus) {
        runStmt(db, `UPDATE companies SET approval_status = ?, updated_at = ? WHERE id = ?`, [
          String(approvalStatus),
          now,
          req.params.id
        ]);
      }
      if (typeof isVerified === 'boolean') {
        runStmt(db, `UPDATE companies SET is_verified = ?, updated_at = ? WHERE id = ?`, [
          isVerified ? 1 : 0,
          now,
          req.params.id
        ]);
        runStmt(
          db,
          `UPDATE opportunities SET organization_verified = ? WHERE company_id = ?`,
          [isVerified ? 1 : 0, req.params.id]
        );
      }
      if (typeof isSuspended === 'boolean') {
        runStmt(db, `UPDATE companies SET is_suspended = ?, updated_at = ? WHERE id = ?`, [
          isSuspended ? 1 : 0,
          now,
          req.params.id
        ]);
      }

      runStmt(
        db,
        `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, metadata, created_at)
         VALUES (?, ?, 'MODERATE_COMPANY', 'COMPANY', ?, ?, ?)`,
        [
          `aud_${Date.now()}`,
          req.user!.id,
          req.params.id,
          JSON.stringify({ approvalStatus, isVerified, isSuspended }),
          now
        ]
      );
    });

    queryCache.invalidateOpportunityCaches();
    res.json({ success: true });
  });

  router.get('/admin/users', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req, res) => {
    const db = await getDb();
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = queryAll<Record<string, unknown>>(
      db,
      `SELECT id, email, full_name, role, country, email_verified, is_suspended, created_at
       FROM users WHERE deleted_at IS NULL ORDER BY created_at DESC`
    ).filter((u) => {
      if (!q) return true;
      return (
        String(u.full_name).toLowerCase().includes(q) ||
        String(u.email).toLowerCase().includes(q) ||
        String(u.country).toLowerCase().includes(q)
      );
    });

    res.json({
      users: rows.map((u) => ({
        id: String(u.id),
        email: String(u.email),
        fullName: String(u.full_name),
        role: u.role,
        country: String(u.country),
        emailVerified: Boolean(u.email_verified),
        isSuspended: Boolean(u.is_suspended),
        createdAt: String(u.created_at)
      }))
    });
  });

  router.patch('/admin/users/:id', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    const { isSuspended } = req.body || {};
    const target = queryOne<{ role: string }>(db, `SELECT role FROM users WHERE id = ?`, [
      req.params.id
    ]);
    if (target?.role === 'SUPER_ADMIN' && req.user!.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Only Super Admins can modify Super Admin accounts.' });
      return;
    }

    const now = new Date().toISOString();
    runTransaction(db, () => {
      runStmt(db, `UPDATE users SET is_suspended = ?, updated_at = ? WHERE id = ?`, [
        isSuspended ? 1 : 0,
        now,
        req.params.id
      ]);
      runStmt(
        db,
        `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, metadata, created_at)
         VALUES (?, ?, ?, 'USER', ?, ?, ?)`,
        [
          `aud_${Date.now()}`,
          req.user!.id,
          isSuspended ? 'SUSPEND_USER' : 'RESTORE_USER',
          req.params.id,
          JSON.stringify({ isSuspended }),
          now
        ]
      );
    });

    res.json({ success: true });
  });

  router.patch('/admin/reports/:id', requireAuth(['ADMIN', 'SUPER_ADMIN']), async (req: AuthedRequest, res) => {
    const db = await getDb();
    runStmt(db, `UPDATE reports SET status = ? WHERE id = ?`, [
      String(req.body?.status || 'RESOLVED'),
      req.params.id
    ]);
    persistDb();
    res.json({ success: true });
  });

  return router;
}
