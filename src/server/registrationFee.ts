import type { Database } from 'sql.js';
import { queryOne, runStmt, runTransaction } from './db.ts';
import {
  REGISTRATION_FEE_AMOUNT_CENTS,
  REGISTRATION_FEE_CURRENCY,
  computeOnboardingDeadlineIso,
  isRegistrationFeeExemptAccount,
  isRegistrationFeePaid,
  type IdentityVerificationStatus,
  type RegistrationFeeCurrency,
  type RegistrationFeeMode,
  type RegistrationFeeStatus,
  type UserRole
} from '../shared/types.ts';
import { isDevIdentityTestingAllowed } from './identityVerification.ts';

interface RegistrationFeeUserRow {
  id: string;
  role: UserRole;
  is_legacy_account: number;
  email_verified: number;
  phone_verified: number;
  is_suspended: number;
  deleted_at: string | null;
  registration_fee_status: RegistrationFeeStatus;
  registration_fee_mode: RegistrationFeeMode;
  registration_fee_amount_cents: number;
  registration_fee_currency: RegistrationFeeCurrency;
  registration_fee_updated_at: string | null;
}

export interface RegistrationFeeStatusData {
  status: RegistrationFeeStatus;
  mode: RegistrationFeeMode;
  amountCents: number;
  currency: RegistrationFeeCurrency;
  updatedAt: string | null;
  isPaid: boolean;
  isExempt: boolean;
  demoModeEnabled: boolean;
  devIdentityTestingAllowed?: boolean;
}

export type GetRegistrationFeeStatusResult =
  | { ok: true; status: 200; data: RegistrationFeeStatusData }
  | { ok: false; status: 401 | 403; code: string; error: string };

export type ConfirmRegistrationFeeDemoResult =
  | {
      ok: true;
      status: 200;
      data: {
        success: true;
        demoMode: true;
        realPaymentProcessed: false;
        isPaid: false;
        status: 'DEMO_COMPLETED';
        mode: 'DEMO';
        amountCents: typeof REGISTRATION_FEE_AMOUNT_CENTS;
        currency: typeof REGISTRATION_FEE_CURRENCY;
        updatedAt: string;
        message: string;
        devIdentityTestingAllowed?: boolean;
      };
    }
  | {
      ok: false;
      status: 401 | 403 | 409;
      code: string;
      error: string;
      alreadyCompleted?: boolean;
      demoMode?: boolean;
      realPaymentProcessed?: false;
      isPaid?: boolean;
      feeStatus?: RegistrationFeeStatus;
      mode?: RegistrationFeeMode;
      amountCents?: number;
      currency?: RegistrationFeeCurrency;
      updatedAt?: string | null;
      devIdentityTestingAllowed?: boolean;
    };

/**
 * Returns true only when the server-side REGISTRATION_FEE_DEMO_MODE env flag
 * is explicitly set to "true". Defaults to disabled.
 */
export function isRegistrationFeeDemoModeEnabled(): boolean {
  return process.env.REGISTRATION_FEE_DEMO_MODE?.trim() === 'true';
}

function fetchFeeUserRow(db: Database, userId: string): RegistrationFeeUserRow | null {
  return queryOne<RegistrationFeeUserRow>(
    db,
    `SELECT id, role, is_legacy_account, email_verified, phone_verified,
            is_suspended, deleted_at,
            registration_fee_status, registration_fee_mode,
            registration_fee_amount_cents, registration_fee_currency,
            registration_fee_updated_at
     FROM users
     WHERE id = ?`,
    [userId]
  );
}

function resolveDevIdentityTestingAllowedForRow(
  row: Pick<
    RegistrationFeeUserRow,
    'role' | 'is_legacy_account' | 'email_verified' | 'phone_verified' | 'is_suspended' | 'deleted_at'
  >,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return (
    isDevIdentityTestingAllowed(env) &&
    !row.deleted_at &&
    !Boolean(row.is_suspended) &&
    row.role === 'USER' &&
    !Boolean(row.is_legacy_account) &&
    Boolean(row.email_verified) &&
    Boolean(row.phone_verified)
  );
}

