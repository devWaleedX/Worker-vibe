import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Database } from 'sql.js';
import type {
  IdentityDocument,
  IdentityDocumentKind,
  IdentityDocumentMimeType,
  IdentityDocumentType
} from '../shared/types.ts';
import { queryOne, runStmt } from './db.ts';

export const IDENTITY_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB per image
export const IDENTITY_MIN_IMAGE_WIDTH = 200;
export const IDENTITY_MIN_IMAGE_HEIGHT = 200;
export const IDENTITY_MAX_IMAGE_WIDTH = 8000;
export const IDENTITY_MAX_IMAGE_HEIGHT = 8000;
export const IDENTITY_MAX_IMAGE_PIXELS = 25_000_000; // 25 MP decompression-bomb guard
export const IDENTITY_MAX_ASPECT_RATIO = 6;
export const IDENTITY_MIN_BRIGHTNESS_MEAN = 5;
export const IDENTITY_MAX_BRIGHTNESS_MEAN = 250;
export const IDENTITY_MIN_CONTRAST_STDDEV = 5;

export const IDENTITY_ALLOWED_MIME_TYPES: readonly IdentityDocumentMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp'
] as const;

export const IDENTITY_ALLOWED_EXTENSIONS: Readonly<
  Record<IdentityDocumentMimeType, readonly string[]>
> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp']
};

export const IDENTITY_ALLOWED_KINDS: readonly IdentityDocumentKind[] = [
  'DOCUMENT_FRONT',
  'DOCUMENT_BACK',
  'DOCUMENT_DATA_PAGE',
  'SELFIE'
] as const;

export interface IdentityDocumentKindRequirement {
  required: readonly IdentityDocumentKind[];
  optional: readonly IdentityDocumentKind[];
}

/**
 * Canonical image requirements per supported government document type.
 * - National ID / CNIC: front, back, selfie
 * - Passport: data page, selfie (back optional)
 * - Driver's License: front, back, selfie
 */
export const IDENTITY_REQUIRED_KINDS_BY_DOCUMENT_TYPE: Readonly<
  Record<IdentityDocumentType, IdentityDocumentKindRequirement>
> = {
  NATIONAL_ID: {
    required: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE'],
    optional: []
  },
  PASSPORT: {
    required: ['DOCUMENT_DATA_PAGE', 'SELFIE'],
    optional: ['DOCUMENT_BACK']
  },
  DRIVERS_LICENSE: {
    required: ['DOCUMENT_FRONT', 'DOCUMENT_BACK', 'SELFIE'],
    optional: []
  }
};

export function getIdentityDocumentKindRequirement(
  documentType: IdentityDocumentType
): IdentityDocumentKindRequirement {
  return IDENTITY_REQUIRED_KINDS_BY_DOCUMENT_TYPE[documentType];
}

export function validateDocumentKindSet(
  documentType: IdentityDocumentType,
  presentKinds: readonly IdentityDocumentKind[]
): {
  valid: boolean;
  missingRequired: IdentityDocumentKind[];
  disallowedKinds: IdentityDocumentKind[];
} {
  const req = IDENTITY_REQUIRED_KINDS_BY_DOCUMENT_TYPE[documentType];
  const allowed = new Set<IdentityDocumentKind>([...req.required, ...req.optional]);
  const present = new Set<IdentityDocumentKind>(presentKinds);

  const missingRequired = req.required.filter((kind) => !present.has(kind));
  const disallowedKinds = Array.from(present).filter((kind) => !allowed.has(kind));

  return {
    valid: missingRequired.length === 0 && disallowedKinds.length === 0,
    missingRequired,
    disallowedKinds
  };
}

export type IdentityStorageErrorCode =
  | 'INVALID_ENCRYPTION_KEY'
  | 'UNSAFE_STORAGE_DIR'
  | 'INVALID_STORAGE_KEY'
  | 'INVALID_FILE'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_FORMAT'
  | 'MIME_MISMATCH'
  | 'EXTENSION_MISMATCH'
  | 'MALFORMED_IMAGE'
  | 'IMAGE_DIMENSIONS_INVALID'
  | 'IMAGE_QUALITY_REJECTED'
  | 'FILE_NOT_FOUND'
  | 'DECRYPTION_FAILED'
  | 'STORAGE_IO_ERROR';

export class IdentityStorageError extends Error {
  readonly code: IdentityStorageErrorCode;

  constructor(code: IdentityStorageErrorCode, message: string) {
    super(message);
    this.name = 'IdentityStorageError';
    this.code = code;
  }
}

// Versioned binary envelope for AES-256-GCM encrypted files at rest:
// [6B magic "WVENC1"][1B version 0x01][12B IV][16B authTag][ciphertext...]
const ENVELOPE_MAGIC = Buffer.from('WVENC1', 'ascii');
const ENVELOPE_VERSION = 1;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const ENVELOPE_HEADER_BYTES =
  ENVELOPE_MAGIC.length + 1 + IV_LENGTH_BYTES + AUTH_TAG_LENGTH_BYTES;

const STORAGE_KEY_PATTERN = /^idv_[0-9a-f]{32}$/;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
const BASE64URL_KEY_PATTERN = /^[A-Za-z0-9_-]{43}=?$/;

const FORBIDDEN_PUBLIC_DIR_NAMES = ['public', 'dist', 'build', 'src'] as const;

export function generateIdentityStorageKey(): string {
  return `idv_${crypto.randomBytes(16).toString('hex')}`;
}

export function isValidIdentityStorageKey(storageKey: string): boolean {
  return typeof storageKey === 'string' && STORAGE_KEY_PATTERN.test(storageKey);
}

function assertValidStorageKey(storageKey: string): void {
  if (!isValidIdentityStorageKey(storageKey)) {
    throw new IdentityStorageError(
      'INVALID_STORAGE_KEY',
      'Invalid identity storage key format.'
    );
  }
}

