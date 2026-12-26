import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, RefreshCw, Upload, X, Check } from 'lucide-react';
import {
  captureVideoFrameToFile,
  isSelfieCameraSupported,
  requestFrontCameraStream,
  stopMediaStreamTracks,
  type MediaStreamLike,
  type SelfieCameraError
} from './selfieCameraUtils.ts';
import { formatFileSize } from './identityVerificationUtils.ts';

interface SelfieCameraCaptureProps {
  onCapture: (file: File) => void;
  onCancel: () => void;
  onFallbackToUpload: () => void;
}

type CameraViewState = 'requesting' | 'live' | 'captured' | 'error';

export function SelfieCameraCapture({
  onCapture,
  onCancel,
  onFallbackToUpload
}: SelfieCameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStreamLike | null>(null);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const previewUrlRef = useRef<string | null>(null);

  const [viewState, setViewState] = useState<CameraViewState>('requesting');
  const [error, setError] = useState<SelfieCameraError | null>(null);
  const [capturedFile, setCapturedFile] = useState<File | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      stopMediaStreamTracks(streamRef.current);
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // Ignore browser teardown quirks
      }
    }
  }, []);

  const clearCapturedPreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setCapturedPreviewUrl(null);
    setCapturedFile(null);
  }, []);

  const startCamera = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    releaseStream();
    clearCapturedPreview();

    if (!isSelfieCameraSupported()) {
      setError({
        code: 'UNSUPPORTED_BROWSER',
        message:
          'Live camera capture is not supported in this browser or context. Use HTTPS / localhost in a modern browser, or upload an existing selfie photo.'
      });
      setViewState('error');
      return;
    }

    setError(null);
    setViewState('requesting');

    const result = await requestFrontCameraStream();

    // Stop late-arriving stream immediately if unmounted, cancelled, or superseded
    if (!mountedRef.current || reqId !== requestIdRef.current) {
      if (result.ok) {
        stopMediaStreamTracks(result.stream);
      }
      return;
    }

    if (!result.ok) {
      setError(result.error);
      setViewState('error');
      return;
    }

    streamRef.current = result.stream;
    setViewState('live');
  }, [clearCapturedPreview, releaseStream]);

  // Attach active MediaStream whenever the live video element mounts
  useEffect(() => {
    if (viewState !== 'live' || !videoRef.current || !streamRef.current) return;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current as unknown as MediaStream;
    void videoEl.play().catch(() => {
      // Autoplay policies on muted inline video normally allow playback; ignore transient aborts
    });
  }, [viewState]);

  // Request camera on mount and guarantee cleanup on unmount, tab hide, or navigation away
  useEffect(() => {
    mountedRef.current = true;
    void startCamera();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        requestIdRef.current += 1;
        releaseStream();
      }
    };
    const handlePageHide = () => {
      requestIdRef.current += 1;
      releaseStream();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        requestIdRef.current += 1;
        releaseStream();
        clearCapturedPreview();
        onCancel();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('keydown', handleKeyDown);
      releaseStream();
      clearCapturedPreview();
    };
  }, [clearCapturedPreview, onCancel, releaseStream, startCamera]);

  const handleCancel = () => {
    requestIdRef.current += 1;
    releaseStream();
    clearCapturedPreview();
    onCancel();
  };

  const handleCapture = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || capturing) return;
    setCapturing(true);
    setError(null);

    try {
      const result = await captureVideoFrameToFile({ video: videoEl });
      if (!mountedRef.current) return;

      if (!result.ok) {
        setError(result.error);
        return;
      }

      // Stop all camera tracks immediately once a still image is captured
      requestIdRef.current += 1;
      releaseStream();

      clearCapturedPreview();
      const previewUrl = URL.createObjectURL(result.file);
      previewUrlRef.current = previewUrl;
      setCapturedFile(result.file);
      setCapturedPreviewUrl(previewUrl);
      setViewState('captured');
    } finally {
      if (mountedRef.current) {
        setCapturing(false);
      }
    }
  };

  const handleRetake = () => {
    void startCamera();
  };

  const handleUseCapture = () => {
    if (!capturedFile) return;
    const fileToUpload = capturedFile;
    requestIdRef.current += 1;
    releaseStream();
    clearCapturedPreview();
    onCapture(fileToUpload);
  };

  return (
    <div
      role="region"
      aria-label="Live selfie camera"
      className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/80 p-4 sm:p-5"
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-sm font-bold text-slate-950">
            <Camera className="h-4 w-4 text-teal-700" />
            Live Selfie Camera
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            Captures a fresh selfie photo only. It does not prove liveness or prevent spoofing —
            automated liveness detection is not configured yet.
          </p>
        </div>
        <button
          type="button"
          onClick={handleCancel}
          aria-label="Close camera"
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {viewState === 'requesting' && (
        <div
          role="status"
          className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-slate-900 text-slate-200"
        >
          <Loader2 className="h-6 w-6 animate-spin text-teal-300" />
          <p className="text-xs font-medium">Requesting front-facing camera permission...</p>
        </div>
      )}

      {viewState === 'live' && (
        <div className="space-y-3">
          <div className="relative overflow-hidden rounded-xl border border-slate-300 bg-slate-950">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="aspect-[4/3] w-full max-h-[380px] object-cover -scale-x-100"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="h-[68%] w-[48%] max-w-[240px] rounded-[50%] border-2 border-dashed border-white/75" />
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {error.message}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleCapture}
              disabled={capturing}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              {capturing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              Capture
            </button>
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {viewState === 'captured' && capturedPreviewUrl && capturedFile && (
        <div className="space-y-3">
          <div className="overflow-hidden rounded-xl border border-slate-300 bg-slate-950">
            <img
              src={capturedPreviewUrl}
              alt="Captured selfie preview"
              className="aspect-[4/3] w-full max-h-[380px] object-contain"
            />
          </div>
          <p className="text-xs text-slate-600 tabular-nums">
            Ready to upload · {capturedFile.type.replace('image/', '').toUpperCase()} ·{' '}
            {formatFileSize(capturedFile.size)}
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleUseCapture}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 whitespace-nowrap"
            >
              <Check className="h-4 w-4" />
              Use This Selfie
            </button>
            <button
              type="button"
              onClick={handleRetake}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 whitespace-nowrap"
            >
              <RefreshCw className="h-4 w-4" />
              Retake
            </button>
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {viewState === 'error' && error && (
        <div role="alert" className="space-y-3 rounded-xl border border-red-200 bg-red-50/80 p-4">
          <p className="text-xs font-medium leading-5 text-red-900">{error.message}</p>
          <div className="flex flex-wrap items-center gap-2.5">
            {error.code !== 'UNSUPPORTED_BROWSER' && (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Try Again
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                handleCancel();
                onFallbackToUpload();
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-teal-700/30 bg-white px-4 py-2 text-xs font-semibold text-teal-900 transition hover:bg-teal-50 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Existing Selfie
            </button>
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
