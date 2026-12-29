import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-ocr-prep-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);
process.env.NODE_ENV = 'test';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function makeCardImage(
  lines: string[],
  opts: {
    width?: number;
    height?: number;
    fontSize?: number;
    lineHeight?: number;
    startX?: number;
    startY?: number;
    bg?: string;
    fg?: string;
    borderColor?: string;
    format?: 'png' | 'jpeg';
    blurSigma?: number;
    rotatePixels?: 0 | 90 | 180 | 270;
    exifOrientation?: number;
    fontFamily?: string;
  } = {}
): Promise<Buffer> {
  const width = opts.width ?? 1600;
  const height = opts.height ?? 1000;
  const fontSize = opts.fontSize ?? 32;
  const lineHeight = opts.lineHeight ?? Math.round(fontSize * 1.9);
  const startX = opts.startX ?? Math.round(width * 0.05);
  const startY = opts.startY ?? Math.round(height * 0.16);
  const bg = opts.bg ?? '#ffffff';
  const fg = opts.fg ?? '#111111';
  const borderColor = opts.borderColor ?? fg;
  const fontFamily = opts.fontFamily ?? 'DejaVu Sans Mono, Liberation Mono, monospace';
  const format = opts.format ?? 'png';

  const textEls = lines
    .map(
      (line, idx) =>
        `<text x="${startX}" y="${startY + idx * lineHeight}" font-family="${escapeXml(fontFamily)}" font-size="${fontSize}" font-weight="700" fill="${fg}">${escapeXml(line)}</text>`
    )
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="${bg}"/>
  <rect x="24" y="24" width="${width - 48}" height="${height - 48}" fill="none" stroke="${borderColor}" stroke-width="4"/>
  ${textEls}
</svg>`;

  let pipeline = sharp(Buffer.from(svg));
  if (opts.blurSigma && opts.blurSigma > 0) {
    pipeline = pipeline.blur(opts.blurSigma);
  }
  if (opts.rotatePixels) {
    pipeline = pipeline.rotate(opts.rotatePixels);
  }
  if (format === 'jpeg') {
    if (opts.exifOrientation && opts.exifOrientation > 1) {
      pipeline = pipeline.withMetadata({ orientation: opts.exifOrientation });
    }
    return pipeline.jpeg({ quality: 92 }).toBuffer();
  }
  return pipeline.png().toBuffer();
}

async function makeNoiseImage(width = 640, height = 400): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (i * 73 + 17) % 256;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 72 }).toBuffer();
}

const STANDARD_ID_LINES = [
  'COUNTRY: PAKISTAN',
  'Name: Tariq Mahmood',
  'Identity Number: 35202-1234567-1',
  'Date of Birth: 14.08.1991',
  'Date of Expiry: 14.08.2031'
];

function ocrReason(res: { status: string; reason?: string }): string {
  return res.reason ?? '';
}

async function runTests() {
  try {
    const ocrMod = await import('../src/server/localOcr.ts');

    // Intercept fetch to guarantee zero external network requests during OCR.
    const originalFetch = globalThis.fetch;
    const fetchCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCalls.push(String(input));
      throw new Error(`Unexpected external fetch call: ${String(input)}`);
    }) as typeof fetch;

    // Intercept console output to verify zero sensitive OCR text / doc numbers are logged.
    const loggedChunks: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    console.log = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));
    console.warn = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => loggedChunks.push(args.map(String).join(' '));

    try {
      // -----------------------------------------------------------------------
      // 1. computeOcrTargetDimensions() — EXIF orientation, portrait, landscape,
      //    small upscaling, mid-size passthrough, high-res downscaling
      // -----------------------------------------------------------------------
      for (const orientation of [1, 2, 3, 4]) {
        const d = ocrMod.computeOcrTargetDimensions(2000, 1200, orientation);
        assert.equal(d.sourceWidth, 2000, `orientation ${orientation} keeps width`);
        assert.equal(d.sourceHeight, 1200, `orientation ${orientation} keeps height`);
        assert.equal(d.targetWidth, 2000);
        assert.equal(d.targetHeight, 1200);
        assert.equal(d.resized, false);
        assert.equal(d.exifRotated, orientation > 1);
      }

      for (const orientation of [5, 6, 7, 8]) {
        const d = ocrMod.computeOcrTargetDimensions(2000, 1200, orientation);
        assert.equal(d.sourceWidth, 1200, `orientation ${orientation} swaps width/height`);
        assert.equal(d.sourceHeight, 2000, `orientation ${orientation} swaps width/height`);
        assert.equal(d.targetWidth, 1200);
        assert.equal(d.targetHeight, 2000);
        assert.equal(d.resized, false);
        assert.equal(d.exifRotated, true);
      }

      // Small landscape upscaling (capped at 2x when very small)
      const tiny = ocrMod.computeOcrTargetDimensions(500, 300, 1);
      assert.equal(tiny.targetWidth, 1000);
      assert.equal(tiny.targetHeight, 600);
      assert.equal(tiny.resized, true);

      // Small landscape upscaling (targets 1600px long edge when < 2x)
      const small = ocrMod.computeOcrTargetDimensions(1000, 625, 1);
      assert.equal(small.targetWidth, 1600);
      assert.equal(small.targetHeight, 1000);
      assert.equal(small.resized, true);

      // Small portrait upscaling with EXIF 6 (raw 625x1000 rotated -> 1000x625)
      const smallExif = ocrMod.computeOcrTargetDimensions(625, 1000, 6);
      assert.equal(smallExif.sourceWidth, 1000);
      assert.equal(smallExif.sourceHeight, 625);
      assert.equal(smallExif.targetWidth, 1600);
      assert.equal(smallExif.targetHeight, 1000);
      assert.equal(smallExif.resized, true);
      assert.equal(smallExif.exifRotated, true);

      // Mid-size landscape & portrait preserved verbatim (no unnecessary scaling)
      const midLandscape = ocrMod.computeOcrTargetDimensions(2400, 1500, 1);
      assert.equal(midLandscape.targetWidth, 2400);
      assert.equal(midLandscape.targetHeight, 1500);
      assert.equal(midLandscape.resized, false);

      const midPortrait = ocrMod.computeOcrTargetDimensions(1800, 2800, 1);
      assert.equal(midPortrait.targetWidth, 1800);
      assert.equal(midPortrait.targetHeight, 2800);
      assert.equal(midPortrait.resized, false);

      // High-res image bounded by BOTH 3200px max dim AND 8 MP pixel ceiling
      const hiRes1 = ocrMod.computeOcrTargetDimensions(4032, 3024, 1); // 12.19 MP
      assert.ok(Math.max(hiRes1.targetWidth, hiRes1.targetHeight) <= ocrMod.LOCAL_OCR_MAX_DIMENSION);
      assert.ok(hiRes1.targetWidth * hiRes1.targetHeight <= ocrMod.LOCAL_OCR_MAX_PREPROCESSED_PIXELS + 10_000);
      assert.equal(hiRes1.resized, true);

      const hiRes2 = ocrMod.computeOcrTargetDimensions(5000, 4000, 1); // 20 MP
      assert.ok(Math.max(hiRes2.targetWidth, hiRes2.targetHeight) <= ocrMod.LOCAL_OCR_MAX_DIMENSION);
      assert.ok(hiRes2.targetWidth * hiRes2.targetHeight <= ocrMod.LOCAL_OCR_MAX_PREPROCESSED_PIXELS + 10_000);
      assert.equal(hiRes2.resized, true);

      const hiResPortraitExif = ocrMod.computeOcrTargetDimensions(4500, 3000, 8); // rotated -> 3000x4500 (13.5 MP)
      assert.equal(hiResPortraitExif.sourceWidth, 3000);
      assert.equal(hiResPortraitExif.sourceHeight, 4500);
      assert.ok(hiResPortraitExif.targetHeight > hiResPortraitExif.targetWidth);
      assert.ok(hiResPortraitExif.targetHeight <= ocrMod.LOCAL_OCR_MAX_DIMENSION);
      assert.ok(hiResPortraitExif.targetWidth * hiResPortraitExif.targetHeight <= ocrMod.LOCAL_OCR_MAX_PREPROCESSED_PIXELS + 10_000);
      assert.equal(hiResPortraitExif.resized, true);
      assert.equal(hiResPortraitExif.exifRotated, true);

      const hiResWide = ocrMod.computeOcrTargetDimensions(6000, 1000, 1); // 6 MP, limited by 3200px edge
      assert.equal(hiResWide.targetWidth, 3200);
      assert.equal(hiResWide.targetHeight, 533);
      assert.equal(hiResWide.resized, true);

      // -----------------------------------------------------------------------
      // 2. preprocessImageForOcrVariants() — EXIF rotation, adaptive contrast,
      //    noise smoothing, resolution preservation, input guards
      // -----------------------------------------------------------------------
      // Reject empty and oversized buffers
      await assert.rejects(
        () => ocrMod.preprocessImageForOcrVariants(Buffer.alloc(0)),
        /Empty image buffer/
      );
      await assert.rejects(
        () => ocrMod.preprocessImageForOcrVariants(Buffer.alloc(ocrMod.LOCAL_OCR_MAX_INPUT_BYTES + 1)),
        /maximum OCR size limit/
      );

      // Crisp high-contrast mid-sized card: no CLAHE, no noise smoothing, dimensions preserved
      const highContrastBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 2400,
        height: 1500,
        fontSize: 34,
        bg: '#ffffff',
        fg: '#111111'
      });
      const highContrastPrep = await ocrMod.preprocessImageForOcrVariants(highContrastBuf);
      assert.equal(highContrastPrep.sourceWidth, 2400);
      assert.equal(highContrastPrep.sourceHeight, 1500);
      assert.equal(highContrastPrep.width, 2400);
      assert.equal(highContrastPrep.height, 1500);
      assert.equal(highContrastPrep.exifRotated, false);
      assert.equal(highContrastPrep.appliedAdaptiveContrast, false);
      assert.equal(highContrastPrep.appliedNoiseReduction, false);
      assert.ok(highContrastPrep.buffer.length > 0);
      assert.ok(highContrastPrep.fallbackBuffer.length > 0);

      // Washed-out low-contrast card: triggers adaptive local contrast (CLAHE) & gentle denoising
      const lowContrastBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 32,
        bg: '#c8c8c8',
        fg: '#8a8a8a',
        borderColor: '#989898'
      });
      const lowContrastPrep = await ocrMod.preprocessImageForOcrVariants(lowContrastBuf);
      assert.equal(lowContrastPrep.appliedAdaptiveContrast, true, 'Low-contrast image must trigger CLAHE');
      assert.equal(lowContrastPrep.appliedNoiseReduction, true, 'Very flat low-contrast image must apply gentle denoising');
      const enhancedMeta = await sharp(lowContrastPrep.buffer).metadata();
      const fallbackMeta = await sharp(lowContrastPrep.fallbackBuffer).metadata();
      assert.equal(enhancedMeta.format, 'png');
      assert.equal(fallbackMeta.format, 'png');
      assert.equal(enhancedMeta.width, 1600);
      assert.equal(enhancedMeta.height, 1000);
      assert.equal(fallbackMeta.width, 1600);
      assert.equal(fallbackMeta.height, 1000);

      // EXIF-rotated JPEG (orientation 6: raw 1000x1600 pixels -> upright 1600x1000)
      const exifRot6Buf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 34,
        format: 'jpeg',
        rotatePixels: 270, // visually rotated so EXIF 6 displays it upright
        exifOrientation: 6
      });
      const exifRot6Prep = await ocrMod.preprocessImageForOcrVariants(exifRot6Buf);
      assert.equal(exifRot6Prep.exifRotated, true);
      assert.equal(exifRot6Prep.sourceWidth, 1600);
      assert.equal(exifRot6Prep.sourceHeight, 1000);
      assert.equal(exifRot6Prep.width, 1600);
      assert.equal(exifRot6Prep.height, 1000);

      // EXIF-rotated JPEG (orientation 8: raw 1000x1600 pixels -> upright 1600x1000)
      const exifRot8Buf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 34,
        format: 'jpeg',
        rotatePixels: 90,
        exifOrientation: 8
      });
      const exifRot8Prep = await ocrMod.preprocessImageForOcrVariants(exifRot8Buf);
      assert.equal(exifRot8Prep.exifRotated, true);
      assert.equal(exifRot8Prep.sourceWidth, 1600);
      assert.equal(exifRot8Prep.sourceHeight, 1000);
      assert.equal(exifRot8Prep.width, 1600);
      assert.equal(exifRot8Prep.height, 1000);

      // High-resolution card (3600x2400 = 8.64 MP) downscales safely within caps
      const hiResCardBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 3600,
        height: 2400,
        fontSize: 64,
        lineHeight: 130
      });
      const hiResPrep = await ocrMod.preprocessImageForOcrVariants(hiResCardBuf);
      assert.equal(hiResPrep.sourceWidth, 3600);
      assert.equal(hiResPrep.sourceHeight, 2400);
      assert.ok(Math.max(hiResPrep.width, hiResPrep.height) <= ocrMod.LOCAL_OCR_MAX_DIMENSION);
      assert.ok(hiResPrep.width * hiResPrep.height <= ocrMod.LOCAL_OCR_MAX_PREPROCESSED_PIXELS + 10_000);

      // -----------------------------------------------------------------------
      // 3. Real local Tesseract OCR end-to-end tests
      // -----------------------------------------------------------------------
      const extractor = ocrMod.createLocalTesseractOcrExtractor({
        jobTimeoutMs: 25_000,
        maxConcurrency: 1
      });
      const noOrientationExtractor = ocrMod.createLocalTesseractOcrExtractor({
        jobTimeoutMs: 20_000,
        maxConcurrency: 1,
        enableOrientationFallback: false
      });

      // 3a. EXIF orientation 6 JPEG extracts cleanly on first pass (no orientation retry needed)
      const exifRes = await noOrientationExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: exifRot6Buf
      });
      assert.equal(exifRes.status, 'EXTRACTED', `Expected EXIF-6 OCR to extract: ${exifRes.status} ${ocrReason(exifRes)}`);
      assert.equal(exifRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(exifRes.fields.dateOfBirth, '1991-08-14');
      assert.equal(exifRes.fields.expiryDate, '2031-08-14');
      assert.equal(exifRes.fields.documentCountry, 'PK');

      // 3b. Landscape card with relatively small printed text at 2400x1500 preserves resolution
      const smallTextLandscapeBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 2400,
        height: 1500,
        fontSize: 28,
        lineHeight: 80,
        startY: 200
      });
      const smallLandRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: smallTextLandscapeBuf
      });
      assert.equal(smallLandRes.status, 'EXTRACTED', `Small-text landscape failed: ${smallLandRes.status} ${ocrReason(smallLandRes)}`);
      assert.equal(smallLandRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(smallLandRes.fields.dateOfBirth, '1991-08-14');
      assert.equal(smallLandRes.fields.expiryDate, '2031-08-14');

      // 3c. Portrait card preserves orientation and extracts core fields
      const portraitBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1400,
        height: 2000,
        fontSize: 32,
        lineHeight: 96,
        startY: 240
      });
      const portraitRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: portraitBuf
      });
      assert.equal(portraitRes.status, 'EXTRACTED', `Portrait OCR failed: ${portraitRes.status} ${ocrReason(portraitRes)}`);
      assert.equal(portraitRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(portraitRes.fields.dateOfBirth, '1991-08-14');

      // 3d. High-resolution card (3600x2400) extracts cleanly after bounded downscaling
      const hiResOcr = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: hiResCardBuf
      });
      assert.equal(hiResOcr.status, 'EXTRACTED', `High-res OCR failed: ${hiResOcr.status} ${ocrReason(hiResOcr)}`);
      assert.equal(hiResOcr.fields.documentNumber, '35202-1234567-1');
      assert.equal(hiResOcr.fields.dateOfBirth, '1991-08-14');
      assert.equal(hiResOcr.fields.expiryDate, '2031-08-14');

      // 3e. Low-contrast (washed-out) card extracts via adaptive contrast (CLAHE)
      const lowContrastOcr = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: lowContrastBuf
      });
      assert.equal(lowContrastOcr.status, 'EXTRACTED', `Low-contrast OCR failed: ${lowContrastOcr.status} ${ocrReason(lowContrastOcr)}`);
      assert.equal(lowContrastOcr.fields.documentNumber, '35202-1234567-1');
      assert.equal(lowContrastOcr.fields.dateOfBirth, '1991-08-14');

      // 3f. Mildly blurry card extracts cleanly with gentle sharpening
      const blurryBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 38,
        lineHeight: 82,
        blurSigma: 1.4
      });
      const blurryOcr = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: blurryBuf
      });
      assert.equal(blurryOcr.status, 'EXTRACTED', `Blurry OCR failed: ${blurryOcr.status} ${ocrReason(blurryOcr)}`);
      assert.equal(blurryOcr.fields.documentNumber, '35202-1234567-1');
      assert.equal(blurryOcr.fields.dateOfBirth, '1991-08-14');

      // 3g. Stripped-EXIF 180° rotated card recovers with orientation fallback, NOT without it
      const rot180NoExifBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 36,
        lineHeight: 80,
        rotatePixels: 180
      });
      const rot180Disabled = await noOrientationExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: rot180NoExifBuf
      });
      assert.ok(
        rot180Disabled.status !== 'EXTRACTED' || rot180Disabled.fields.documentNumber === null,
        'Without orientation fallback, stripped-EXIF 180° card should not extract documentNumber'
      );
      const rot180Recovered = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: rot180NoExifBuf
      });
      assert.equal(rot180Recovered.status, 'EXTRACTED', `180° recovery failed: ${rot180Recovered.status} ${ocrReason(rot180Recovered)}`);
      assert.equal(rot180Recovered.fields.documentNumber, '35202-1234567-1');
      assert.equal(rot180Recovered.fields.dateOfBirth, '1991-08-14');

      // 3h. Stripped-EXIF 90° rotated card recovers via bounded orientation fallback
      const rot90NoExifBuf = await makeCardImage(STANDARD_ID_LINES, {
        width: 1600,
        height: 1000,
        fontSize: 36,
        lineHeight: 80,
        rotatePixels: 90
      });
      const rot90Recovered = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: rot90NoExifBuf
      });
      assert.equal(rot90Recovered.status, 'EXTRACTED', `90° recovery failed: ${rot90Recovered.status} ${ocrReason(rot90Recovered)}`);
      assert.equal(rot90Recovered.fields.documentNumber, '35202-1234567-1');
      assert.equal(rot90Recovered.fields.dateOfBirth, '1991-08-14');

      // 3i. Sparse layout card with alternate PSM fallback enabled
      const sparseSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1100">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <rect x="20" y="20" width="1760" height="1060" fill="none" stroke="#111111" stroke-width="4"/>
  <rect x="80" y="180" width="380" height="460" fill="#d0d0d0" stroke="#444444" stroke-width="3"/>
  <text x="580" y="140" font-family="DejaVu Sans Mono, monospace" font-size="34" font-weight="700" fill="#111111">COUNTRY: PAKISTAN</text>
  <text x="580" y="320" font-family="DejaVu Sans Mono, monospace" font-size="34" font-weight="700" fill="#111111">Name: Tariq Mahmood</text>
  <text x="580" y="540" font-family="DejaVu Sans Mono, monospace" font-size="34" font-weight="700" fill="#111111">Identity Number: 35202-1234567-1</text>
  <text x="580" y="760" font-family="DejaVu Sans Mono, monospace" font-size="34" font-weight="700" fill="#111111">Date of Birth: 14.08.1991</text>
  <text x="580" y="940" font-family="DejaVu Sans Mono, monospace" font-size="34" font-weight="700" fill="#111111">Date of Expiry: 14.08.2031</text>
</svg>`;
      const sparseBuf = await sharp(Buffer.from(sparseSvg)).png().toBuffer();
      const sparseRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: sparseBuf
      });
      assert.equal(sparseRes.status, 'EXTRACTED', `Sparse layout OCR failed: ${sparseRes.status} ${ocrReason(sparseRes)}`);
      assert.equal(sparseRes.fields.documentNumber, '35202-1234567-1');
      assert.equal(sparseRes.fields.dateOfBirth, '1991-08-14');

      // 3j. Pure noise remains UNREADABLE (no fake PASS or fabricated fields)
      const noiseBuf = await makeNoiseImage();
      const noiseRes = await extractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: noiseBuf
      });
      assert.equal(noiseRes.status, 'UNREADABLE', `Expected noise image to remain UNREADABLE, got ${noiseRes.status}`);

      // 3k. Timeout safety: minimum 1000ms budget aborts cleanly without hanging or leaking
      const tightTimeoutExtractor = ocrMod.createLocalTesseractOcrExtractor({
        jobTimeoutMs: 1000,
        maxConcurrency: 1
      });
      const timedStart = Date.now();
      const timedRes = await tightTimeoutExtractor.extract({
        documentType: 'NATIONAL_ID',
        documentCountry: 'PK',
        frontOrDataPage: rot90NoExifBuf
      });
      const elapsed = Date.now() - timedStart;
      assert.ok(elapsed < 10_000, `Expected bounded timeout termination, took ${elapsed}ms`);
      assert.ok(
        timedRes.status === 'FAILED' || timedRes.status === 'UNREADABLE',
        `Expected FAILED or UNREADABLE under tight timeout, got ${timedRes.status}`
      );

      // 3l. Security: zero external network requests & zero PII logged
      assert.equal(fetchCalls.length, 0, `Unexpected external fetch calls: ${fetchCalls.join(', ')}`);
      const combinedLogs = loggedChunks.join('\n');
      assert.ok(!combinedLogs.includes('35202-1234567-1'), 'Must never log document number');
      assert.ok(!combinedLogs.includes('Tariq Mahmood'), 'Must never log extracted name');
      assert.ok(!combinedLogs.includes('1991-08-14'), 'Must never log extracted date of birth');
    } finally {
      globalThis.fetch = originalFetch;
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }

    console.log('PASS: tests/ocrPreprocessing.test.ts');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('FAIL: tests/ocrPreprocessing.test.ts', err);
  process.exit(1);
});