/**
 * Parses and validates a 32-byte AES-256 encryption key from hex (64 chars)
 * or base64 / base64url (43-44 chars encoding exactly 32 bytes).
 * Fails closed if missing, malformed, wrong length, or trivially uniform.
 */
export function parseIdentityEncryptionKey(rawKey: string | undefined | null): Buffer {
  if (typeof rawKey !== 'string') {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Identity storage encryption key is not configured.'
    );
  }

  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Identity storage encryption key is not configured.'
    );
  }

  let keyBuffer: Buffer | null = null;
  if (HEX_KEY_PATTERN.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, 'hex');
  } else if (BASE64_KEY_PATTERN.test(trimmed)) {
    keyBuffer = Buffer.from(trimmed, 'base64');
  } else if (BASE64URL_KEY_PATTERN.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.length === 43 ? `${normalized}=` : normalized;
    keyBuffer = Buffer.from(padded, 'base64');
  }

  if (!keyBuffer || keyBuffer.length !== 32) {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Identity storage encryption key must encode exactly 32 bytes.'
    );
  }

  // Reject trivially weak keys (e.g. all zeros or single repeated byte)
  const firstByte = keyBuffer[0];
  let allSame = true;
  for (let i = 1; i < keyBuffer.length; i++) {
    if (keyBuffer[i] !== firstByte) {
      allSame = false;
      break;
    }
  }
  if (allSame) {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Identity storage encryption key failed entropy validation.'
    );
  }

  return keyBuffer;
}

export function loadIdentityEncryptionKeyFromEnv(
  env: NodeJS.ProcessEnv = process.env
): Buffer {
  return parseIdentityEncryptionKey(env.IDENTITY_STORAGE_ENCRYPTION_KEY);
}

function buildEncryptionAad(storageKey: string): Buffer {
  return Buffer.from(`WVENC1:${storageKey}`, 'utf8');
}

export function encryptIdentityPayload(
  plaintext: Buffer,
  encryptionKey: Buffer,
  storageKey: string
): Buffer {
  if (!Buffer.isBuffer(plaintext) || plaintext.length === 0) {
    throw new IdentityStorageError('EMPTY_FILE', 'Cannot encrypt empty identity payload.');
  }
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Encryption key must be exactly 32 bytes.'
    );
  }
  assertValidStorageKey(storageKey);

  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  cipher.setAAD(buildEncryptionAad(storageKey));

  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const versionByte = Buffer.from([ENVELOPE_VERSION]);

  return Buffer.concat([ENVELOPE_MAGIC, versionByte, iv, authTag, encrypted]);
}

export function decryptIdentityPayload(
  envelope: Buffer,
  encryptionKey: Buffer,
  storageKey: string
): Buffer {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) {
    throw new IdentityStorageError(
      'INVALID_ENCRYPTION_KEY',
      'Encryption key must be exactly 32 bytes.'
    );
  }
  assertValidStorageKey(storageKey);

  if (!Buffer.isBuffer(envelope) || envelope.length <= ENVELOPE_HEADER_BYTES) {
    throw new IdentityStorageError(
      'DECRYPTION_FAILED',
      'Encrypted identity payload is truncated or invalid.'
    );
  }

  const magic = envelope.subarray(0, ENVELOPE_MAGIC.length);
  if (!magic.equals(ENVELOPE_MAGIC)) {
    throw new IdentityStorageError(
      'DECRYPTION_FAILED',
      'Encrypted identity payload header is invalid.'
    );
  }

  const version = envelope[ENVELOPE_MAGIC.length];
  if (version !== ENVELOPE_VERSION) {
    throw new IdentityStorageError(
      'DECRYPTION_FAILED',
      'Unsupported encrypted identity payload version.'
    );
  }

  const ivStart = ENVELOPE_MAGIC.length + 1;
  const tagStart = ivStart + IV_LENGTH_BYTES;
  const ciphertextStart = tagStart + AUTH_TAG_LENGTH_BYTES;

  const iv = envelope.subarray(ivStart, tagStart);
  const authTag = envelope.subarray(tagStart, ciphertextStart);
  const ciphertext = envelope.subarray(ciphertextStart);

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAAD(buildEncryptionAad(storageKey));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new IdentityStorageError(
      'DECRYPTION_FAILED',
      'Identity document decryption or authentication failed.'
    );
  }
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export interface ImageSlotChecksumInput {
  kind: IdentityDocumentKind;
  buffer?: Buffer | null;
  sha256Checksum?: string | null;
}

export interface DuplicateImageSlotPair {
  firstKind: IdentityDocumentKind;
  secondKind: IdentityDocumentKind;
}

export type DuplicateImageSlotCheckResult =
  | { status: 'UNIQUE' }
  | {
      status: 'DUPLICATE';
      duplicatePairs: DuplicateImageSlotPair[];
      message: string;
    }
  | {
      status: 'UNAVAILABLE';
      reason: 'MISSING_CHECKSUM' | 'CHECKSUM_MISMATCH' | 'CHECKSUM_ERROR';
      message: string;
    };

function formatImageSlotLabel(kind: IdentityDocumentKind): string {
  switch (kind) {
    case 'DOCUMENT_FRONT':
      return 'document front';
    case 'DOCUMENT_BACK':
      return 'document back';
    case 'DOCUMENT_DATA_PAGE':
      return 'passport data page';
    case 'SELFIE':
      return 'selfie';
  }
}

/**
 * Compares SHA-256 checksums across distinct uploaded identity image slots using
 * the actual image bytes (via computeSha256Hex) and/or persisted checksums.
 * Never trusts filenames, file sizes, or client-provided metadata, and never
 * leaks raw hashes in user-facing error messages. Fails closed if any slot's
 * checksum is missing, invalid, mismatched, or cannot be computed.
 */
