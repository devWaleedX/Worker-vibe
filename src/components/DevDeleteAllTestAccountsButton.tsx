import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, KeyRound, Loader2, ShieldAlert, Trash2, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface DevTestAccountPreview {
  id: string;
  email: string;
  fullName: string;
  country: string;
  createdAt: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  onboardingStatus: string;
  ownershipProof: 'DEV_OWNER_KEY_ALLOWLISTED';
  evidence: string[];
  dependentCounts: Record<string, number>;
  totalDependentRows: number;
}

interface DevExcludedAccountPreview {
  id: string;
  email: string;
  role: string;
  reason: string;
}

interface DevTestAccountsReport {
  devMode: boolean;
  allowlistConfigured: boolean;
  confirmationPhrase: string;
  eligibleAccounts: DevTestAccountPreview[];
  excludedAccounts: DevExcludedAccountPreview[];
}

interface DevDeleteAllResponse {
  success: boolean;
  deletedAccounts: Array<{ id: string; email: string }>;
  deletedCounts: Record<string, number>;
  totalRowsDeleted: number;
  deletedSelf: boolean;
  storageCleanupComplete?: boolean;
  deletedIdentityFiles?: number;
  failedStorageDeletions?: number;
  pendingStorageDeletions?: number;
  warning?: string;
}

const DEV_CSRF_HEADER_VALUE = 'WorkerVibes-DevTestReset';

