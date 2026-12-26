import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_IDENTITY_IMAGE_BYTES,
  uploadIdentityDocument,
  validateIdentityImageFile
} from '../src/auth/identityVerificationUtils.ts';
import {
  SELFIE_CAMERA_CONSTRAINTS,
  captureVideoFrameToFile,
  computeCaptureDimensions,
  isSelfieCameraSupported,
  mapSelfieCameraError,
  requestFrontCameraStream,
  stopMediaStreamTracks,
  type CanvasLike,
  type MediaStreamLike
} from '../src/auth/selfieCameraUtils.ts';

function makeMockStream(trackCount = 2): { stream: MediaStreamLike; stoppedFlags: boolean[] } {
  const stoppedFlags = Array.from({ length: trackCount }, () => false);
  const stream: MediaStreamLike = {
    getTracks: () =>
      stoppedFlags.map((_, i) => ({
        stop: () => {
          stoppedFlags[i] = true;
        }
      }))
  };
  return { stream, stoppedFlags };
}

function makeMockCanvas(opts: {
  blobByMime?: Record<string, Blob | null>;
  nullCtx?: boolean;
  onDraw?: (dx: number, dy: number, dw: number, dh: number) => void;
}): CanvasLike {
  return {
    width: 0,
    height: 0,
    getContext: () =>
      opts.nullCtx
        ? null
        : {
            drawImage: (_src, dx, dy, dw, dh) => {
              opts.onDraw?.(dx, dy, dw, dh);
            }
          },
    toBlob: (cb, type = 'image/png') => {
      if (opts.blobByMime && type in opts.blobByMime) {
        cb(opts.blobByMime[type]);
        return;
      }
      cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])], { type }));
    }
  };
}