export function detectDuplicateIdentityImageSlots(
  slots: readonly ImageSlotChecksumInput[]
): DuplicateImageSlotCheckResult {
  if (slots.length <= 1) {
    return { status: 'UNIQUE' };
  }

  const seenByHash = new Map<string, IdentityDocumentKind>();
  const duplicatePairs: DuplicateImageSlotPair[] = [];

  for (const slot of slots) {
    let digest: string;
    const hasBufferProp = slot.buffer !== undefined && slot.buffer !== null;
    const hasChecksumProp =
      slot.sha256Checksum !== undefined && slot.sha256Checksum !== null;

    if (hasBufferProp) {
      if (!Buffer.isBuffer(slot.buffer) || slot.buffer.length === 0) {
        return {
          status: 'UNAVAILABLE',
          reason: 'MISSING_CHECKSUM',
          message:
            'Unable to verify that all uploaded images are distinct because one or more image files could not be read. Please re-upload your images.'
        };
      }
      try {
        digest = computeSha256Hex(slot.buffer).toLowerCase();
      } catch {
        return {
          status: 'UNAVAILABLE',
          reason: 'CHECKSUM_ERROR',
          message:
            'Unable to verify that all uploaded images are distinct right now. Please try uploading your images again.'
        };
      }

      if (hasChecksumProp) {
        const normalizedProvided =
          typeof slot.sha256Checksum === 'string'
            ? slot.sha256Checksum.trim().toLowerCase()
            : '';
        if (!HEX_64_PATTERN.test(normalizedProvided)) {
          return {
            status: 'UNAVAILABLE',
            reason: 'CHECKSUM_MISMATCH',
            message:
              'Unable to verify that all uploaded images are distinct because image integrity metadata is invalid. Please re-upload your images.'
          };
        }
        const computedBuf = Buffer.from(digest, 'hex');
        const providedBuf = Buffer.from(normalizedProvided, 'hex');
        if (
          computedBuf.length !== providedBuf.length ||
          !crypto.timingSafeEqual(computedBuf, providedBuf)
        ) {
          return {
            status: 'UNAVAILABLE',
            reason: 'CHECKSUM_MISMATCH',
            message:
              'Unable to verify that all uploaded images are distinct because stored image integrity metadata did not match. Please re-upload your images.'
          };
        }
      }
    } else if (typeof slot.sha256Checksum === 'string') {
      const normalizedProvided = slot.sha256Checksum.trim().toLowerCase();
      if (!HEX_64_PATTERN.test(normalizedProvided)) {
        return {
          status: 'UNAVAILABLE',
          reason: 'MISSING_CHECKSUM',
          message:
            'Unable to verify that all uploaded images are distinct because image checksum metadata is missing or invalid. Please re-upload your images.'
        };
      }
      digest = normalizedProvided;
    } else {
      return {
        status: 'UNAVAILABLE',
        reason: 'MISSING_CHECKSUM',
        message:
          'Unable to verify that all uploaded images are distinct because image checksum metadata is missing. Please re-upload your images.'
      };
    }

    const existingKind = seenByHash.get(digest);
    if (existingKind && existingKind !== slot.kind) {
      duplicatePairs.push({ firstKind: existingKind, secondKind: slot.kind });
    } else if (!existingKind) {
      seenByHash.set(digest, slot.kind);
    }
  }

  if (duplicatePairs.length > 0) {
    const pairDescriptions = duplicatePairs.map(
      (p) => `${formatImageSlotLabel(p.firstKind)} and ${formatImageSlotLabel(p.secondKind)}`
    );
    const message =
      duplicatePairs.length === 1
        ? `The same image was uploaded for both ${pairDescriptions[0]}. Please upload a separate, distinct image for each required slot.`
        : `The same image was uploaded for multiple document slots (${pairDescriptions.join('; ')}). Please upload a separate, distinct image for each required slot.`;
    return {
      status: 'DUPLICATE',
      duplicatePairs,
      message
    };
  }

  return { status: 'UNIQUE' };
}

export interface ValidatedIdentityImage {
  buffer: Buffer;
  detectedMimeType: IdentityDocumentMimeType;
  byteSize: number;
  sha256Checksum: string;
  width: number;
  height: number;
  meanBrightness: number;
  contrastStdDev: number;
}

export interface IdentityImageValidationInput {
  buffer: Buffer;
  declaredMimeType?: string | null;
  originalFileName?: string | null;
  maxFileSizeBytes?: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  requireDeclaredMimeType?: boolean;
  requireFileExtension?: boolean;
}

function normalizeMimeType(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  return value.split(';')[0].trim().toLowerCase();
}

function isDangerousSignature(buffer: Buffer): boolean {
  if (buffer.length >= 4) {
    // PDF (%PDF)
    if (
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46
    ) {
      return true;
    }
    // GIF (GIF87a / GIF89a)
    if (
      buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38
    ) {
      return true;
    }
    // ELF binary
    if (
      buffer[0] === 0x7f &&
      buffer[1] === 0x45 &&
      buffer[2] === 0x4c &&
      buffer[3] === 0x46
    ) {
      return true;
    }
    // ZIP / DOCX / JAR / APK
    if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
      return true;
    }
    // RAR
    if (buffer[0] === 0x52 && buffer[1] === 0x61 && buffer[2] === 0x72 && buffer[3] === 0x21) {
      return true;
    }
    // Mach-O 32/64 big/little endian & fat binary
    const u32 = buffer.readUInt32BE(0);
    if (
      u32 === 0xfeedface ||
      u32 === 0xcefaedfe ||
      u32 === 0xfeedfacf ||
      u32 === 0xcffaedfe ||
      u32 === 0xcafebabe
    ) {
      return true;
    }
  }
  if (buffer.length >= 2) {
    // PE/MZ executable or shell script shebang
    if (
      (buffer[0] === 0x4d && buffer[1] === 0x5a) ||
      (buffer[0] === 0x23 && buffer[1] === 0x21)
    ) {
      return true;
    }
  }

  // Inspect leading text prefix for SVG / HTML / XML payloads
  const headText = buffer
    .subarray(0, Math.min(buffer.length, 512))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.includes('<svg') ||
    headText.startsWith('<script')
  ) {
    return true;
  }

  return false;
}

