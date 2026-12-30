import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  Camera,
  CheckCircle2,
  Eye,
  FileImage,
  History,
  Info,
  Loader2,
  LockKeyhole,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { ApiError, syncDocumentMeta } from '../lib/api.ts';
import { SelfieCameraCapture } from './SelfieCameraCapture.tsx';
import authImage from '../assets/images/hero_modern_tech_office_1794298134147.jpg';
import type {
  IdentityDocumentKind,
  IdentityDocumentType,
  IdentityVerificationStatus
} from '../shared/types.ts';
import {
  FUTURE_PAID_VERIFICATION_CAPABILITIES,
  IDENTITY_DOCUMENT_KIND_META,
  IDENTITY_DOCUMENT_TYPE_OPTIONS,
  deleteIdentityDocument,
  fetchIdentityDocumentBlob,
  fetchIdentityHistory,
  fetchIdentityRequirements,
  fetchIdentityStatus,
  formatFileSize,
  formatProviderStatusLabel,
  formatShortDate,
  getDocumentRequirementForType,
  getFriendlyIdentityError,
  getIdentityStatusMeta,
  getIdentityVerificationAccessDecision,
  isIdentityEditable,
  saveIdentityDraft,
  submitIdentityVerification,
  uploadIdentityDocument,
  validateIdentityForm,
  validateIdentityImageFile,
  type IdentityDocumentRequirementView,
  type IdentityFormValidationErrors,
  type IdentityStatusResponse,
  type PublicIdentityDocumentSummary
} from './identityVerificationUtils.ts';

type BannerState = {
  tone: 'success' | 'warning' | 'error' | 'info';
  text: string;
};

type SlotUploadState = {
  uploading: boolean;
  progress: number;
  error: string;
};

const BANNER_STYLES: Record<BannerState['tone'], string> = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-950',
  warning: 'border-amber-200 bg-amber-50 text-amber-950',
  error: 'border-red-200 bg-red-50 text-red-950',
  info: 'border-sky-200 bg-sky-50 text-sky-950'
};

const STATUS_SURFACE_STYLES: Record<
  'neutral' | 'info' | 'success' | 'warning' | 'error',
  string
> = {
  neutral: 'border-slate-200 bg-slate-50/70 text-slate-900',
  info: 'border-sky-200 bg-sky-50/80 text-sky-950',
  success: 'border-emerald-200 bg-emerald-50/80 text-emerald-950',
  warning: 'border-amber-200 bg-amber-50/80 text-amber-950',
  error: 'border-red-200 bg-red-50/80 text-red-950'
};

function StatusIcon({ status }: { status: IdentityVerificationStatus }) {
  switch (status) {
    case 'APPROVED':
      return <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />;
    case 'PENDING_REVIEW':
      return <Info className="h-5 w-5 shrink-0 text-sky-700" />;
    case 'RESUBMISSION_REQUIRED':
      return <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" />;
    case 'REJECTED':
      return <XCircle className="h-5 w-5 shrink-0 text-red-700" />;
    default:
      return <ShieldCheck className="h-5 w-5 shrink-0 text-teal-700" />;
  }
}