async function runTests() {
  // 1. Browser support detection
  assert.equal(isSelfieCameraSupported({}), false);
  assert.equal(isSelfieCameraSupported({ mediaDevices: {} }), false);
  assert.equal(
    isSelfieCameraSupported({
      mediaDevices: { getUserMedia: async () => makeMockStream(1).stream }
    }),
    true
  );

  // 2. Camera permission granted — prefers front-facing camera (facingMode: "user"), no audio
  let capturedConstraints: MediaStreamConstraints | undefined;
  const grantedStream = makeMockStream(1);
  const grantedRes = await requestFrontCameraStream({
    getUserMedia: async (constraints) => {
      capturedConstraints = constraints;
      return grantedStream.stream;
    }
  });
  assert.equal(grantedRes.ok, true);
  assert.ok(capturedConstraints !== undefined);
  const usedConstraints = capturedConstraints as MediaStreamConstraints;
  assert.deepEqual(usedConstraints, SELFIE_CAMERA_CONSTRAINTS);
  assert.equal(usedConstraints.audio, false);
  assert.deepEqual(
    (usedConstraints.video as MediaTrackConstraints | undefined)?.facingMode,
    { ideal: 'user' }
  );

  // 3. Camera permission denied
  for (const name of ['NotAllowedError', 'PermissionDeniedError', 'SecurityError']) {
    const res = await requestFrontCameraStream({
      getUserMedia: async () => {
        const err = new Error('denied');
        err.name = name;
        throw err;
      }
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.error.code, 'PERMISSION_DENIED');
      assert.match(res.error.message, /permission/i);
    }
  }

  // 4. Camera unavailable & busy & unsupported browser
  for (const name of ['NotFoundError', 'DevicesNotFoundError']) {
    const res = await requestFrontCameraStream({
      getUserMedia: async () => {
        const err = new Error('missing');
        err.name = name;
        throw err;
      }
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.error.code, 'CAMERA_UNAVAILABLE');
      assert.match(res.error.message, /no compatible camera/i);
    }
  }

  // OverconstrainedError retries once with generic { video: true, audio: false }
  const calls: MediaStreamConstraints[] = [];
  const fallbackMock = makeMockStream(1);
  const fallbackRes = await requestFrontCameraStream({
    getUserMedia: async (c) => {
      calls.push(c);
      if (calls.length === 1) {
        const err = new Error('overconstrained');
        err.name = 'OverconstrainedError';
        throw err;
      }
      return fallbackMock.stream;
    }
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { video: true, audio: false });

  // Busy camera
  const busyErr = mapSelfieCameraError(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
  assert.equal(busyErr.code, 'CAMERA_BUSY');
  assert.match(busyErr.message, /busy/i);

  // Unsupported browser
  const unsupportedRes = await requestFrontCameraStream(undefined);
  assert.equal(unsupportedRes.ok, false);
  if (!unsupportedRes.ok) {
    assert.equal(unsupportedRes.error.code, 'UNSUPPORTED_BROWSER');
  }

  // 5. Track cleanup helper stops every track safely
  const multiTrack = makeMockStream(3);
  assert.equal(stopMediaStreamTracks(multiTrack.stream), 3);
  assert.deepEqual(multiTrack.stoppedFlags, [true, true, true]);
  assert.equal(stopMediaStreamTracks(null), 0);
  assert.equal(stopMediaStreamTracks(undefined), 0);
  assert.equal(
    stopMediaStreamTracks({
      getTracks: () => [
        {
          stop: () => {
            throw new Error('already stopped');
          }
        },
        { stop: () => {} }
      ]
    }),
    1
  );

  // 6. Capture dimensions scaling & successful capture passing existing validateIdentityImageFile
  assert.equal(computeCaptureDimensions(0, 0), null);
  assert.deepEqual(computeCaptureDimensions(640, 480), { width: 640, height: 480 });
  assert.deepEqual(computeCaptureDimensions(2560, 1440), { width: 1280, height: 720 });
  assert.deepEqual(computeCaptureDimensions(1080, 1920), { width: 720, height: 1280 });

  let drawnSize: [number, number] | null = null;
  const captureRes = await captureVideoFrameToFile({
    video: { videoWidth: 1920, videoHeight: 1080 },
    canvas: makeMockCanvas({
      onDraw: (_dx, _dy, dw, dh) => {
        drawnSize = [dw, dh];
      }
    }),
    timestamp: 1700000000000
  });
  assert.equal(captureRes.ok, true);
  assert.deepEqual(drawnSize, [1280, 720]);
  if (captureRes.ok) {
    assert.equal(captureRes.file.name, 'live-selfie-1700000000000.jpg');
    assert.equal(captureRes.file.type, 'image/jpeg');
    assert.deepEqual(validateIdentityImageFile(captureRes.file), {
      ok: true,
      mimeType: 'image/jpeg'
    });
  }

  // PNG fallback when JPEG blob encoding returns null
  const pngFallbackRes = await captureVideoFrameToFile({
    video: { videoWidth: 640, videoHeight: 480 },
    canvas: makeMockCanvas({
      blobByMime: {
        'image/jpeg': null,
        'image/png': new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])], {
          type: 'image/png'
        })
      }
    }),
    timestamp: 1700000000001
  });
  assert.equal(pngFallbackRes.ok, true);
  if (pngFallbackRes.ok) {
    assert.equal(pngFallbackRes.file.name, 'live-selfie-1700000000001.png');
    assert.equal(pngFallbackRes.file.type, 'image/png');
    assert.deepEqual(validateIdentityImageFile(pngFallbackRes.file), {
      ok: true,
      mimeType: 'image/png'
    });
  }

  // Oversized captured image (>5 MB) is rejected by existing validation
  const oversizedRes = await captureVideoFrameToFile({
    video: { videoWidth: 640, videoHeight: 480 },
    canvas: makeMockCanvas({
      blobByMime: {
        'image/jpeg': new Blob([new Uint8Array(MAX_IDENTITY_IMAGE_BYTES + 10)], {
          type: 'image/jpeg'
        })
      }
    })
  });
  assert.equal(oversizedRes.ok, false);
  if (!oversizedRes.ok) {
    assert.match(oversizedRes.error.message, /5\.00 MB/);
  }

  // Unready video & null canvas context handled cleanly
  assert.equal(
    (await captureVideoFrameToFile({ video: { videoWidth: 0, videoHeight: 0 }, canvas: makeMockCanvas({}) })).ok,
    false
  );
  assert.equal(
    (await captureVideoFrameToFile({ video: { videoWidth: 640, videoHeight: 480 }, canvas: makeMockCanvas({ nullCtx: true }) })).ok,
    false
  );

  // 7. Captured selfie uploads through the EXACT same existing backend upload endpoint
  const origFetch = globalThis.fetch;
  const recorded: Array<{ url: string; method: string; credentials?: RequestCredentials; body?: unknown }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    recorded.push({
      url,
      method: (init?.method || 'GET').toUpperCase(),
      credentials: init?.credentials,
      body: init?.body
    });
    return new Response(
      JSON.stringify({
        document: {
          id: 'idoc_selfie_test',
          kind: 'SELFIE',
          mimeType: 'image/jpeg',
          byteSize: 8,
          encrypted: true,
          createdAt: '2026-12-26T10:00:00.000Z'
        }
      }),
      { status: 201, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    assert.equal(captureRes.ok, true);
    if (captureRes.ok) {
      const uploaded = await uploadIdentityDocument({
        file: captureRes.file,
        kind: 'SELFIE',
        documentType: 'NATIONAL_ID',
        replace: false
      });
      assert.equal(uploaded.document.kind, 'SELFIE');
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0].url, '/api/auth/identity/documents');
      assert.equal(recorded[0].method, 'POST');
      assert.equal(recorded[0].credentials, 'include');
      assert.ok(recorded[0].body instanceof FormData);
      assert.equal((recorded[0].body as FormData).get('kind'), 'SELFIE');
    }

    // Existing file upload still works identically
    const existingSelfie = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'selfie.png', {
      type: 'image/png'
    });
    assert.deepEqual(validateIdentityImageFile(existingSelfie), { ok: true, mimeType: 'image/png' });
    await uploadIdentityDocument({
      file: existingSelfie,
      kind: 'SELFIE',
      documentType: 'NATIONAL_ID',
      replace: true
    });
    assert.equal(recorded.length, 2);
    assert.equal(recorded[1].url, '/api/auth/identity/documents');
    assert.equal((recorded[1].body as FormData).get('replace'), 'true');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 8. Static component lifecycle, UX, and honest-security contract checks
  const camSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/auth/SelfieCameraCapture.tsx'),
    'utf8'
  );
  assert.match(camSrc, /stopMediaStreamTracks/);
  assert.match(camSrc, /visibilitychange/);
  assert.match(camSrc, /pagehide/);
  assert.match(camSrc, /Capture/);
  assert.match(camSrc, /Retake/);
  assert.match(camSrc, /Cancel/);
  assert.match(camSrc, /Use This Selfie/);
  assert.match(camSrc, /Upload Existing Selfie/);
  assert.match(camSrc, /does not prove liveness or prevent spoofing/i);
  assert.match(camSrc, /not configured/i);
  assert.doesNotMatch(camSrc, /localStorage/);
  assert.doesNotMatch(camSrc, /auth-submit/);
  // Tracks stopped on capture, cancel, unmount, and late-arriving async stream
  assert.ok((camSrc.match(/releaseStream\(\)/g) || []).length >= 6);
  assert.match(camSrc, /!mountedRef\.current \|\| reqId !== requestIdRef\.current/);

  const pageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/auth/IdentityVerificationPage.tsx'),
    'utf8'
  );
  assert.match(pageSrc, /Take Live Selfie/);
  assert.match(pageSrc, /Upload Existing/);
  assert.match(pageSrc, /kind === 'SELFIE' && selfieCameraOpen/);
  assert.match(pageSrc, /handleFileSelected\('SELFIE', file, Boolean\(uploaded\)\)/);
  assert.doesNotMatch(pageSrc, /localStorage/);

  console.log('ALL selfieCameraCapture tests passed!');
}

runTests().catch((err) => {
  console.error('selfieCameraCapture test failed:', err);
  process.exit(1);
});