/**
 * Detects an allowed raster image MIME type solely from its binary file signature.
 * Returns null if the bytes do not match JPEG, PNG, or WebP magic headers.
 */
export function detectIdentityImageMimeType(
  buffer: Buffer
): IdentityDocumentMimeType | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  if (isDangerousSignature(buffer)) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" <4-byte size> "WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function mapSharpFormatToMime(
  format: string | undefined
): IdentityDocumentMimeType | null {
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'png') return 'image/png';
  if (format === 'webp') return 'image/webp';
  return null;
}

/**
 * Strictly validates an identity document image without trusting browser MIME types
 * or original filenames:
 * - Enforces non-empty buffer and 5 MB max file size
 * - Rejects SVG, PDF, GIF, executables, archives, XML/HTML, and unsupported formats
 * - Matches magic-byte signature, declared MIME type, file extension, and decoded format
 * - Fully decodes image pixels via libvips/sharp to reject malformed/truncated files
 * - Enforces safe dimension, aspect-ratio, brightness, and contrast checks
 */
export async function validateIdentityImage(
  input: IdentityImageValidationInput
): Promise<ValidatedIdentityImage> {
  const {
    buffer,
    declaredMimeType,
    originalFileName,
    maxFileSizeBytes = IDENTITY_MAX_FILE_SIZE_BYTES,
    minWidth = IDENTITY_MIN_IMAGE_WIDTH,
    minHeight = IDENTITY_MIN_IMAGE_HEIGHT,
    maxWidth = IDENTITY_MAX_IMAGE_WIDTH,
    maxHeight = IDENTITY_MAX_IMAGE_HEIGHT,
    requireDeclaredMimeType = true,
    requireFileExtension = true
  } = input;

  if (!Buffer.isBuffer(buffer)) {
    throw new IdentityStorageError('INVALID_FILE', 'Image payload must be a binary buffer.');
  }
  if (buffer.length === 0) {
    throw new IdentityStorageError('EMPTY_FILE', 'Uploaded image file is empty.');
  }
  if (buffer.length > maxFileSizeBytes) {
    throw new IdentityStorageError(
      'FILE_TOO_LARGE',
      `Image exceeds the maximum allowed size of ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB.`
    );
  }

  if (isDangerousSignature(buffer)) {
    throw new IdentityStorageError(
      'UNSUPPORTED_FORMAT',
      'Unsupported or disallowed file type. Only JPEG, PNG, and WebP images are accepted.'
    );
  }

  const detectedMimeType = detectIdentityImageMimeType(buffer);
  if (!detectedMimeType) {
    throw new IdentityStorageError(
      'UNSUPPORTED_FORMAT',
      'Unrecognized image signature. Only valid JPEG, PNG, and WebP images are accepted.'
    );
  }

  const normalizedDeclared = normalizeMimeType(declaredMimeType);
  if (requireDeclaredMimeType && !normalizedDeclared) {
    throw new IdentityStorageError(
      'MIME_MISMATCH',
      'Declared MIME type is required and must match the detected image format.'
    );
  }
  if (normalizedDeclared) {
    if (!IDENTITY_ALLOWED_MIME_TYPES.includes(normalizedDeclared as IdentityDocumentMimeType)) {
      throw new IdentityStorageError(
        'UNSUPPORTED_FORMAT',
        'Declared MIME type is not supported. Only JPEG, PNG, and WebP are accepted.'
      );
    }
    if (normalizedDeclared !== detectedMimeType) {
      throw new IdentityStorageError(
        'MIME_MISMATCH',
        'Declared MIME type does not match the actual image file content.'
      );
    }
  }

  // Validate extension only as a consistency check — originalFileName is never used in paths.
  const trimmedName = typeof originalFileName === 'string' ? originalFileName.trim() : '';
  if (requireFileExtension && !trimmedName) {
    throw new IdentityStorageError(
      'EXTENSION_MISMATCH',
      'Filename extension is required for image validation.'
    );
  }
  if (trimmedName) {
    const ext = path.extname(trimmedName).toLowerCase();
    const allowedExts = IDENTITY_ALLOWED_EXTENSIONS[detectedMimeType];
    if (!ext || !allowedExts.includes(ext)) {
      throw new IdentityStorageError(
        'EXTENSION_MISMATCH',
        'File extension does not match the detected image format.'
      );
    }
  }

  // Fully decode the image to verify structural integrity and actual pixel content.
  let width: number;
  let height: number;
  let meanBrightness: number;
  let contrastStdDev: number;

  try {
    const decoder = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
      animated: false
    });

    const metadata = await decoder.metadata();
    const decodedMime = mapSharpFormatToMime(metadata.format);
    if (!decodedMime || decodedMime !== detectedMimeType) {
      throw new IdentityStorageError(
        'MIME_MISMATCH',
        'Decoded image format does not match the file signature.'
      );
    }

    if (metadata.pages && metadata.pages > 1) {
      throw new IdentityStorageError(
        'UNSUPPORTED_FORMAT',
        'Animated or multi-page images are not accepted.'
      );
    }

    width = metadata.width ?? 0;
    height = metadata.height ?? 0;

    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new IdentityStorageError('MALFORMED_IMAGE', 'Image dimensions could not be decoded.');
    }

    if (
      width < minWidth ||
      height < minHeight ||
      width > maxWidth ||
      height > maxHeight ||
      width * height > IDENTITY_MAX_IMAGE_PIXELS
    ) {
      throw new IdentityStorageError(
        'IMAGE_DIMENSIONS_INVALID',
        `Image dimensions must be between ${minWidth}x${minHeight} and ${maxWidth}x${maxHeight} pixels.`
      );
    }

    const aspectRatio = Math.max(width, height) / Math.min(width, height);
    if (aspectRatio > IDENTITY_MAX_ASPECT_RATIO) {
      throw new IdentityStorageError(
        'IMAGE_DIMENSIONS_INVALID',
        'Image aspect ratio is not suitable for an identity document or selfie.'
      );
    }

    // Force full decode of the original image stream to catch truncated/corrupted payloads.
    await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
      animated: false
    })
      .toColourspace('srgb')
      .raw()
      .toBuffer();

    // Compute reliable brightness & contrast statistics on a normalized thumbnail.
    const { data: lumData, info: lumInfo } = await sharp(buffer, {
      failOn: 'error',
      limitInputPixels: IDENTITY_MAX_IMAGE_PIXELS,
      animated: false
    })
      .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const pixelCount = lumInfo.width * lumInfo.height;
    if (pixelCount <= 0 || lumData.length === 0) {
      throw new IdentityStorageError('MALFORMED_IMAGE', 'Image produced no decodable pixels.');
    }

    let sum = 0;
    for (let i = 0; i < lumData.length; i++) {
      sum += lumData[i];
    }
    meanBrightness = sum / lumData.length;

    let varianceSum = 0;
    for (let i = 0; i < lumData.length; i++) {
      const diff = lumData[i] - meanBrightness;
      varianceSum += diff * diff;
    }
    contrastStdDev = Math.sqrt(varianceSum / lumData.length);
  } catch (err) {
    if (err instanceof IdentityStorageError) {
      throw err;
    }
    throw new IdentityStorageError(
      'MALFORMED_IMAGE',
      'Image could not be safely decoded or appears corrupted.'
    );
  }

  if (
    meanBrightness < IDENTITY_MIN_BRIGHTNESS_MEAN ||
    meanBrightness > IDENTITY_MAX_BRIGHTNESS_MEAN ||
    contrastStdDev < IDENTITY_MIN_CONTRAST_STDDEV
  ) {
    throw new IdentityStorageError(
      'IMAGE_QUALITY_REJECTED',
      'Image appears blank, excessively dark, overexposed, or lacking visual detail.'
    );
  }

  return {
    buffer,
    detectedMimeType,
    byteSize: buffer.byteLength,
    sha256Checksum: computeSha256Hex(buffer),
    width,
    height,
    meanBrightness: Number(meanBrightness.toFixed(2)),
    contrastStdDev: Number(contrastStdDev.toFixed(2))
  };
}

