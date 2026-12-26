import { validateIdentityImageFile } from './identityVerificationUtils.ts';

export const SELFIE_CAMERA_MAX_EDGE_PX = 1280;
export const SELFIE_CAMERA_JPEG_QUALITY = 0.92;

export const SELFIE_CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  video: {
    facingMode: { ideal: 'user' },
    width: { ideal: 1280 },
    height: { ideal: 720 }
  },
  audio: false
};

export type SelfieCameraErrorCode =
  | 'UNSUPPORTED_BROWSER'
  | 'PERMISSION_DENIED'
  | 'CAMERA_UNAVAILABLE'
  | 'CAMERA_BUSY'
  | 'CAPTURE_FAILED'
  | 'CAMERA_ERROR';

export interface SelfieCameraError {
  code: SelfieCameraErrorCode;
  message: string;
}

export interface MediaStreamTrackLike {
  stop: () => void;
  readyState?: string;
}

export interface MediaStreamLike {
  getTracks: () => MediaStreamTrackLike[];
}

export interface MediaDevicesLike {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
}

/**
 * Checks whether the current browser exposes MediaDevices.getUserMedia.
 */
export function isSelfieCameraSupported(
  nav: { mediaDevices?: MediaDevicesLike } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined
): boolean {
  return Boolean(nav?.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function');
}

/**
 * Stops every track on a MediaStream safely so the camera hardware turns off immediately.
 */
export function stopMediaStreamTracks(stream: MediaStreamLike | null | undefined): number {
  if (!stream || typeof stream.getTracks !== 'function') {
    return 0;
  }
  let stopped = 0;
  for (const track of stream.getTracks()) {
    try {
      if (track && typeof track.stop === 'function') {
        track.stop();
        stopped += 1;
      }
    } catch {
      // Best-effort cleanup across all remaining tracks
    }
  }
  return stopped;
}

/**
 * Converts browser camera errors into clear, actionable messages for Workers.
 */
export function mapSelfieCameraError(err: unknown): SelfieCameraError {
  const name =
    err && typeof err === 'object' && 'name' in err && typeof err.name === 'string'
      ? err.name
      : '';

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError'
  ) {
    return {
      code: 'PERMISSION_DENIED',
      message:
        'Camera permission was denied. Allow camera access in your browser settings to take a live selfie, or upload an existing photo instead.'
    };
  }

  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return {
      code: 'CAMERA_UNAVAILABLE',
      message:
        'No compatible camera was found on this device. Connect a camera or upload an existing selfie photo instead.'
    };
  }

  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    name === 'AbortError'
  ) {
    return {
      code: 'CAMERA_BUSY',
      message:
        'Your camera is currently busy or unavailable. Close other apps using the camera and try again, or upload an existing photo.'
    };
  }

  return {
    code: 'CAMERA_ERROR',
    message:
      'Unable to start the camera right now. You can try again or upload an existing selfie photo.'
  };
}

/**
 * Requests a front-facing camera stream via MediaDevices API.
 * Never requests audio. Falls back to generic video only if front-facing constraints
 * cannot be satisfied on a device with a different camera configuration.
 */
export async function requestFrontCameraStream(
  mediaDevices: MediaDevicesLike | undefined = typeof navigator !== 'undefined'
    ? navigator.mediaDevices
    : undefined
): Promise<{ ok: true; stream: MediaStreamLike } | { ok: false; error: SelfieCameraError }> {
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_BROWSER',
        message:
          'Live camera capture is not supported in this browser or context. Use HTTPS / localhost in a modern browser, or upload an existing selfie photo.'
      }
    };
  }

  try {
    const stream = await mediaDevices.getUserMedia(SELFIE_CAMERA_CONSTRAINTS);
    return { ok: true, stream };
  } catch (err) {
    const errName =
      err && typeof err === 'object' && 'name' in err && typeof err.name === 'string'
        ? err.name
        : '';
    if (errName === 'OverconstrainedError') {
      try {
        const fallbackStream = await mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
        return { ok: true, stream: fallbackStream };
      } catch (fallbackErr) {
        return { ok: false, error: mapSelfieCameraError(fallbackErr) };
      }
    }
    return { ok: false, error: mapSelfieCameraError(err) };
  }
}

/**
 * Computes aspect-preserving capture dimensions capped at SELFIE_CAMERA_MAX_EDGE_PX.
 */
export function computeCaptureDimensions(
  videoWidth: number,
  videoHeight: number,
  maxEdge: number = SELFIE_CAMERA_MAX_EDGE_PX
): { width: number; height: number } | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }
  const largest = Math.max(videoWidth, videoHeight);
  const scale = largest > maxEdge ? maxEdge / largest : 1;
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale))
  };
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext: (type: '2d') => {
    drawImage: (
      source: CanvasImageSource,
      dx: number,
      dy: number,
      dw: number,
      dh: number
    ) => void;
  } | null;
  toBlob: (
    callback: (blob: Blob | null) => void,
    type?: string,
    quality?: number
  ) => void;
}

export interface VideoFrameSourceLike {
  videoWidth: number;
  videoHeight: number;
}

function canvasToBlob(
  canvas: CanvasLike,
  mimeType: 'image/jpeg' | 'image/png',
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Captures the current video frame onto a canvas, encodes it as JPEG (with PNG fallback),
 * wraps it in a File, and validates it with the existing validateIdentityImageFile helper.
 */
export async function captureVideoFrameToFile(params: {
  video: VideoFrameSourceLike;
  canvas?: CanvasLike;
  timestamp?: number;
}): Promise<{ ok: true; file: File } | { ok: false; error: SelfieCameraError }> {
  const dims = computeCaptureDimensions(params.video.videoWidth, params.video.videoHeight);
  if (!dims) {
    return {
      ok: false,
      error: {
        code: 'CAPTURE_FAILED',
        message: 'Camera preview is not ready yet. Wait a moment and try capturing again.'
      }
    };
  }

  const canvas: CanvasLike | null =
    params.canvas ??
    (typeof document !== 'undefined'
      ? (document.createElement('canvas') as unknown as CanvasLike)
      : null);
  if (!canvas) {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_BROWSER',
        message: 'Canvas capture is not available in this browser.'
      }
    };
  }

  canvas.width = dims.width;
  canvas.height = dims.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      ok: false,
      error: {
        code: 'CAPTURE_FAILED',
        message: 'Unable to capture an image from the camera preview. Try again or upload a photo.'
      }
    };
  }

  ctx.drawImage(params.video as CanvasImageSource, 0, 0, dims.width, dims.height);

  let blob = await canvasToBlob(canvas, 'image/jpeg', SELFIE_CAMERA_JPEG_QUALITY);
  let mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg';
  let ext: 'jpg' | 'png' = 'jpg';

  if (!blob) {
    blob = await canvasToBlob(canvas, 'image/png');
    mimeType = 'image/png';
    ext = 'png';
  }

  if (!blob || blob.size === 0) {
    return {
      ok: false,
      error: {
        code: 'CAPTURE_FAILED',
        message: 'Failed to create an image from the camera preview. Please retake or upload a photo.'
      }
    };
  }

  const file = new File([blob], `live-selfie-${params.timestamp ?? Date.now()}.${ext}`, {
    type: mimeType
  });

  const validation = validateIdentityImageFile(file);
  if (!validation.ok) {
    return {
      ok: false,
      error: {
        code: 'CAPTURE_FAILED',
        message: validation.error
      }
    };
  }

  return { ok: true, file };
}