/**
 * Returns non-sensitive registration fee status metadata for an authenticated Worker.
 */
export function getRegistrationFeeStatus(
  db: Database,
  userId: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): GetRegistrationFeeStatusResult {
  const row = fetchFeeUserRow(db, userId);
  if (!row || row.deleted_at || Boolean(row.is_suspended)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      error: 'Authentication required.'
    };
  }
  if (row.role !== 'USER') {
    return {
      ok: false,
      status: 403,
      code: 'WORKER_ONLY',
      error: 'Registration fee status is available only for Worker accounts.'
    };
  }

  const feeStatus = row.registration_fee_status;
  const feeMode = row.registration_fee_mode;
  const devIdentityTestingAllowed = resolveDevIdentityTestingAllowedForRow(row, env);

  return {
    ok: true,
    status: 200,
    data: {
      status: feeStatus,
      mode: feeMode,
      amountCents: Number(row.registration_fee_amount_cents),
      currency: row.registration_fee_currency,
      updatedAt: row.registration_fee_updated_at ? String(row.registration_fee_updated_at) : null,
      isPaid: isRegistrationFeePaid(feeStatus, feeMode),
      isExempt: isRegistrationFeeExemptAccount({
        role: row.role,
        isLegacyAccount: Boolean(row.is_legacy_account)
      }),
      demoModeEnabled: isRegistrationFeeDemoModeEnabled(),
      ...(devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {})
    }
  };
}

/**
 * Records a DEMO-only $1 USD registration fee confirmation for an eligible,
 * email-verified and phone-verified non-legacy Worker inside a transaction.
 *
 * Strictly never processes real payments and never sets status to PAID or mode to LIVE.
 */