export interface StoredIdentityObject {
  storageKey: string;
  byteSize: number;
  sha256Checksum: string;
  encrypted: true;
  createdAt: string;
}

export interface IdentityObjectMetadata {
  storageKey: string;
  exists: boolean;
  encryptedByteSize: number | null;
  updatedAt: string | null;
}

/**
 * Storage-backend contract designed so a future private cloud object store
 * (S3 / GCS / R2) can replace local encrypted disk storage without changing
 * identity verification business logic.
 */
export interface IdentityDocumentStorageAdapter {
  putEncrypted(params: {
    plaintext: Buffer;
    storageKey?: string;
    now?: Date;
  }): Promise<StoredIdentityObject>;
  getDecrypted(storageKey: string): Promise<Buffer>;
  deleteObject(storageKey: string): Promise<{ deleted: boolean }>;
  getObjectMetadata(storageKey: string): Promise<IdentityObjectMetadata>;
  exists(storageKey: string): Promise<boolean>;
}

export function resolveDefaultIdentityStorageDir(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const configured = env.IDENTITY_STORAGE_DIR?.trim();
  if (configured) {
    return path.resolve(cwd, configured);
  }
  return path.resolve(cwd, 'private_storage', 'identity');
}

function isSameOrSubPath(candidate: string, parent: string): boolean {
  const normCandidate = path.resolve(candidate);
  const normParent = path.resolve(parent);
  return (
    normCandidate === normParent ||
    normCandidate.startsWith(normParent + path.sep)
  );
}

function resolveCanonicalPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = abs;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  try {
    const realExisting = fs.realpathSync(cursor);
    return path.resolve(realExisting, ...missingSegments);
  } catch {
    return abs;
  }
}

/**
 * Ensures the configured local storage root never overlaps web-accessible
 * directories (public, dist, build, src), the project root, or filesystem root.
 */
export function assertPrivateStorageDir(
  candidateDir: string,
  workspaceRoot: string = process.cwd()
): string {
  if (typeof candidateDir !== 'string' || !candidateDir.trim()) {
    throw new IdentityStorageError(
      'UNSAFE_STORAGE_DIR',
      'Identity storage directory cannot be empty.'
    );
  }

  const resolvedRoot = path.resolve(candidateDir);
  const fsRoot = path.parse(resolvedRoot).root;
  const resolvedWorkspace = path.resolve(workspaceRoot);
  const canonicalCandidate = resolveCanonicalPath(resolvedRoot);
  const canonicalWorkspace = resolveCanonicalPath(resolvedWorkspace);

  if (resolvedRoot === fsRoot || resolvedRoot === resolvedWorkspace) {
    throw new IdentityStorageError(
      'UNSAFE_STORAGE_DIR',
      'Identity storage directory must be a dedicated private subdirectory.'
    );
  }

  for (const forbidden of FORBIDDEN_PUBLIC_DIR_NAMES) {
    const forbiddenAbs = path.join(resolvedWorkspace, forbidden);
    const forbiddenCanonical = path.join(canonicalWorkspace, forbidden);
    if (
      isSameOrSubPath(resolvedRoot, forbiddenAbs) ||
      isSameOrSubPath(canonicalCandidate, forbiddenCanonical)
    ) {
      throw new IdentityStorageError(
        'UNSAFE_STORAGE_DIR',
        'Identity storage directory must remain outside web-accessible directories.'
      );
    }
  }

  return resolvedRoot;
}

