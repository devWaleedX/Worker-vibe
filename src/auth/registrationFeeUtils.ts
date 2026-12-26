import { ApiError, apiFetch } from '../lib/api.ts';
import {
  isRegistrationFeeExemptAccount,
  isRegistrationFeePaid,
  type AuthUser,
  type RegistrationFeeCurrency,
  type RegistrationFeeMode,
  type RegistrationFeeStatus
} from '../shared/types.ts';

/**
 * Tracks whether the /identity-verification route exists in src/App.tsx.
 * Keep false until the Identity Verification step is implemented so the UI
 * shows a safe transitional message instead of redirecting to a missing route.
 */
export const IDENTITY_VERIFICATION_ROUTE_EXISTS = false as const;

export interface RegistrationFeeStatusResponse {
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

export interface DemoConfirmResponse {
  success: true;
  demoMode: true;
  realPaymentProcessed: false;
  isPaid: false;
  status: 'DEMO_COMPLETED';
  mode: 'DEMO';
  amountCents: number;
  currency: RegistrationFeeCurrency;
  updatedAt: string;
  message: string;
  devIdentityTestingAllowed?: boolean;
}

export type RegistrationFeeAccessDecision =
  | { allowed: true; redirectTo: null }
  | { allowed: false; redirectTo: string };

export type DemoFeeFlowResult =
  | { outcome: 'CONFIRMED'; status: RegistrationFeeStatusResponse; confirmation: DemoConfirmResponse }
  | { outcome: 'ALREADY_DEMO_COMPLETED'; status: RegistrationFeeStatusResponse }
  | { outcome: 'ALREADY_PAID'; status: RegistrationFeeStatusResponse }
  | { outcome: 'DEMO_DISABLED'; status: RegistrationFeeStatusResponse }
  | { outcome: 'EXEMPT'; status: RegistrationFeeStatusResponse }
  | { outcome: 'INVALID_STATE'; status: RegistrationFeeStatusResponse };

/**
 * Formats integer cents in USD (e.g. 100 -> "$1.00 USD").
 */
export function formatRegistrationFee(
  amountCents: number,
  currency: RegistrationFeeCurrency = 'USD'
): string {
  const safeCents = Number.isFinite(amountCents) ? amountCents : 100;
  return `$${(safeCents / 100).toFixed(2)} ${currency}`;
}

/**
 * Returns /identity-verification after demo confirmation strictly when the backend
 * confirms development-only identity testing access is allowed (and, when user info
 * is supplied, the account is a non-legacy, email- and phone-verified Worker).
 * Returns null in production so DEMO_COMPLETED remains restricted.
 */
export function getPostDemoConfirmationRedirect(options?: {
  devIdentityTestingAllowed?: boolean;
  user?: Pick<
    AuthUser,
    'role' | 'emailVerified' | 'phoneVerified' | 'isLegacyAccount'
  > | null;
}): string | null {
  if (options?.devIdentityTestingAllowed === true) {
    if (options.user !== undefined) {
      if (
        !options.user ||
        options.user.role !== 'USER' ||
        Boolean(options.user.isLegacyAccount) ||
        !Boolean(options.user.emailVerified) ||
        !Boolean(options.user.phoneVerified)
      ) {
        return null;
      }
    }
    return '/identity-verification';
  }
  return IDENTITY_VERIFICATION_ROUTE_EXISTS ? '/identity-verification' : null;
}

/**
 * Enforces /registration-fee access: only authenticated, email-verified,
 * phone-verified, non-legacy Worker accounts are permitted.
 */
export function getRegistrationFeeAccessDecision(
  user: Pick<
    AuthUser,
    'role' | 'emailVerified' | 'phoneVerified' | 'isLegacyAccount'
  > | null
): RegistrationFeeAccessDecision {
  if (!user) {
    return { allowed: false, redirectTo: '/auth?mode=login' };
  }
  if (user.role === 'COMPANY') {
    return { allowed: false, redirectTo: '/company/dashboard' };
  }
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') {
    return { allowed: false, redirectTo: '/admin/dashboard' };
  }
  if (isRegistrationFeeExemptAccount(user)) {
    return { allowed: false, redirectTo: '/dashboard' };
  }
  if (!user.emailVerified) {
    return { allowed: false, redirectTo: '/verify-email' };
  }
  if (!user.phoneVerified) {
    return { allowed: false, redirectTo: '/verify-phone' };
  }
  return { allowed: true, redirectTo: null };
}

/**
 * Strictly determines whether the current status represents a genuine paid state.
 * DEMO_COMPLETED / DEMO is never treated as PAID.
 */
export function isFeeReallyPaid(
  status: Pick<RegistrationFeeStatusResponse, 'status' | 'mode'> | null | undefined
): boolean {
  if (!status) return false;
  return isRegistrationFeePaid(status.status, status.mode);
}

/**
 * Returns true only when an eligible Worker can submit a demo confirmation right now.
 */
export function canSubmitDemoConfirmation(
  status: RegistrationFeeStatusResponse | null | undefined
): boolean {
  if (!status) return false;
  if (status.isExempt) return false;
  if (isFeeReallyPaid(status)) return false;
  return (
    status.status === 'UNPAID' &&
    status.mode === 'NONE' &&
    status.demoModeEnabled === true
  );
}

/**
 * Maps backend registration fee error codes to clear, user-friendly messages.
 */