export function confirmRegistrationFeeDemo(
  db: Database,
  userId: string,
  now: Date = new Date(),
  env: Readonly<Record<string, string | undefined>> = process.env
): ConfirmRegistrationFeeDemoResult {
  if (!isRegistrationFeeDemoModeEnabled()) {
    return {
      ok: false,
      status: 403,
      code: 'DEMO_MODE_DISABLED',
      error: 'Demo registration fee confirmation is currently disabled.'
    };
  }

  const nowIso = now.toISOString();

  return runTransaction<ConfirmRegistrationFeeDemoResult>(db, () => {
    const row = fetchFeeUserRow(db, userId);
    if (!row || row.deleted_at || Boolean(row.is_suspended)) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        error: 'Authentication required.'
      };
    }

    if (row.role !== 'USER') {
      return {
        ok: false,
        status: 403,
        code: 'WORKER_ONLY',
        error: 'Demo registration fee confirmation is restricted to Worker accounts.'
      };
    }

    if (
      isRegistrationFeeExemptAccount({
        role: row.role,
        isLegacyAccount: Boolean(row.is_legacy_account)
      })
    ) {
      return {
        ok: false,
        status: 403,
        code: 'REGISTRATION_FEE_EXEMPT',
        error: 'Legacy Worker accounts are exempt from the registration fee.'
      };
    }

    if (!Boolean(row.email_verified)) {
      return {
        ok: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before confirming the registration fee.'
      };
    }

    if (!Boolean(row.phone_verified)) {
      return {
        ok: false,
        status: 403,
        code: 'PHONE_VERIFICATION_REQUIRED',
        error: 'Verify your phone number before confirming the registration fee.'
      };
    }

    const currentStatus = row.registration_fee_status;
    const currentMode = row.registration_fee_mode;

    if (currentStatus === 'PAID' && currentMode === 'LIVE') {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_PAID',
        demoMode: false,
        realPaymentProcessed: false,
        isPaid: true,
        feeStatus: currentStatus,
        mode: currentMode,
        amountCents: Number(row.registration_fee_amount_cents),
        currency: row.registration_fee_currency,
        updatedAt: row.registration_fee_updated_at
          ? String(row.registration_fee_updated_at)
          : null,
        error: 'The registration fee has already been paid.'
      };
    }

    if (currentStatus === 'DEMO_COMPLETED' && currentMode === 'DEMO') {
      const devIdentityTestingAllowed = resolveDevIdentityTestingAllowedForRow(row, env);
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_DEMO_COMPLETED',
        alreadyCompleted: true,
        demoMode: true,
        realPaymentProcessed: false,
        isPaid: isRegistrationFeePaid(currentStatus, currentMode),
        feeStatus: currentStatus,
        mode: currentMode,
        amountCents: Number(row.registration_fee_amount_cents),
        currency: row.registration_fee_currency,
        updatedAt: row.registration_fee_updated_at
          ? String(row.registration_fee_updated_at)
          : null,
        ...(devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {}),
        error:
          'Demo registration fee confirmation was already completed. This is DEMO mode and no real payment was made.'
      };
    }

    if (currentStatus !== 'UNPAID' || currentMode !== 'NONE') {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_FEE_STATE',
        realPaymentProcessed: false,
        isPaid: false,
        error: 'Registration fee cannot be confirmed from the current account state.'
      };
    }

    runStmt(
      db,
      `UPDATE users
       SET registration_fee_status = 'DEMO_COMPLETED',
           registration_fee_mode = 'DEMO',
           registration_fee_amount_cents = ?,
           registration_fee_currency = ?,
           registration_fee_updated_at = ?
       WHERE id = ?
         AND role = 'USER'
         AND is_legacy_account = 0
         AND email_verified = 1
         AND phone_verified = 1
         AND is_suspended = 0
         AND deleted_at IS NULL
         AND registration_fee_status = 'UNPAID'
         AND registration_fee_mode = 'NONE'`,
      [REGISTRATION_FEE_AMOUNT_CENTS, REGISTRATION_FEE_CURRENCY, nowIso, row.id]
    );

    if (db.getRowsModified() !== 1) {
      return {
        ok: false,
        status: 409,
        code: 'FEE_STATE_CHANGED',
        realPaymentProcessed: false,
        isPaid: false,
        error: 'Registration fee state changed before confirmation completed. Please refresh.'
      };
    }

    const devIdentityTestingAllowed = resolveDevIdentityTestingAllowedForRow(row, env);

    return {
      ok: true,
      status: 200,
      data: {
        success: true,
        demoMode: true,
        realPaymentProcessed: false,
        isPaid: false,
        status: 'DEMO_COMPLETED',
        mode: 'DEMO',
        amountCents: REGISTRATION_FEE_AMOUNT_CENTS,
        currency: REGISTRATION_FEE_CURRENCY,
        updatedAt: nowIso,
        message:
          'DEMO mode confirmation recorded for the $1 USD registration fee. No real payment was made.',
        ...(devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {})
      }
    };
  });
}

export type RecordRealRegistrationFeePaymentResult =
  | {
      ok: true;
      data: {
        userId: string;
        status: 'PAID';
        mode: 'LIVE';
        registrationFeePaidAt: string;
        onboardingDeadlineAt: string;
        identityVerificationStatus: IdentityVerificationStatus;
        isRepayment: boolean;
      };
    }
  | {
      ok: false;
      status: 401 | 403 | 409;
      code: string;
      error: string;
    };

/**
 * Internal server-side domain helper for a future gateway-verified real $1 USD payment
 * webhook or settlement. Intentionally NOT exposed as a public HTTP endpoint.
 *
 * - Requires active, non-legacy, email-verified and phone-verified Worker (role = 'USER').
 * - Sets PAID/LIVE, registration_fee_paid_at, and a new 30-day onboarding_deadline_at.
 * - On re-payment after expiry, starts a new 30-day onboarding window.
 * - Strictly preserves identity_verification_status (previously APPROVED remains APPROVED).
 */