export interface LocalEncryptedStorageHooks {
  beforeRename?: (tempFilePath: string, finalFilePath: string) => void;
}

export interface LocalEncryptedIdentityStorageOptions {
  baseDir?: string;
  workspaceRoot?: string;
  encryptionKey?: Buffer;
  env?: NodeJS.ProcessEnv;
  hooks?: LocalEncryptedStorageHooks;
}

/**
 * Option A private local encrypted identity document store.
 * - Stores AES-256-GCM encrypted files outside public/dist/build/src
 * - Uses random opaque storage keys (never original filenames)
 * - Writes atomically via temp file + fsync + rename with failure cleanup
 * - Refuses symlinks and out-of-root traversal
 * - Never returns raw filesystem paths in results or error messages
 */
export class LocalEncryptedIdentityStorage implements IdentityDocumentStorageAdapter {
  private readonly baseDir: string;
  private readonly encryptionKey: Buffer;
  private readonly hooks?: LocalEncryptedStorageHooks;

  constructor(options: LocalEncryptedIdentityStorageOptions = {}) {
    const env = options.env ?? process.env;
    const workspaceRoot = options.workspaceRoot ?? process.cwd();
    const rawDir =
      options.baseDir ?? resolveDefaultIdentityStorageDir(workspaceRoot, env);

    this.baseDir = assertPrivateStorageDir(rawDir, workspaceRoot);
    this.encryptionKey = options.encryptionKey
      ? parseIdentityEncryptionKey(options.encryptionKey.toString('hex'))
      : loadIdentityEncryptionKeyFromEnv(env);
    this.hooks = options.hooks;
  }

  /**
   * Internal-only path resolver with strict key validation and trailing-separator
   * containment check. Never expose this path to HTTP responses or clients.
   */
  private resolveObjectPath(storageKey: string): string {
    assertValidStorageKey(storageKey);
    const shard = storageKey.slice(4, 6);
    const candidate = path.resolve(this.baseDir, shard, `${storageKey}.enc`);
    if (!candidate.startsWith(this.baseDir + path.sep)) {
      throw new IdentityStorageError(
        'INVALID_STORAGE_KEY',
        'Resolved identity storage path escapes the private root.'
      );
    }
    return candidate;
  }

  private assertNotSymlink(filePath: string): fs.Stats {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new IdentityStorageError(
        'INVALID_STORAGE_KEY',
        'Identity storage object must be a regular file.'
      );
    }
    const realFile = fs.realpathSync(filePath);
    const realBase = fs.realpathSync(this.baseDir);
    if (!realFile.startsWith(realBase + path.sep)) {
      throw new IdentityStorageError(
        'UNSAFE_STORAGE_DIR',
        'Identity storage object resolves outside the private root.'
      );
    }
    return stat;
  }

  private safeUnlink(targetPath: string): void {
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // Best-effort cleanup; preserve original error.
    }
  }

  async putEncrypted(params: {
    plaintext: Buffer;
    storageKey?: string;
    now?: Date;
  }): Promise<StoredIdentityObject> {
    const storageKey = params.storageKey ?? generateIdentityStorageKey();
    assertValidStorageKey(storageKey);

    if (!Buffer.isBuffer(params.plaintext) || params.plaintext.length === 0) {
      throw new IdentityStorageError('EMPTY_FILE', 'Cannot store an empty identity file.');
    }

    const sha256Checksum = computeSha256Hex(params.plaintext);
    const encryptedEnvelope = encryptIdentityPayload(
      params.plaintext,
      this.encryptionKey,
      storageKey
    );

    const finalPath = this.resolveObjectPath(storageKey);
    const shardDir = path.dirname(finalPath);
    const tempPath = path.resolve(
      shardDir,
      `.${storageKey}.tmp-${crypto.randomBytes(8).toString('hex')}`
    );

    if (!tempPath.startsWith(this.baseDir + path.sep)) {
      throw new IdentityStorageError(
        'UNSAFE_STORAGE_DIR',
        'Temporary write path escapes the private root.'
      );
    }

    let fd: number | null = null;
    try {
      fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(shardDir, { recursive: true, mode: 0o700 });

      fd = fs.openSync(tempPath, 'wx', 0o600);
      fs.writeFileSync(fd, encryptedEnvelope);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;

      if (this.hooks?.beforeRename) {
        this.hooks.beforeRename(tempPath, finalPath);
      }

      fs.renameSync(tempPath, finalPath);
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error during rollback
        }
      }
      this.safeUnlink(tempPath);
      if (err instanceof IdentityStorageError) {
        throw err;
      }
      throw new IdentityStorageError(
        'STORAGE_IO_ERROR',
        'Failed to store encrypted identity document.'
      );
    }

    return {
      storageKey,
      byteSize: params.plaintext.byteLength,
      sha256Checksum,
      encrypted: true,
      createdAt: (params.now ?? new Date()).toISOString()
    };
  }

  async getDecrypted(storageKey: string): Promise<Buffer> {
    const filePath = this.resolveObjectPath(storageKey);

    let ciphertext: Buffer;
    try {
      this.assertNotSymlink(filePath);
      ciphertext = fs.readFileSync(filePath);
    } catch (err: unknown) {
      if (err instanceof IdentityStorageError) {
        throw err;
      }
      const errno = (err as NodeJS.ErrnoException)?.code;
      if (errno === 'ENOENT') {
        throw new IdentityStorageError('FILE_NOT_FOUND', 'Identity document was not found.');
      }
      throw new IdentityStorageError(
        'STORAGE_IO_ERROR',
        'Failed to read encrypted identity document.'
      );
    }

    return decryptIdentityPayload(ciphertext, this.encryptionKey, storageKey);
  }

  async deleteObject(storageKey: string): Promise<{ deleted: boolean }> {
    const filePath = this.resolveObjectPath(storageKey);

    try {
      if (!fs.existsSync(filePath)) {
        return { deleted: false };
      }
      this.assertNotSymlink(filePath);
      fs.unlinkSync(filePath);
      return { deleted: true };
    } catch (err: unknown) {
      if (err instanceof IdentityStorageError) {
        throw err;
      }
      const errno = (err as NodeJS.ErrnoException)?.code;
      if (errno === 'ENOENT') {
        return { deleted: false };
      }
      throw new IdentityStorageError(
        'STORAGE_IO_ERROR',
        'Failed to delete identity document.'
      );
    }
  }

  async getObjectMetadata(storageKey: string): Promise<IdentityObjectMetadata> {
    const filePath = this.resolveObjectPath(storageKey);

    try {
      if (!fs.existsSync(filePath)) {
        return {
          storageKey,
          exists: false,
          encryptedByteSize: null,
          updatedAt: null
        };
      }
      const stat = this.assertNotSymlink(filePath);
      return {
        storageKey,
        exists: true,
        encryptedByteSize: stat.size,
        updatedAt: stat.mtime.toISOString()
      };
    } catch (err: unknown) {
      if (err instanceof IdentityStorageError) {
        throw err;
      }
      const errno = (err as NodeJS.ErrnoException)?.code;
      if (errno === 'ENOENT') {
        return {
          storageKey,
          exists: false,
          encryptedByteSize: null,
          updatedAt: null
        };
      }
      throw new IdentityStorageError(
        'STORAGE_IO_ERROR',
        'Failed to inspect identity document metadata.'
      );
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const meta = await this.getObjectMetadata(storageKey);
    return meta.exists;
  }
}