export function getFriendlyRegistrationFeeError(
  code: string | undefined,
  fallback?: string
): string {
  switch (code) {
    case 'DEMO_MODE_DISABLED':
      return 'Demo registration fee confirmation is currently disabled on the server. No payment has been made.';
    case 'EMAIL_VERIFICATION_REQUIRED':
      return 'Please verify your email address before continuing.';
    case 'PHONE_VERIFICATION_REQUIRED':
      return 'Please verify your phone number before continuing.';
    case 'REGISTRATION_FEE_EXEMPT':
      return 'Your account is exempt from the Worker registration fee.';
    case 'ALREADY_DEMO_COMPLETED':
      return 'Demo registration fee step completed. No real payment was made.';
    case 'ALREADY_PAID':
      return 'Your registration fee has already been paid.';
    case 'UNEXPECTED_PAYMENT_PAYLOAD':
      return 'Demo confirmation does not accept card, bank, or payment details.';
    case 'WORKER_ONLY':
      return 'This registration fee step is only for Worker accounts.';
    case 'AUTH_REQUIRED':
      return 'Your session has expired. Please sign in again to continue.';
    case 'IP_RATE_LIMIT_REACHED':
      return 'Too many requests. Please wait a moment and try again.';
    default:
      return fallback || 'Unable to process the registration fee demo step right now. Please try again.';
  }
}

/**
 * Calls GET /api/auth/registration-fee/status.
 */
export function fetchRegistrationFeeStatus(): Promise<RegistrationFeeStatusResponse> {
  return apiFetch<RegistrationFeeStatusResponse>('/auth/registration-fee/status');
}

/**
 * Calls POST /api/auth/registration-fee/demo-confirm with an empty JSON body.
 * Never submits card, bank, token, transaction, amount, status, or mode fields.
 */
export async function submitDemoFeeConfirmation(): Promise<DemoConfirmResponse> {
  const res = await apiFetch<DemoConfirmResponse>('/auth/registration-fee/demo-confirm', {
    method: 'POST',
    body: JSON.stringify({})
  });

  if (
    res.status !== 'DEMO_COMPLETED' ||
    res.mode !== 'DEMO' ||
    res.realPaymentProcessed !== false ||
    isRegistrationFeePaid(res.status, res.mode)
  ) {
    throw new ApiError(
      'Received an unexpected demo confirmation response from the server.',
      502,
      { code: 'INVALID_DEMO_RESPONSE' }
    );
  }

  return res;
}

/**
 * Executes the guarded click flow for "Continue (Demo Mode)":
 * 1. Re-reads GET /api/auth/registration-fee/status.
 * 2. Proceeds to POST /api/auth/registration-fee/demo-confirm ONLY if UNPAID, NONE,
 *    not exempt, and demoModeEnabled is true.
 * 3. Never submits a duplicate confirmation when already DEMO_COMPLETED or PAID.
 */
export async function executeDemoFeeConfirmationFlow(
  deps: {
    getStatus?: () => Promise<RegistrationFeeStatusResponse>;
    confirmDemo?: () => Promise<DemoConfirmResponse>;
  } = {}
): Promise<DemoFeeFlowResult> {
  const getStatus = deps.getStatus ?? fetchRegistrationFeeStatus;
  const confirmDemo = deps.confirmDemo ?? submitDemoFeeConfirmation;

  const freshStatus = await getStatus();

  if (freshStatus.isExempt) {
    return { outcome: 'EXEMPT', status: freshStatus };
  }

  if (isFeeReallyPaid(freshStatus)) {
    return { outcome: 'ALREADY_PAID', status: freshStatus };
  }

  if (freshStatus.status === 'DEMO_COMPLETED' && freshStatus.mode === 'DEMO') {
    return { outcome: 'ALREADY_DEMO_COMPLETED', status: freshStatus };
  }

  if (!freshStatus.demoModeEnabled) {
    return { outcome: 'DEMO_DISABLED', status: freshStatus };
  }

  if (freshStatus.status !== 'UNPAID' || freshStatus.mode !== 'NONE') {
    return { outcome: 'INVALID_STATE', status: freshStatus };
  }

  try {
    const confirmation = await confirmDemo();
    const devIdentityTestingAllowed =
      confirmation.devIdentityTestingAllowed === true ||
      freshStatus.devIdentityTestingAllowed === true;
    const updatedStatus: RegistrationFeeStatusResponse = {
      status: 'DEMO_COMPLETED',
      mode: 'DEMO',
      amountCents: confirmation.amountCents,
      currency: confirmation.currency,
      updatedAt: confirmation.updatedAt,
      isPaid: false,
      isExempt: false,
      demoModeEnabled: freshStatus.demoModeEnabled,
      ...(devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {})
    };
    return {
      outcome: 'CONFIRMED',
      status: updatedStatus,
      confirmation
    };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'ALREADY_DEMO_COMPLETED') {
      const devIdentityTestingAllowed =
        err.data?.devIdentityTestingAllowed === true ||
        freshStatus.devIdentityTestingAllowed === true;
      const safeStatus: RegistrationFeeStatusResponse = {
        status: 'DEMO_COMPLETED',
        mode: 'DEMO',
        amountCents:
          typeof err.data?.amountCents === 'number'
            ? err.data.amountCents
            : freshStatus.amountCents,
        currency: freshStatus.currency,
        updatedAt:
          typeof err.data?.updatedAt === 'string'
            ? err.data.updatedAt
            : freshStatus.updatedAt,
        isPaid: false,
        isExempt: false,
        demoModeEnabled: freshStatus.demoModeEnabled,
        ...(devIdentityTestingAllowed ? { devIdentityTestingAllowed: true } : {})
      };
      return { outcome: 'ALREADY_DEMO_COMPLETED', status: safeStatus };
    }
    throw err;
  }
}