export function recordRealRegistrationFeePayment(
  db: Database,
  userId: string,
  now: Date = new Date()
): RecordRealRegistrationFeePaymentResult {
  const nowIso = now.toISOString();
  const deadlineIso = computeOnboardingDeadlineIso(nowIso);

  return runTransaction<RecordRealRegistrationFeePaymentResult>(db, () => {
    const row = queryOne<
      RegistrationFeeUserRow & {
        identity_verification_status: IdentityVerificationStatus;
        registration_fee_paid_at: string | null;
        onboarding_deadline_at: string | null;
        onboarding_completed_at: string | null;
      }
    >(
      db,
      `SELECT id, role, is_legacy_account, email_verified, phone_verified,
              is_suspended, deleted_at,
              registration_fee_status, registration_fee_mode,
              registration_fee_amount_cents, registration_fee_currency,
              registration_fee_updated_at,
              identity_verification_status,
              registration_fee_paid_at,
              onboarding_deadline_at,
              onboarding_completed_at
       FROM users
       WHERE id = ?`,
      [userId]
    );

    if (!row || row.deleted_at || Boolean(row.is_suspended)) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        error: 'Authentication required.'
      };
    }

    if (row.role !== 'USER') {
      return {
        ok: false,
        status: 403,
        code: 'WORKER_ONLY',
        error: 'Registration fee payment applies only to Worker accounts.'
      };
    }

    if (
      isRegistrationFeeExemptAccount({
        role: row.role,
        isLegacyAccount: Boolean(row.is_legacy_account)
      })
    ) {
      return {
        ok: false,
        status: 403,
        code: 'REGISTRATION_FEE_EXEMPT',
        error: 'Legacy Worker accounts are exempt from the registration fee.'
      };
    }

    if (!Boolean(row.email_verified)) {
      return {
        ok: false,
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before completing registration fee payment.'
      };
    }

    if (!Boolean(row.phone_verified)) {
      return {
        ok: false,
        status: 403,
        code: 'PHONE_VERIFICATION_REQUIRED',
        error: 'Verify your phone number before completing registration fee payment.'
      };
    }

    const alreadyPaidLive =
      row.registration_fee_status === 'PAID' && row.registration_fee_mode === 'LIVE';
    const existingDeadlineMs = row.onboarding_deadline_at
      ? new Date(row.onboarding_deadline_at).getTime()
      : NaN;
    const isExpiredIncomplete =
      alreadyPaidLive &&
      !row.onboarding_completed_at &&
      Number.isFinite(existingDeadlineMs) &&
      existingDeadlineMs <= now.getTime();

    if (alreadyPaidLive && !isExpiredIncomplete) {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_PAID',
        error: 'The registration fee is already paid for the active onboarding window.'
      };
    }

    // Intentionally never updates identity_verification_status or identity_verifications.status
    // so any previously APPROVED identity verification remains permanently approved.
    runStmt(
      db,
      `UPDATE users
       SET registration_fee_status = 'PAID',
           registration_fee_mode = 'LIVE',
           registration_fee_amount_cents = ?,
           registration_fee_currency = ?,
           registration_fee_updated_at = ?,
           registration_fee_paid_at = ?,
           onboarding_deadline_at = ?
       WHERE id = ?
         AND role = 'USER'
         AND is_legacy_account = 0
         AND email_verified = 1
         AND phone_verified = 1
         AND is_suspended = 0
         AND deleted_at IS NULL`,
      [
        REGISTRATION_FEE_AMOUNT_CENTS,
        REGISTRATION_FEE_CURRENCY,
        nowIso,
        nowIso,
        deadlineIso,
        row.id
      ]
    );

    if (db.getRowsModified() !== 1) {
      return {
        ok: false,
        status: 409,
        code: 'FEE_STATE_CHANGED',
        error: 'Registration fee state changed before payment could be recorded.'
      };
    }

    return {
      ok: true,
      data: {
        userId: row.id,
        status: 'PAID',
        mode: 'LIVE',
        registrationFeePaidAt: nowIso,
        onboardingDeadlineAt: deadlineIso,
        identityVerificationStatus: row.identity_verification_status,
        isRepayment: isExpiredIncomplete
      }
    };
  });
}