export function createLocalEncryptedIdentityStorage(
  options: LocalEncryptedIdentityStorageOptions = {}
): LocalEncryptedIdentityStorage {
  return new LocalEncryptedIdentityStorage(options);
}

export interface IdentityStorageDeletionAdapter {
  deleteObject(storageKey: string): Promise<{ deleted: boolean }>;
}

/**
 * Safely deletes an encrypted local identity object using the same root confinement,
 * key validation, and symlink checks as LocalEncryptedIdentityStorage, without needing
 * the encryption key to unlink an already-stored file during account deletion.
 */
export function deleteLocalIdentityObject(
  storageKey: string,
  options: Pick<LocalEncryptedIdentityStorageOptions, 'baseDir' | 'workspaceRoot' | 'env'> = {}
): { deleted: boolean } {
  const env = options.env ?? process.env;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const rawDir = options.baseDir ?? resolveDefaultIdentityStorageDir(workspaceRoot, env);
  const baseDir = assertPrivateStorageDir(rawDir, workspaceRoot);

  assertValidStorageKey(storageKey);
  const shard = storageKey.slice(4, 6);
  const filePath = path.resolve(baseDir, shard, `${storageKey}.enc`);
  if (!filePath.startsWith(baseDir + path.sep)) {
    throw new IdentityStorageError(
      'INVALID_STORAGE_KEY',
      'Resolved identity storage path escapes the private root.'
    );
  }

  const canonicalRoot = resolveCanonicalPath(baseDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { deleted: false };
    }
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new IdentityStorageError(
        'INVALID_STORAGE_KEY',
        'Symlink or non-regular file rejected in identity storage.'
      );
    }
    const realFile = fs.realpathSync(filePath);
    if (!realFile.startsWith(canonicalRoot + path.sep)) {
      throw new IdentityStorageError(
        'INVALID_STORAGE_KEY',
        'Identity storage file escapes the private root.'
      );
    }
    fs.unlinkSync(filePath);
    return { deleted: true };
  } catch (err: unknown) {
    if (err instanceof IdentityStorageError) {
      throw err;
    }
    const errno = (err as NodeJS.ErrnoException)?.code;
    if (errno === 'ENOENT') {
      return { deleted: false };
    }
    throw new IdentityStorageError(
      'STORAGE_IO_ERROR',
      'Failed to delete identity document.'
    );
  }
}

// =============================================================================
// Database metadata helpers (existing `identity_documents` table — no blob data)
// =============================================================================

export interface IdentityDocumentMetadataRow {
  id: string;
  verification_id: string;
  user_id: string;
  kind: IdentityDocumentKind;
  storage_key: string;
  mime_type: IdentityDocumentMimeType;
  byte_size: number;
  sha256_checksum: string;
  encrypted: number;
  created_at: string;
}

export function mapIdentityDocumentRow(
  row: IdentityDocumentMetadataRow
): IdentityDocument {
  return {
    id: row.id,
    verificationId: row.verification_id,
    userId: row.user_id,
    kind: row.kind,
    storageKey: row.storage_key,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    sha256Checksum: row.sha256_checksum,
    encrypted: row.encrypted === 1,
    createdAt: row.created_at
  };
}