export function DevDeleteAllTestAccountsButton() {
  const { user, setUser, refreshUser } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'unlock' | 'preview' | 'confirm'>('unlock');
  const [devResetKey, setDevResetKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<DevTestAccountsReport | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState('');

  // Never render outside Vite local development mode.
  if (!import.meta.env.DEV) {
    return null;
  }

  const requiredPhrase = report?.confirmationPhrase || 'DELETE ALL TEST ACCOUNTS';
  const eligibleCount = report?.eligibleAccounts.length ?? 0;

  const resetModalState = () => {
    setStep('unlock');
    setDevResetKey('');
    setError('');
    setReport(null);
    setAcknowledged(false);
    setConfirmText('');
  };

  const closeModal = () => {
    if (deleting) return;
    setOpen(false);
    resetModalState();
  };

  const handleOpen = () => {
    resetModalState();
    setOpen(true);
  };

  const handleUnlockAndPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!devResetKey.trim() || loading) return;

    setLoading(true);
    setError('');
    setReport(null);
    try {
      const data = await apiFetch<DevTestAccountsReport>('/dev/test-accounts/preview', {
        method: 'POST',
        headers: {
          'X-Requested-With': DEV_CSRF_HEADER_VALUE,
          'X-Dev-Reset-Key': devResetKey.trim()
        },
        body: JSON.stringify({})
      });
      setReport(data);
      setStep('preview');
    } catch (err) {
      setError((err as Error).message || 'Unable to unlock local testing account utility.');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDeleteAll = async () => {
    if (!report || report.eligibleAccounts.length === 0 || deleting) return;
    if (!acknowledged || confirmText.trim() !== requiredPhrase) return;

    setDeleting(true);
    setError('');
    try {
      const res = await apiFetch<DevDeleteAllResponse>('/dev/test-accounts/delete-all', {
        method: 'POST',
        headers: {
          'X-Requested-With': DEV_CSRF_HEADER_VALUE,
          'X-Dev-Reset-Key': devResetKey.trim()
        },
        body: JSON.stringify({
          accountIds: report.eligibleAccounts.map((acct) => acct.id),
          confirmation: requiredPhrase
        })
      });

      const deletedCount = res.deletedAccounts.length;
      if (res.storageCleanupComplete === false) {
        showToast(
          res.warning ||
            `Deleted ${deletedCount} testing account${deletedCount === 1 ? '' : 's'}, but ${res.pendingStorageDeletions ?? 1} identity file(s) remain queued for cleanup retry.`,
          'error'
        );
      } else {
        showToast(
          `Deleted ${deletedCount} testing account${deletedCount === 1 ? '' : 's'} (${res.totalRowsDeleted} total rows).`,
          'success'
        );
      }

      setOpen(false);
      resetModalState();

      if (res.deletedSelf || (user && res.deletedAccounts.some((a) => a.id === user.id))) {
        queryClient.clear();
        setUser(null);
        navigate('/auth?mode=login', { replace: true });
      } else {
        await queryClient.invalidateQueries();
        await refreshUser();
      }
    } catch (err) {
      setError((err as Error).message || 'Failed to delete testing accounts. No changes were saved.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        data-testid="dev-delete-all-test-accounts-btn"
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100/80"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0 text-amber-700" />
        <span>Delete All My Test Accounts</span>
        <span className="rounded bg-amber-200/80 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-amber-950">
          Dev
        </span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dev-reset-all-dialog-title"
        >
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 bg-amber-50/60 px-5 py-4">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div>
                  <h2
                    id="dev-reset-all-dialog-title"
                    className="text-sm font-bold text-slate-900"
                  >
                    {step === 'unlock'
                      ? 'Unlock Local Test Account Reset'
                      : step === 'preview'
                        ? 'Delete All My Test Accounts (Local Dev Only)'
                        : 'Final Confirmation — Permanent Deletion'}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    Temporary local development utility. Hidden and unregistered in production.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={deleting}
                aria-label="Close dialog"
                className="rounded-lg p-1 text-slate-500 transition hover:bg-white hover:text-slate-900 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[68vh] overflow-y-auto px-5 py-4 space-y-4">
              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
                >
                  {error}
                </div>
              )}

              {step === 'unlock' && (
                <form id="dev-reset-unlock-form" onSubmit={handleUnlockAndPreview} className="space-y-3">
                  <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-700">
                    <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <p>
                      No Worker or Admin login is required. Enter your local{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        DEV_TEST_RESET_SECRET
                      </span>{' '}
                      from <span className="font-mono">.env</span> to preview eligible testing
                      accounts listed in{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        DEV_TEST_ACCOUNT_EMAILS
                      </span>
                      .
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="dev-reset-secret-input"
                      className="block text-xs font-semibold text-slate-800 mb-1.5"
                    >
                      Local Development Reset Key
                    </label>
                    <input
                      id="dev-reset-secret-input"
                      type="password"
                      autoComplete="off"
                      required
                      value={devResetKey}
                      onChange={(e) => setDevResetKey(e.target.value)}
                      placeholder="Enter DEV_TEST_RESET_SECRET"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-mono text-slate-900 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-200"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Held in memory only while this dialog is open — never saved in the browser.
                    </p>
                  </div>
                </form>
              )}

              {loading && (
                <div className="flex items-center justify-center gap-2 py-4 text-xs font-medium text-slate-600">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Verifying key and inspecting local accounts...</span>
                </div>
              )}

              {!loading && report && step === 'preview' && (
                <>
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 mb-2">
                      Eligible testing accounts to delete ({eligibleCount})
                    </h3>
                    {eligibleCount === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
                        {report.allowlistConfigured
                          ? 'No eligible testing Worker accounts were found. No database changes will be made.'
                          : 'DEV_TEST_ACCOUNT_EMAILS is not configured in local .env. Add only your testing email(s) there and restart the dev server to authorize deletion.'}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {report.eligibleAccounts.map((acct) => (
                          <div
                            key={acct.id}
                            className="rounded-xl border border-red-200 bg-red-50/40 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-900 break-all">
                                {acct.email}
                              </span>
                              <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                                {acct.onboardingStatus || 'PENDING'}
                              </span>
                            </div>
                            <p className="font-mono text-[11px] text-slate-600 break-all">
                              ID: {acct.id}
                            </p>
                            <p className="text-[11px] text-slate-600">
                              Created: {new Date(acct.createdAt).toLocaleString()} · Email{' '}
                              {acct.emailVerified ? 'verified' : 'unverified'} · Phone{' '}
                              {acct.phoneVerified ? 'verified' : 'unverified'}
                            </p>
                            <p className="text-[11px] text-slate-700">
                              Dependent records ({acct.totalDependentRows}):{' '}
                              {Object.keys(acct.dependentCounts).length === 0
                                ? 'none'
                                : Object.entries(acct.dependentCounts)
                                    .map(([table, count]) => `${table} (${count})`)
                                    .join(', ')}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              Ownership: Verified via DEV_TEST_RESET_SECRET + DEV_TEST_ACCOUNT_EMAILS
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {report.excludedAccounts.length > 0 && (
                    <div>
                      <h3 className="text-xs font-bold text-slate-900 mb-2">
                        Protected / excluded accounts ({report.excludedAccounts.length})
                      </h3>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {report.excludedAccounts.map((acct) => (
                          <div
                            key={acct.id}
                            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-800 break-all">
                                {acct.email}
                              </span>
                              <span className="font-mono text-[10px] text-slate-500 shrink-0">
                                {acct.role}
                              </span>
                            </div>
                            <p className="text-slate-600 mt-0.5">{acct.reason}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {!loading && report && step === 'confirm' && (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                    <div>
                      <p className="font-bold">
                        Permanently delete ALL {eligibleCount} eligible testing account
                        {eligibleCount === 1 ? '' : 's'} and their dependent records:
                      </p>
                      <ul className="mt-1.5 list-disc pl-4 space-y-0.5 font-mono text-[11px]">
                        {report.eligibleAccounts.map((acct) => (
                          <li key={acct.id} className="break-all">
                            {acct.email} ({acct.id})
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(e) => setAcknowledged(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-red-600 focus:ring-red-500"
                    />
                    <span>
                      I confirm these accounts are local testing accounts and understand this
                      action cannot be undone.
                    </span>
                  </label>

                  <div>
                    <label
                      htmlFor="dev-reset-all-confirm-input"
                      className="block text-xs font-semibold text-slate-800 mb-1.5"
                    >
                      Type <span className="font-mono text-red-700">{requiredPhrase}</span> to
                      confirm
                    </label>
                    <input
                      id="dev-reset-all-confirm-input"
                      type="text"
                      autoComplete="off"
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      placeholder={requiredPhrase}
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-mono text-slate-900 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-200"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
              <button
                type="button"
                onClick={
                  step === 'confirm'
                    ? () => setStep('preview')
                    : step === 'preview'
                      ? () => {
                          setError('');
                          setStep('unlock');
                        }
                      : closeModal
                }
                disabled={deleting || loading}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
              >
                {step === 'unlock' ? 'Cancel' : 'Back'}
              </button>

              {step === 'unlock' && (
                <button
                  type="submit"
                  form="dev-reset-unlock-form"
                  disabled={loading || !devResetKey.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Unlock &amp; Preview Accounts</span>
                </button>
              )}

              {step === 'preview' && (
                <button
                  type="button"
                  disabled={loading || eligibleCount === 0}
                  onClick={() => {
                    setError('');
                    setStep('confirm');
                  }}
                  className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Continue to Confirmation ({eligibleCount})
                </button>
              )}

              {step === 'confirm' && (
                <button
                  type="button"
                  disabled={
                    deleting || !acknowledged || confirmText.trim() !== requiredPhrase
                  }
                  onClick={handleConfirmDeleteAll}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{deleting ? 'Deleting...' : `Delete All (${eligibleCount})`}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