export function IdentityVerificationPage() {
  const { user, isLoading: authLoading, setUser, refreshUser, logout } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const isMountedRef = useRef(true);
  const previewUrlCacheRef = useRef<Record<string, string>>({});
  const fileInputRefs = useRef<Partial<Record<IdentityDocumentKind, HTMLInputElement | null>>>({});

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [accessDeniedMessage, setAccessDeniedMessage] = useState('');
  const [accessDeniedCode, setAccessDeniedCode] = useState('');
  const [redirectOverride, setRedirectOverride] = useState<string | null>(null);

  const [statusData, setStatusData] = useState<IdentityStatusResponse | null>(null);
  const [requirementsByType, setRequirementsByType] = useState<
    IdentityDocumentRequirementView[]
  >([]);

  // Form state
  const [documentType, setDocumentType] = useState<IdentityDocumentType>('NATIONAL_ID');
  const [legalFullName, setLegalFullName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [documentCountry, setDocumentCountry] = useState('');
  const [documentNumber, setDocumentNumber] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [formErrors, setFormErrors] = useState<IdentityFormValidationErrors>({});
  const [savingDraft, setSavingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  // Per-slot upload progress, errors & preview URLs
  const [slotStates, setSlotStates] = useState<Partial<Record<IdentityDocumentKind, SlotUploadState>>>({});
  const [localPreviews, setLocalPreviews] = useState<Partial<Record<IdentityDocumentKind, string>>>({});
  const [serverPreviewModal, setServerPreviewModal] = useState<{
    title: string;
    url: string;
  } | null>(null);
  const [loadingPreviewDocId, setLoadingPreviewDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [selfieCameraOpen, setSelfieCameraOpen] = useState(false);

  const access = useMemo(() => getIdentityVerificationAccessDecision(user), [user]);

  useEffect(() => {
    syncDocumentMeta('Identity Verification – Worker Vibes');
    isMountedRef.current = true;
    const cacheRef = previewUrlCacheRef;
    return () => {
      isMountedRef.current = false;
      Object.values(cacheRef.current).forEach((url) => URL.revokeObjectURL(url));
      cacheRef.current = {};
    };
  }, []);

  const clearPreviewUrl = useCallback((key: string) => {
    const existing = previewUrlCacheRef.current[key];
    if (existing) {
      URL.revokeObjectURL(existing);
      delete previewUrlCacheRef.current[key];
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    setUser(null);
    setRedirectOverride('/auth?mode=login');
  }, [setUser]);

  const applyServerSnapshot = useCallback((data: IdentityStatusResponse) => {
    setStatusData(data);
    setRequirementsByType(data.requiredDocuments ?? []);
    if (data.verification) {
      setDocumentType(data.verification.documentType);
      setLegalFullName(data.verification.legalFullName);
      setDateOfBirth(data.verification.dateOfBirth);
      setDocumentCountry(data.verification.documentCountry);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    setAccessDeniedMessage('');
    setAccessDeniedCode('');
    try {
      const snapshot = await fetchIdentityStatus();
      if (!isMountedRef.current) return;
      applyServerSnapshot(snapshot);
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      if (apiErr?.status === 403) {
        setAccessDeniedCode(apiErr.code || 'FORBIDDEN');
        setAccessDeniedMessage(getFriendlyIdentityError(apiErr.code, apiErr.message));
        return;
      }
      setLoadError(getFriendlyIdentityError(apiErr?.code, (err as Error)?.message));
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [applyServerSnapshot, handleUnauthorized]);

  useEffect(() => {
    if (authLoading) return;
    const allowDevServerCheck =
      import.meta.env.DEV && access.denialCode === 'DEMO_FEE_NOT_PAID';
    if (!access.allowed && !allowDevServerCheck) {
      setLoading(false);
      if (access.redirectTo) {
        setRedirectOverride(access.redirectTo);
      } else {
        setAccessDeniedCode(access.denialCode || 'FORBIDDEN');
        setAccessDeniedMessage(access.denialMessage || 'You are not eligible for identity verification.');
      }
      return;
    }
    loadStatus();
  }, [authLoading, access, loadStatus]);

  const handleDocumentTypeChange = async (nextType: IdentityDocumentType) => {
    setDocumentType(nextType);
    setFormErrors((prev) => ({ ...prev, documentType: undefined, documentNumber: undefined }));
    setBanner(null);
    try {
      const res = await fetchIdentityRequirements(nextType);
      if (!isMountedRef.current) return;
      setRequirementsByType((prev) => {
        const others = prev.filter((item) => item.documentType !== nextType);
        return [...others, ...res.requiredDocuments];
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      }
    }
  };

  const handleSaveDraft = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setBanner(null);

    const validation = validateIdentityForm(
      { documentType, legalFullName, dateOfBirth, documentCountry, documentNumber, consentAccepted },
      { requireConsent: false }
    );
    setFormErrors(validation.errors);
    if (!validation.valid) {
      setBanner({
        tone: 'error',
        text: 'Check the highlighted identity details and try again.'
      });
      return;
    }

    setSavingDraft(true);
    try {
      const res = await saveIdentityDraft({
        documentType,
        legalFullName: legalFullName.trim(),
        dateOfBirth: dateOfBirth.trim(),
        documentCountry: documentCountry.trim(),
        documentNumber: documentNumber.trim()
      });
      if (!isMountedRef.current) return;
      setDocumentNumber('');
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              status: res.verification.status,
              verification: res.verification,
              resubmission: res.resubmission
            }
          : prev
      );
      setRequirementsByType((prev) => {
        const others = prev.filter((r) => r.documentType !== res.requiredDocuments.documentType);
        return [...others, res.requiredDocuments];
      });
      const msg = 'Identity details saved securely. Only a hash and the last 4 digits are stored.';
      setBanner({ tone: 'success', text: msg });
      showToast('Identity details saved.', 'success');
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      const friendly = getFriendlyIdentityError(apiErr?.code, (err as Error)?.message);
      setBanner({ tone: 'error', text: friendly });
      showToast(friendly, 'error');
    } finally {
      if (isMountedRef.current) {
        setSavingDraft(false);
      }
    }
  };

  const handleFileSelected = async (
    kind: IdentityDocumentKind,
    file: File | undefined | null,
    replace: boolean
  ) => {
    if (!file) return;

    // Reset input value so selecting the same filename again triggers onChange
    const inputEl = fileInputRefs.current[kind];
    if (inputEl) inputEl.value = '';

    setBanner(null);

    const fileCheck = validateIdentityImageFile(file);
    if (!fileCheck.ok) {
      setSlotStates((prev) => ({
        ...prev,
        [kind]: { uploading: false, progress: 0, error: fileCheck.error }
      }));
      return;
    }

    if (!statusData?.verification) {
      setSlotStates((prev) => ({
        ...prev,
        [kind]: {
          uploading: false,
          progress: 0,
          error: 'Save your identity details in Step 1 before uploading documents.'
        }
      }));
      return;
    }

    if (statusData.verification.documentType !== documentType) {
      setSlotStates((prev) => ({
        ...prev,
        [kind]: {
          uploading: false,
          progress: 0,
          error: 'Save your updated document type in Step 1 before uploading this image.'
        }
      }));
      return;
    }

    // Immediate client-side preview (revoked cleanly on replace/unmount)
    const previewKey = `local:${kind}`;
    clearPreviewUrl(previewKey);
    const localUrl = URL.createObjectURL(file);
    previewUrlCacheRef.current[previewKey] = localUrl;
    setLocalPreviews((prev) => ({ ...prev, [kind]: localUrl }));

    setSlotStates((prev) => ({
      ...prev,
      [kind]: { uploading: true, progress: 0, error: '' }
    }));

    try {
      const res = await uploadIdentityDocument(
        { file, kind, documentType, replace },
        (percent) => {
          if (!isMountedRef.current) return;
          setSlotStates((prev) => ({
            ...prev,
            [kind]: { uploading: true, progress: percent, error: '' }
          }));
        }
      );

      if (!isMountedRef.current) return;
      setStatusData((prev) => {
        if (!prev) return prev;
        const others = prev.documents.filter((d) => d.kind !== kind);
        return { ...prev, documents: [...others, res.document] };
      });
      setSlotStates((prev) => ({
        ...prev,
        [kind]: { uploading: false, progress: 100, error: '' }
      }));
      showToast(`${IDENTITY_DOCUMENT_KIND_META[kind].label} uploaded.`, 'success');
    } catch (err) {
      if (!isMountedRef.current) return;
      clearPreviewUrl(previewKey);
      setLocalPreviews((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      const msg = getFriendlyIdentityError(apiErr?.code, (err as Error)?.message);
      setSlotStates((prev) => ({
        ...prev,
        [kind]: { uploading: false, progress: 0, error: msg }
      }));
      showToast(msg, 'error');
    }
  };

  const handleDeleteDocument = async (doc: PublicIdentityDocumentSummary) => {
    setDeletingDocId(doc.id);
    setBanner(null);
    try {
      await deleteIdentityDocument(doc.id);
      if (!isMountedRef.current) return;
      clearPreviewUrl(`local:${doc.kind}`);
      setLocalPreviews((prev) => {
        const next = { ...prev };
        delete next[doc.kind];
        return next;
      });
      setStatusData((prev) =>
        prev
          ? { ...prev, documents: prev.documents.filter((d) => d.id !== doc.id) }
          : prev
      );
      setSlotStates((prev) => {
        const next = { ...prev };
        delete next[doc.kind];
        return next;
      });
      showToast(`${IDENTITY_DOCUMENT_KIND_META[doc.kind].label} removed.`, 'success');
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      const msg = getFriendlyIdentityError(apiErr?.code, (err as Error)?.message);
      setBanner({ tone: 'error', text: msg });
      showToast(msg, 'error');
    } finally {
      if (isMountedRef.current) {
        setDeletingDocId(null);
      }
    }
  };

  const handlePreviewServerDocument = async (doc: PublicIdentityDocumentSummary) => {
    setLoadingPreviewDocId(doc.id);
    try {
      const blob = await fetchIdentityDocumentBlob(doc.id);
      if (!isMountedRef.current) return;
      const modalKey = 'server:modal';
      clearPreviewUrl(modalKey);
      const url = URL.createObjectURL(blob);
      previewUrlCacheRef.current[modalKey] = url;
      setServerPreviewModal({
        title: IDENTITY_DOCUMENT_KIND_META[doc.kind].label,
        url
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      showToast(getFriendlyIdentityError(apiErr?.code, (err as Error)?.message), 'error');
    } finally {
      if (isMountedRef.current) {
        setLoadingPreviewDocId(null);
      }
    }
  };

  const closePreviewModal = () => {
    clearPreviewUrl('server:modal');
    setServerPreviewModal(null);
  };

  const handleRefreshHistory = async () => {
    setRefreshingHistory(true);
    try {
      const hist = await fetchIdentityHistory();
      if (!isMountedRef.current) return;
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              status: hist.status,
              history: hist.history,
              resubmission: hist.resubmission
            }
          : prev
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      showToast(getFriendlyIdentityError(apiErr?.code, (err as Error)?.message), 'error');
    } finally {
      if (isMountedRef.current) {
        setRefreshingHistory(false);
      }
    }
  };

  const handleSubmitVerification = async () => {
    setBanner(null);
    if (!consentAccepted) {
      setFormErrors((prev) => ({
        ...prev,
        consentAccepted: 'Confirm consent to securely store and review your verification documents.'
      }));
      setBanner({
        tone: 'error',
        text: 'Please accept the privacy and consent statement before submitting.'
      });
      return;
    }

    if (!statusData?.verification) {
      setBanner({
        tone: 'error',
        text: 'Save your identity details in Step 1 before submitting.'
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitIdentityVerification();
      if (!isMountedRef.current) return;
      setStatusData((prev) =>
        prev
          ? {
              ...prev,
              status: res.status,
              verification: res.verification,
              documents: res.documents,
              latestChecks: res.checks,
              resubmission: res.resubmission,
              paidProviders: res.paidProviders
            }
          : prev
      );
      setBanner({
        tone:
          res.status === 'APPROVED'
            ? 'success'
            : res.status === 'PENDING_REVIEW'
              ? 'info'
              : res.status === 'RESUBMISSION_REQUIRED'
                ? 'warning'
                : 'error',
        text: res.decisionReason
      });
      showToast(
        res.status === 'APPROVED'
          ? 'Identity passed automated local verification.'
          : res.status === 'RESUBMISSION_REQUIRED'
            ? 'Updates required before verification can pass.'
            : 'Identity verification updated.',
        res.status === 'APPROVED' ? 'success' : 'error'
      );
      await handleRefreshHistory();
      await refreshUser().catch(() => null);
    } catch (err) {
      if (!isMountedRef.current) return;
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 401) {
        handleUnauthorized();
        return;
      }
      const friendly = getFriendlyIdentityError(apiErr?.code, (err as Error)?.message);
      setBanner({ tone: 'error', text: friendly });
      showToast(friendly, 'error');
    } finally {
      if (isMountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/auth?mode=login', { replace: true });
  };

  if (redirectOverride) {
    return <Navigate to={redirectOverride} replace />;
  }

  if (authLoading || loading) {
    return (
      <main className="auth-page flex min-h-screen items-center justify-center px-4 py-10">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-600" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-teal-700" />
          <span>Loading identity verification...</span>
        </div>
      </main>
    );
  }

  const effectiveStatus: IdentityVerificationStatus = statusData?.status ?? 'NOT_STARTED';
  const resubmission = statusData?.resubmission ?? {
    canResubmit: false,
    resubmissionCount: 0,
    maxResubmissions: null,
    remainingAttempts: null
  };
  const statusMeta = getIdentityStatusMeta(effectiveStatus, resubmission.remainingAttempts);
  const deadline = statusData?.deadline;
  const deadlineExpired = Boolean(deadline?.isExpired);
  const editable = isIdentityEditable(effectiveStatus, resubmission) && !deadlineExpired;
  const activeRequirements = getDocumentRequirementForType(documentType, requirementsByType);
  const allVisibleKinds: IdentityDocumentKind[] = [
    ...activeRequirements.requiredKinds,
    ...activeRequirements.optionalKinds
  ];

  const uploadedByKind = new Map<IdentityDocumentKind, PublicIdentityDocumentSummary>(
    (statusData?.documents ?? []).map((doc) => [doc.kind, doc])
  );
  const missingRequiredKinds = activeRequirements.requiredKinds.filter(
    (kind) => !uploadedByKind.has(kind)
  );
  const hasSavedDraft = Boolean(
    statusData?.verification && statusData.verification.documentType === documentType
  );
  const canSubmitFinal =
    editable &&
    hasSavedDraft &&
    missingRequiredKinds.length === 0 &&
    consentAccepted &&
    !submitting &&
    !savingDraft;

  const progressStep =
    effectiveStatus === 'APPROVED' || effectiveStatus === 'PENDING_REVIEW'
      ? 3
      : hasSavedDraft
        ? 2
        : 1;

  const paidProviders = statusData?.paidProviders;

  return (
    <main className="auth-page min-h-screen px-4 py-6 sm:px-6 lg:py-10">
      <div className="auth-layout mx-auto grid w-full max-w-7xl overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-[0_36px_110px_-42px_rgba(15,35,60,.32)] lg:grid-cols-[.42fr_1fr]">
        {/* Side context panel */}
        <aside
          className="auth-story relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
          style={{ backgroundImage: `url(${authImage})` }}
        >
          <div className="auth-story-shade absolute inset-0" />
          <div className="auth-story-orbit auth-story-orbit-one" />
          <div className="relative z-10">
            <Link to="/" className="inline-flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-lg font-extrabold text-slate-950 shadow-lg">
                W
              </span>
              <span className="font-display text-xl font-extrabold tracking-tight">
                Worker <span className="text-teal-300">Vibes</span>
              </span>
            </Link>

            <div className="mt-16 max-w-sm">
              <p className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-teal-200">
                <ShieldCheck className="h-4 w-4" />
                <span>Worker Onboarding</span>
                <span aria-hidden="true">·</span>
                <span>Identity</span>
              </p>
              <h2 className="mt-4 font-display text-3xl font-extrabold leading-[1.12] tracking-tight text-balance">
                Encrypted verification for <span className="text-teal-300">trusted Worker accounts.</span>
              </h2>
              <p className="mt-4 text-sm leading-7 text-slate-200">
                Your documents are stored privately outside public directories with AES-256-GCM
                encryption. Plaintext document numbers are never stored.
              </p>
            </div>
          </div>

          <div className="relative z-10 mt-10 space-y-4 border-t border-white/15 pt-6 text-xs leading-5 text-slate-200">
            <div>
              <p className="font-semibold text-white">Accepted formats</p>
              <p className="mt-0.5 text-slate-300">JPEG, PNG, or WebP · Max 5 MB per image</p>
            </div>
            <div>
              <p className="font-semibold text-white">Verification process</p>
              <p className="mt-0.5 text-slate-300">
                Submissions are evaluated automatically using local document and OCR checks.
                Local approval does not prove government document authenticity, face matching, or
                liveness (external providers are not configured).
              </p>
            </div>
            <p className="pt-2 text-[11px] font-medium text-white/60">
              Worker Vibes Identity Verification
            </p>
          </div>
        </aside>

        {/* Main verification workspace */}
        <section className="min-w-0 p-5 sm:p-8 lg:p-10">
          {/* Mobile header */}
          <div className="mb-6 flex items-center justify-between lg:hidden">
            <Link to="/" className="inline-flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 font-extrabold text-white">
                W
              </span>
              <span className="font-display text-lg font-extrabold text-slate-950">
                Worker <span className="text-teal-700">Vibes</span>
              </span>
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>

          {/* Access denied (e.g., DEMO_COMPLETED, UNPAID, non-eligible) */}
          {accessDeniedMessage ? (
            <div className="mx-auto max-w-xl py-8" role="alert">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
                <LockKeyhole className="h-6 w-6" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-extrabold tracking-tight text-slate-950">
                Identity Verification Unavailable
              </h1>
              <p className="mt-3 text-sm leading-6 text-slate-600">{accessDeniedMessage}</p>
              {accessDeniedCode === 'IDENTITY_LEGACY_EXEMPT' ? (
                <p className="mt-3 text-xs leading-5 text-slate-500">
                  Your legacy Worker account is exempt from this new identity verification workflow
                  and can continue directly to your dashboard.
                </p>
              ) : accessDeniedCode === 'DEMO_FEE_NOT_PAID' ||
                accessDeniedCode === 'REGISTRATION_FEE_PAYMENT_REQUIRED' ||
                accessDeniedCode === 'FEE_UNPAID' ? (
                <p className="mt-3 text-xs leading-5 text-slate-500">
                  Demo registration fee confirmations are recorded strictly in demo mode and never
                  unlock Worker identity verification.
                </p>
              ) : null}
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                {(accessDeniedCode === 'DEMO_FEE_NOT_PAID' ||
                  accessDeniedCode === 'FEE_UNPAID' ||
                  accessDeniedCode === 'REGISTRATION_FEE_PAYMENT_REQUIRED') && (
                  <Link
                    to="/registration-fee"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 whitespace-nowrap"
                  >
                    View Registration Fee
                  </Link>
                )}
                <Link
                  to="/dashboard"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 whitespace-nowrap"
                >
                  Back to Dashboard
                </Link>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100"
                >
                  <LogOut className="h-4 w-4" />
                  Sign Out
                </button>
              </div>
            </div>
          ) : loadError ? (
            <div className="mx-auto max-w-xl py-8" role="alert">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-red-700">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <h1 className="mt-5 font-display text-2xl font-extrabold text-slate-950">
                Identity Verification
              </h1>
              <p className="mt-2 text-sm leading-6 text-slate-600">{loadError}</p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={loadStatus}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800"
                >
                  <RefreshCw className="h-4 w-4" />
                  Try Again
                </button>
                <Link
                  to="/dashboard"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Back to Dashboard
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-8">
              {/* Top Heading & Progress */}
              <header className="space-y-5 border-b border-slate-200/80 pb-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-teal-800">
                      {statusData?.devTestingAccess
                        ? 'Local development testing mode · Demo fee (not genuinely paid)'
                        : 'Worker onboarding · Real payment verified'}
                    </p>
                    <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-slate-950 sm:text-3xl text-balance">
                      Verify Your Identity
                    </h1>
                  </div>
                  <div className="hidden items-center gap-2 lg:flex">
                    <Link
                      to="/dashboard"
                      className="inline-flex min-h-[40px] items-center rounded-lg px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap"
                    >
                      Dashboard
                    </Link>
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 whitespace-nowrap"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>

                {/* Clean 3-step horizontal progress indicator */}
                <ol
                  aria-label="Identity verification progress"
                  className="grid gap-3 text-xs sm:grid-cols-3"
                >
                  {[
                    { num: 1, label: 'Identity details' },
                    { num: 2, label: 'Upload documents' },
                    { num: 3, label: 'Review status' }
                  ].map((step) => {
                    const done = progressStep > step.num || effectiveStatus === 'APPROVED';
                    const active = progressStep === step.num && effectiveStatus !== 'APPROVED';
                    return (
                      <li
                        key={step.num}
                        className={`flex items-center gap-2.5 border-b-2 pb-2 font-medium ${
                          done
                            ? 'border-emerald-600 text-emerald-900'
                            : active
                              ? 'border-teal-700 text-slate-950'
                              : 'border-slate-200 text-slate-500'
                        }`}
                      >
                        <span className="font-mono tabular-nums text-[11px] font-bold">
                          0{step.num}
                        </span>
                        <span>{step.label}</span>
                        {done && <span className="ml-auto text-[11px] text-emerald-700">Done</span>}
                      </li>
                    );
                  })}
                </ol>
              </header>

              {statusData?.devTestingAccess && (
                <div
                  role="note"
                  className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-950"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <p className="leading-5">
                    <span className="font-semibold">Development testing access active:</span> Your
                    registration fee remains <span className="font-mono font-semibold">DEMO_COMPLETED</span>{' '}
                    (not genuinely paid). This exception works strictly in local development for
                    testing identity verification and local OCR.
                  </p>
                </div>
              )}

              {/* Current Status Summary */}
              <div
                role="status"
                aria-live="polite"
                className={`rounded-2xl border p-5 ${STATUS_SURFACE_STYLES[statusMeta.tone]}`}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5">
                      <StatusIcon status={effectiveStatus} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold">
                        Status: {statusMeta.label}
                        <span className="mx-2 opacity-40" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {resubmission.maxResubmissions === null || resubmission.remainingAttempts === null
                            ? `${resubmission.resubmissionCount} ${resubmission.resubmissionCount === 1 ? 'resubmission' : 'resubmissions'} used`
                            : `${resubmission.remainingAttempts} of ${resubmission.maxResubmissions} resubmissions left`}
                        </span>
                      </p>
                      <h2 className="mt-1 font-display text-lg font-bold leading-snug">
                        {statusMeta.headline}
                      </h2>
                      <p className="mt-1.5 text-sm leading-6 opacity-90">
                        {statusMeta.description}
                      </p>
                      {statusData?.verification?.reviewReason &&
                        (effectiveStatus === 'RESUBMISSION_REQUIRED' ||
                          effectiveStatus === 'REJECTED') && (
                          <p className="mt-3 rounded-lg bg-white/75 px-3.5 py-2.5 text-xs font-medium leading-5">
                            Reason: {statusData.verification.reviewReason}
                          </p>
                        )}
                      <p className="mt-2 text-xs font-medium opacity-80">
                        Next step: {statusMeta.nextAction}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 30-day real-payment onboarding deadline */}
                {deadline?.onboardingDeadlineAt && (
                  <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-current/10 pt-3 text-xs tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <CalendarClock className="h-3.5 w-3.5" />
                      {deadline.onboardingCompletedAt
                        ? 'Onboarding completed'
                        : deadline.isExpired
                          ? '30-day onboarding window expired — re-payment required to resume'
                          : `${deadline.daysRemaining ?? 0} days remaining in 30-day onboarding window`}
                    </span>
                    <span className="opacity-75">
                      Deadline: {formatShortDate(deadline.onboardingDeadlineAt)}
                    </span>
                    {effectiveStatus === 'APPROVED' && deadline.isExpired && (
                      <span className="font-medium text-emerald-800">
                        Your approved identity status remains preserved.
                      </span>
                    )}
                  </div>
                )}

                {effectiveStatus === 'APPROVED' && (
                  <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-current/10 pt-3">
                    <Link
                      to={user?.onboardingCompletedAt ? '/dashboard' : '/onboarding'}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 whitespace-nowrap"
                    >
                      {user?.onboardingCompletedAt
                        ? 'Go to Dashboard'
                        : 'Continue to Professional Onboarding'}
                    </Link>
                  </div>
                )}
              </div>

              {banner && (
                <div
                  role={banner.tone === 'error' ? 'alert' : 'status'}
                  aria-live="polite"
                  className={`rounded-xl border px-4 py-3 text-sm leading-6 ${BANNER_STYLES[banner.tone]}`}
                >
                  {banner.text}
                </div>
              )}

              {/* Step 1: Identity Details Form */}
              <form onSubmit={handleSaveDraft} className="space-y-5" noValidate>
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-950">
                    01. Document Type & Legal Details
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Enter your details exactly as printed on your government-issued ID. Only a
                    keyed hash and the last 4 digits are stored.
                  </p>
                </div>

                {/* Document Type Selector */}
                <fieldset disabled={!editable || savingDraft}>
                  <legend className="mb-2 text-xs font-semibold text-slate-700">
                    Document type
                  </legend>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {IDENTITY_DOCUMENT_TYPE_OPTIONS.map((opt) => {
                      const active = documentType === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => handleDocumentTypeChange(opt.value)}
                          aria-pressed={active}
                          className={`min-h-[44px] rounded-xl border p-3.5 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-60 ${
                            active
                              ? 'border-teal-700 bg-teal-50/60 text-slate-950'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <p className="text-sm font-bold">{opt.label}</p>
                          <p className="mt-1 text-xs leading-5 text-slate-600">{opt.description}</p>
                        </button>
                      );
                    })}
                  </div>
                  {formErrors.documentType && (
                    <p className="mt-1.5 text-xs font-medium text-red-700">
                      {formErrors.documentType}
                    </p>
                  )}
                </fieldset>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="idv-legal-name"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Legal full name
                    </label>
                    <input
                      id="idv-legal-name"
                      type="text"
                      value={legalFullName}
                      onChange={(e) => {
                        setLegalFullName(e.target.value);
                        setFormErrors((p) => ({ ...p, legalFullName: undefined }));
                      }}
                      disabled={!editable || savingDraft}
                      placeholder="As printed on your document"
                      autoComplete="name"
                      className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-950 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    {formErrors.legalFullName && (
                      <p className="mt-1 text-xs font-medium text-red-700">
                        {formErrors.legalFullName}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="idv-dob"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Date of birth
                    </label>
                    <input
                      id="idv-dob"
                      type="date"
                      value={dateOfBirth}
                      onChange={(e) => {
                        setDateOfBirth(e.target.value);
                        setFormErrors((p) => ({ ...p, dateOfBirth: undefined }));
                      }}
                      disabled={!editable || savingDraft}
                      className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm tabular-nums text-slate-950 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    {formErrors.dateOfBirth && (
                      <p className="mt-1 text-xs font-medium text-red-700">
                        {formErrors.dateOfBirth}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="idv-country"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Document issuing country
                    </label>
                    <input
                      id="idv-country"
                      type="text"
                      value={documentCountry}
                      onChange={(e) => {
                        setDocumentCountry(e.target.value);
                        setFormErrors((p) => ({ ...p, documentCountry: undefined }));
                      }}
                      disabled={!editable || savingDraft}
                      placeholder="e.g., Pakistan or PK"
                      autoComplete="country-name"
                      className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-950 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    {formErrors.documentCountry && (
                      <p className="mt-1 text-xs font-medium text-red-700">
                        {formErrors.documentCountry}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="idv-number"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Document number
                    </label>
                    <input
                      id="idv-number"
                      type="text"
                      value={documentNumber}
                      onChange={(e) => {
                        setDocumentNumber(e.target.value);
                        setFormErrors((p) => ({ ...p, documentNumber: undefined }));
                      }}
                      disabled={!editable || savingDraft}
                      placeholder={
                        statusData?.verification?.documentNumberLast4
                          ? `Saved (ending in ${statusData.verification.documentNumberLast4}) — re-enter to update`
                          : 'Enter CNIC, Passport, or License number'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm tabular-nums text-slate-950 placeholder:font-sans placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500"
                    />
                    {formErrors.documentNumber && (
                      <p className="mt-1 text-xs font-medium text-red-700">
                        {formErrors.documentNumber}
                      </p>
                    )}
                  </div>
                </div>

                {editable && (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={savingDraft}
                      className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
                    >
                      {savingDraft && <Loader2 className="h-4 w-4 animate-spin" />}
                      {hasSavedDraft ? 'Update Details' : 'Save Details'}
                    </button>
                    {hasSavedDraft && (
                      <span className="text-xs text-slate-500">
                        Saved ending in{' '}
                        <span className="font-mono font-semibold tabular-nums text-slate-800">
                          ••••{statusData?.verification?.documentNumberLast4}
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </form>

              {/* Step 2: Dynamic Document Upload Sections */}
              <section className="space-y-5 border-t border-slate-200/80 pt-7">
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-950">
                    02. Upload Document Images
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Upload clear JPEG, PNG, or WebP images (maximum 5 MB each). SVG, PDF, and GIF
                    files are rejected.
                  </p>
                </div>

                <div className="divide-y divide-slate-200/80 border-y border-slate-200/80">
                  {allVisibleKinds.map((kind) => {
                    const isRequired = activeRequirements.requiredKinds.includes(kind);
                    const meta = IDENTITY_DOCUMENT_KIND_META[kind];
                    const uploaded = uploadedByKind.get(kind);
                    const slot = slotStates[kind];
                    const localPreviewUrl = localPreviews[kind];

                    return (
                      <div key={kind} className="py-5">
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                          <div className="flex min-w-0 items-start gap-4">
                            {localPreviewUrl ? (
                              <img
                                src={localPreviewUrl}
                                alt={`${meta.label} preview`}
                                className="h-16 w-24 shrink-0 rounded-lg border border-slate-200 object-cover"
                              />
                            ) : (
                              <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-400">
                                <FileImage className="h-6 w-6" />
                              </div>
                            )}

                            <div className="min-w-0">
                              <p className="text-sm font-bold text-slate-950">
                                {meta.label}{' '}
                                <span className="ml-1 text-xs font-medium text-slate-500">
                                  · {isRequired ? 'Required' : 'Optional'}
                                </span>
                              </p>
                              <p className="mt-1 text-xs leading-5 text-slate-600">{meta.hint}</p>

                              {uploaded && (
                                <p className="mt-1.5 text-xs font-medium text-emerald-800 tabular-nums">
                                  Uploaded · {uploaded.mimeType.replace('image/', '').toUpperCase()} ·{' '}
                                  {formatFileSize(uploaded.byteSize)} · Encrypted at rest
                                </p>
                              )}

                              {slot?.uploading && (
                                <div className="mt-2.5 max-w-xs" aria-live="polite">
                                  <div className="flex justify-between text-[11px] font-medium text-teal-800 tabular-nums">
                                    <span>Uploading securely...</span>
                                    <span>{slot.progress}%</span>
                                  </div>
                                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                    <div
                                      className="h-full rounded-full bg-teal-700 transition-[width] duration-150"
                                      style={{ width: `${slot.progress}%` }}
                                    />
                                  </div>
                                </div>
                              )}

                              {slot?.error && (
                                <p role="alert" className="mt-2 text-xs font-medium text-red-700">
                                  {slot.error}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                            <input
                              ref={(el) => {
                                fileInputRefs.current[kind] = el;
                              }}
                              type="file"
                              accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                              className="sr-only"
                              aria-label={`Upload ${meta.label}`}
                              onChange={(e) =>
                                handleFileSelected(kind, e.target.files?.[0], Boolean(uploaded))
                              }
                            />

                            {uploaded && (
                              <button
                                type="button"
                                onClick={() => handlePreviewServerDocument(uploaded)}
                                disabled={loadingPreviewDocId === uploaded.id}
                                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                              >
                                {loadingPreviewDocId === uploaded.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5" />
                                )}
                                Preview
                              </button>
                            )}

                            {editable && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => fileInputRefs.current[kind]?.click()}
                                  disabled={Boolean(slot?.uploading) || !hasSavedDraft}
                                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-teal-700/30 bg-teal-50/70 px-4 text-xs font-semibold text-teal-900 transition hover:bg-teal-100/70 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 whitespace-nowrap"
                                >
                                  <Upload className="h-3.5 w-3.5" />
                                  {uploaded
                                    ? 'Replace'
                                    : kind === 'SELFIE'
                                      ? 'Upload Existing'
                                      : 'Upload'}
                                </button>
                                {kind === 'SELFIE' && (
                                  <button
                                    type="button"
                                    onClick={() => setSelfieCameraOpen((prev) => !prev)}
                                    disabled={Boolean(slot?.uploading) || !hasSavedDraft}
                                    className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-900 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 whitespace-nowrap"
                                  >
                                    <Camera className="h-3.5 w-3.5" />
                                    {selfieCameraOpen ? 'Close Camera' : 'Take Live Selfie'}
                                  </button>
                                )}
                              </>
                            )}

                            {editable && uploaded && (
                              <button
                                type="button"
                                onClick={() => handleDeleteDocument(uploaded)}
                                disabled={deletingDocId === uploaded.id}
                                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-60 whitespace-nowrap"
                              >
                                {deletingDocId === uploaded.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                                Remove
                              </button>
                            )}
                          </div>
                        </div>

                        {kind === 'SELFIE' && selfieCameraOpen && editable && hasSavedDraft && (
                          <SelfieCameraCapture
                            onCapture={(file) => {
                              setSelfieCameraOpen(false);
                              void handleFileSelected('SELFIE', file, Boolean(uploaded));
                            }}
                            onCancel={() => setSelfieCameraOpen(false)}
                            onFallbackToUpload={() => fileInputRefs.current.SELFIE?.click()}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Privacy, Consent & Submit */}
                {editable && (
                  <div className="space-y-4 pt-2">
                    <label className="flex cursor-pointer items-start gap-3 text-xs leading-5 text-slate-600">
                      <input
                        type="checkbox"
                        checked={consentAccepted}
                        onChange={(e) => {
                          setConsentAccepted(e.target.checked);
                          setFormErrors((p) => ({ ...p, consentAccepted: undefined }));
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                      />
                      <span>
                        I consent to WorkerVibes encrypting and privately storing these identity
                        documents solely for account verification and duplicate-account prevention.
                        I understand plaintext document numbers are never stored and that a keyed
                        duplicate-prevention hash is retained even if my account is deleted.
                      </span>
                    </label>
                    {formErrors.consentAccepted && (
                      <p className="text-xs font-medium text-red-700">
                        {formErrors.consentAccepted}
                      </p>
                    )}

                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <button
                        type="button"
                        onClick={handleSubmitVerification}
                        disabled={!canSubmitFinal}
                        className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-teal-700 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                      >
                        {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                        {submitting ? 'Submitting...' : 'Submit for Verification'}
                      </button>

                      {missingRequiredKinds.length > 0 && hasSavedDraft && (
                        <p className="text-xs text-slate-500">
                          Still required:{' '}
                          {missingRequiredKinds
                            .map((k) => IDENTITY_DOCUMENT_KIND_META[k].label)
                            .join(', ')}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </section>

              {/* Automated Check Summary (when available) */}
              {statusData?.latestChecks && statusData.latestChecks.length > 0 && (
                <section className="space-y-3 border-t border-slate-200/80 pt-7">
                  <h2 className="font-display text-lg font-bold text-slate-950">
                    Latest Verification Checks
                  </h2>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2 pr-4 font-semibold">Check</th>
                          <th className="py-2 pr-4 font-semibold">Outcome</th>
                          <th className="py-2 font-semibold">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-slate-700">
                        {statusData.latestChecks.map((chk) => (
                          <tr key={chk.check}>
                            <td className="py-2.5 pr-4 font-medium text-slate-900">
                              {chk.check.replace(/_/g, ' ')}
                            </td>
                            <td className="py-2.5 pr-4 font-semibold whitespace-nowrap">
                              {chk.outcome.replace(/_/g, ' ')}
                            </td>
                            <td className="py-2.5 text-slate-600">{chk.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* Future Paid Verification Capabilities (honest status) */}
              <section className="space-y-3 border-t border-slate-200/80 pt-7">
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-950">
                    Planned Verification Capabilities
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    These checks are planned for a later integration phase and have not run on your
                    submission.
                  </p>
                </div>
                <ul className="divide-y divide-slate-200/80 border-y border-slate-200/80">
                  {FUTURE_PAID_VERIFICATION_CAPABILITIES.map((cap) => {
                    const liveStatus = paidProviders?.[cap.key];
                    return (
                      <li
                        key={cap.key}
                        className="flex flex-col gap-1 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                      >
                        <div>
                          <p className="text-sm font-semibold text-slate-900">{cap.title}</p>
                          <p className="text-xs text-slate-600">{cap.description}</p>
                        </div>
                        <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
                          {formatProviderStatusLabel(liveStatus)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>

              {/* Submission History */}
              <section className="space-y-3 border-t border-slate-200/80 pt-7">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="inline-flex items-center gap-2 font-display text-lg font-bold text-slate-950">
                      <History className="h-4 w-4 text-slate-500" />
                      <span>Submission History</span>
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      {resubmission.maxResubmissions === null || resubmission.remainingAttempts === null
                        ? `Resubmissions used: ${resubmission.resubmissionCount}`
                        : `Resubmissions used: ${resubmission.resubmissionCount} of ${resubmission.maxResubmissions} · Remaining: ${resubmission.remainingAttempts}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRefreshHistory}
                    disabled={refreshingHistory}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${refreshingHistory ? 'animate-spin' : ''}`}
                    />
                    Refresh
                  </button>
                </div>

                {!statusData?.history || statusData.history.length === 0 ? (
                  <p className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-4 text-sm text-slate-600">
                    No submissions yet. Complete your details, upload the required images, and
                    submit for review to see your history here.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-200/80 border-y border-slate-200/80">
                    {statusData.history.map((entry) => {
                      const entryMeta = getIdentityStatusMeta(entry.status);
                      const isLegacyPending = entry.status === 'PENDING_REVIEW';
                      return (
                        <li key={entry.id} className="space-y-1 py-3.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-semibold text-slate-950">
                              {entry.submissionNumber === 0
                                ? 'Initial submission'
                                : `Resubmission #${entry.submissionNumber}`}
                              <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
                              <span className="font-normal text-slate-600">
                                {entry.documentType.replace(/_/g, ' ')}
                              </span>
                              <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums text-slate-600">
                                ••••{entry.documentNumberLast4}
                              </span>
                            </p>
                            <span className="text-slate-500 tabular-nums">
                              {isLegacyPending ? 'Legacy status (historical)' : entryMeta.label} ·{' '}
                              {formatShortDate(entry.submittedAt)}
                            </span>
                          </div>
                          {entry.reviewReason && (
                            <p className="leading-5 text-slate-600">
                              {isLegacyPending
                                ? 'Historical submission recorded before automated local verification was enabled. Superseded — please use the latest status above.'
                                : entry.reviewReason}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          )}
        </section>
      </div>

      {/* Authorized Preview Modal */}
      {serverPreviewModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={serverPreviewModal.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
          onClick={closePreviewModal}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <p className="text-sm font-bold text-slate-950">{serverPreviewModal.title}</p>
              <button
                type="button"
                onClick={closePreviewModal}
                aria-label="Close preview"
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex items-center justify-center bg-slate-100 p-4">
              <img
                src={serverPreviewModal.url}
                alt={serverPreviewModal.title}
                className="max-h-[70vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