export function recordIdentityDocumentMetadata(
  db: Database,
  params: {
    id?: string;
    verificationId: string;
    userId: string;
    kind: IdentityDocumentKind;
    storageKey: string;
    mimeType: IdentityDocumentMimeType;
    byteSize: number;
    sha256Checksum: string;
    encrypted: boolean;
    createdAt?: string;
  }
): IdentityDocument {
  assertValidStorageKey(params.storageKey);
  if (!IDENTITY_ALLOWED_KINDS.includes(params.kind)) {
    throw new IdentityStorageError('UNSUPPORTED_FORMAT', 'Invalid identity document kind.');
  }
  if (!IDENTITY_ALLOWED_MIME_TYPES.includes(params.mimeType)) {
    throw new IdentityStorageError('UNSUPPORTED_FORMAT', 'Invalid identity document MIME type.');
  }
  if (!Number.isInteger(params.byteSize) || params.byteSize <= 0) {
    throw new IdentityStorageError('INVALID_FILE', 'Invalid identity document byte size.');
  }
  if (!HEX_64_PATTERN.test(params.sha256Checksum)) {
    throw new IdentityStorageError('INVALID_FILE', 'Invalid SHA-256 checksum format.');
  }

  const id = params.id ?? `idoc_${crypto.randomBytes(12).toString('hex')}`;
  const createdAt = params.createdAt ?? new Date().toISOString();

  runStmt(
    db,
    `INSERT INTO identity_documents (
      id, verification_id, user_id, kind, storage_key, mime_type,
      byte_size, sha256_checksum, encrypted, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.verificationId,
      params.userId,
      params.kind,
      params.storageKey,
      params.mimeType,
      params.byteSize,
      params.sha256Checksum,
      params.encrypted ? 1 : 0,
      createdAt
    ]
  );

  return {
    id,
    verificationId: params.verificationId,
    userId: params.userId,
    kind: params.kind,
    storageKey: params.storageKey,
    mimeType: params.mimeType,
    byteSize: params.byteSize,
    sha256Checksum: params.sha256Checksum,
    encrypted: params.encrypted,
    createdAt
  };
}

export function getIdentityDocumentMetadataByKey(
  db: Database,
  storageKey: string
): IdentityDocument | null {
  assertValidStorageKey(storageKey);
  const row = queryOne<IdentityDocumentMetadataRow>(
    db,
    `SELECT * FROM identity_documents WHERE storage_key = ?`,
    [storageKey]
  );
  return row ? mapIdentityDocumentRow(row) : null;
}

export function deleteIdentityDocumentMetadata(
  db: Database,
  storageKey: string
): void {
  assertValidStorageKey(storageKey);
  runStmt(db, `DELETE FROM identity_documents WHERE storage_key = ?`, [storageKey]);
}

/**
 * Validates the uploaded image, writes the encrypted file to private storage,
 * and records metadata in `identity_documents`. Automatically deletes the stored
 * encrypted file if recording metadata in SQLite fails.
 *
 * NOTE: This is a low-level storage helper only — it does not implement any
 * identity submission workflow, HTTP endpoint, or verification approval logic.
 */
export async function storeIdentityDocumentWithMetadata(params: {
  db: Database;
  storage: IdentityDocumentStorageAdapter;
  upload: IdentityImageValidationInput;
  verificationId: string;
  userId: string;
  kind: IdentityDocumentKind;
  now?: Date;
}): Promise<{
  metadata: IdentityDocument;
  imageInfo: Omit<ValidatedIdentityImage, 'buffer'>;
}> {
  const validated = await validateIdentityImage(params.upload);
  const stored = await params.storage.putEncrypted({
    plaintext: validated.buffer,
    now: params.now
  });

  try {
    const metadata = recordIdentityDocumentMetadata(params.db, {
      verificationId: params.verificationId,
      userId: params.userId,
      kind: params.kind,
      storageKey: stored.storageKey,
      mimeType: validated.detectedMimeType,
      byteSize: stored.byteSize,
      sha256Checksum: stored.sha256Checksum,
      encrypted: stored.encrypted,
      createdAt: stored.createdAt
    });

    return {
      metadata,
      imageInfo: {
        detectedMimeType: validated.detectedMimeType,
        byteSize: validated.byteSize,
        sha256Checksum: validated.sha256Checksum,
        width: validated.width,
        height: validated.height,
        meanBrightness: validated.meanBrightness,
        contrastStdDev: validated.contrastStdDev
      }
    };
  } catch (err) {
    // Roll back orphaned encrypted file if metadata persistence fails.
    try {
      await params.storage.deleteObject(stored.storageKey);
    } catch {
      // Preserve original DB error while preventing crash during rollback.
    }
    throw err;
  }
}

// =============================================================================
// Extension points for future paid KYC / verification providers (no runtime calls)
// =============================================================================

export type IdentityVerificationProviderKind =
  | 'MANUAL_INTERNAL'
  | 'EXTERNAL_KYC_PROVIDER';

export interface IdentityFaceMatchResult {
  provider: string;
  matched: boolean;
  confidenceScore: number | null;
  referenceId: string;
  checkedAt: string;
}

export interface IdentityLivenessResult {
  provider: string;
  isLive: boolean;
  confidenceScore: number | null;
  referenceId: string;
  checkedAt: string;
}

export interface IdentityDuplicateFaceResult {
  provider: string;
  isDuplicate: boolean;
  matchedVerificationId: string | null;
  referenceId: string;
  checkedAt: string;
}

export interface IdentityDocumentAuthenticityResult {
  provider: string;
  isAuthentic: boolean;
  confidenceScore: number | null;
  referenceId: string;
  checkedAt: string;
}

/**
 * Future extension point ONLY — no paid KYC provider is integrated or simulated.
 * Never instantiate mock implementations that report fake verification success.
 */
export interface ExternalIdentityVerificationProvider {
  readonly providerName: string;
  readonly kind: IdentityVerificationProviderKind;
  matchFace?(params: {
    documentImage: Buffer;
    selfieImage: Buffer;
    documentType: IdentityDocumentType;
  }): Promise<IdentityFaceMatchResult>;
  detectDuplicateFace?(params: {
    selfieImage: Buffer;
    verificationId: string;
  }): Promise<IdentityDuplicateFaceResult>;
  checkLiveness?(params: { selfieImage: Buffer }): Promise<IdentityLivenessResult>;
  verifyDocumentAuthenticity?(params: {
    frontOrDataPage: Buffer;
    backImage?: Buffer;
    documentType: IdentityDocumentType;
    documentCountry: string;
  }): Promise<IdentityDocumentAuthenticityResult>;
}
