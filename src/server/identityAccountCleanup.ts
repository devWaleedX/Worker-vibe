import type { Database } from 'sql.js';
import { queryAll, queryOne, runStmt } from './db.ts';
import {
  IdentityStorageError,
  deleteLocalIdentityObject,
  type IdentityStorageDeletionAdapter,
  type LocalEncryptedIdentityStorageOptions
} from './identityStorage.ts';

/**
 * Identity tables cleared child-first inside the account deletion transaction.
 * (identity_document_registry is handled separately to preserve any shared record
 * still referenced by another user.)
 */
export const IDENTITY_USER_DEPENDENT_TABLES = [
  'identity_verification_ocr_diagnostics',
  'identity_verification_checks',
  'identity_verification_history',
  'identity_documents',
  'identity_verifications'
] as const;

export interface IdentityStorageCleanupResult {
  complete: boolean;
  deletedFiles: number;
  failedFiles: number;
  pendingFiles: number;
  skippedReferencedFiles: number;
}

export interface IdentityDbCleanupResult {
  storageKeys: string[];
  deletedCounts: Record<string, number>;
  totalRowsDeleted: number;
}

const SANITIZED_STORAGE_ERROR_CODES = new Set([
  'STORAGE_IO_ERROR',
  'INVALID_STORAGE_KEY',
  'UNSAFE_STORAGE_DIR',
  'INVALID_ENCRYPTION_KEY',
  'DELETE_FAILED'
]);

function sanitizeStorageErrorCode(err: unknown): string {
  if (err instanceof IdentityStorageError && SANITIZED_STORAGE_ERROR_CODES.has(err.code)) {
    return err.code;
  }
  return 'STORAGE_IO_ERROR';
}

export function getDefaultIdentityStorageDeletionAdapter(
  options: Pick<LocalEncryptedIdentityStorageOptions, 'baseDir' | 'workspaceRoot' | 'env'> = {}
): IdentityStorageDeletionAdapter {
  return {
    async deleteObject(storageKey: string) {
      return deleteLocalIdentityObject(storageKey, options);
    }
  };
}

function tableExists(db: Database, tableName: string): boolean {
  const row = queryOne<{ name: string }>(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  );
  return Boolean(row?.name);
}

/**
 * Returns every unique encrypted storage key belonging to a user's identity documents
 * (front/back CNIC, passport data page, driving licence front/back, selfie).
 */
export function collectUserIdentityStorageKeys(db: Database, userId: string): string[] {
  if (!tableExists(db, 'identity_documents')) {
    return [];
  }
  const hasVerif = tableExists(db, 'identity_verifications');
  const rows = hasVerif
    ? queryAll<{ storage_key: string }>(
        db,
        `SELECT DISTINCT storage_key
         FROM identity_documents
         WHERE user_id = ?
            OR verification_id IN (SELECT id FROM identity_verifications WHERE user_id = ?)`,
        [userId, userId]
      )
    : queryAll<{ storage_key: string }>(
        db,
        `SELECT DISTINCT storage_key FROM identity_documents WHERE user_id = ?`,
        [userId]
      );
  return rows
    .map((r) => String(r.storage_key || '').trim())
    .filter((key) => key.length > 0);
}

/**
 * Counts identity verification records owned exclusively by `userId` for deletion previews.
 */
export function getUserIdentityDependentCounts(
  db: Database,
  userId: string
): Record<string, number> {
  const counts: Record<string, number> = {};
  const hasVerif = tableExists(db, 'identity_verifications');

  for (const table of IDENTITY_USER_DEPENDENT_TABLES) {
    if (!tableExists(db, table)) continue;
    const countRow =
      table !== 'identity_verifications' && hasVerif
        ? queryOne<{ n: number }>(
            db,
            `SELECT COUNT(*) AS n
             FROM "${table}"
             WHERE user_id = ?
                OR verification_id IN (SELECT id FROM identity_verifications WHERE user_id = ?)`,
            [userId, userId]
          )
        : queryOne<{ n: number }>(
            db,
            `SELECT COUNT(*) AS n FROM "${table}" WHERE user_id = ?`,
            [userId]
          );
    const n = Number(countRow?.n || 0);
    if (n > 0) {
      counts[table] = n;
    }
  }

  if (tableExists(db, 'identity_document_registry')) {
    const regRow = hasVerif
      ? queryOne<{ n: number }>(
          db,
          `SELECT COUNT(*) AS n
           FROM identity_document_registry r
           WHERE r.owner_user_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM identity_verifications iv
               WHERE iv.document_number_hash = r.document_number_hash
                 AND iv.user_id != ?
             )`,
          [userId, userId]
        )
      : queryOne<{ n: number }>(
          db,
          `SELECT COUNT(*) AS n FROM identity_document_registry WHERE owner_user_id = ?`,
          [userId]
        );
    const regCount = Number(regRow?.n || 0);
    if (regCount > 0) {
      counts.identity_document_registry = regCount;
    }
  }

  return counts;
}

export interface DeleteUserIdentityDbOptions {
  /**
   * When true (default — used by production/self-service account deletion),
   * exclusive `identity_document_registry` entries are left in place so
   * `trg_users_retain_identity_hash` marks them `RETAINED_AFTER_DELETION`
   * with `owner_user_id = NULL` to prevent post-deletion reuse.
   * Only the development-only TEMP reset utility may pass `false`.
   */
  retainRegistryAfterDeletion?: boolean;
}

/**
 * Counts stale `RETAINED_AFTER_DELETION` registry rows that have no owner and
 * are not referenced by any row in `identity_verifications`.
 */
export function countOrphanedRetainedRegistryRecords(db: Database): number {
  if (!tableExists(db, 'identity_document_registry')) {
    return 0;
  }
  const hasVerif = tableExists(db, 'identity_verifications');
  const row = hasVerif
    ? queryOne<{ n: number }>(
        db,
        `SELECT COUNT(*) AS n
         FROM identity_document_registry r
         WHERE r.status = 'RETAINED_AFTER_DELETION'
           AND r.owner_user_id IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM identity_verifications iv
             WHERE iv.document_number_hash = r.document_number_hash
           )`
      )
    : queryOne<{ n: number }>(
        db,
        `SELECT COUNT(*) AS n
         FROM identity_document_registry
         WHERE status = 'RETAINED_AFTER_DELETION'
           AND owner_user_id IS NULL`
      );
  return Number(row?.n || 0);
}

/**
 * Removes stale orphaned `RETAINED_AFTER_DELETION` registry rows left by
 * previously deleted test accounts. MUST only be called from the
 * development-only TEMP reset transaction.
 */
export function pruneOrphanedRetainedRegistryRecordsTx(db: Database): number {
  if (!tableExists(db, 'identity_document_registry')) {
    return 0;
  }
  const hasVerif = tableExists(db, 'identity_verifications');
  if (hasVerif) {
    runStmt(
      db,
      `DELETE FROM identity_document_registry
       WHERE status = 'RETAINED_AFTER_DELETION'
         AND owner_user_id IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM identity_verifications iv
           WHERE iv.document_number_hash = identity_document_registry.document_number_hash
         )`
    );
  } else {
    runStmt(
      db,
      `DELETE FROM identity_document_registry
       WHERE status = 'RETAINED_AFTER_DELETION'
         AND owner_user_id IS NULL`
    );
  }
  return db.getRowsModified();
}

/**
 * Deletes all identity database records owned exclusively by `userId` and queues
 * all associated encrypted storage keys in `pending_identity_storage_deletions`.
 *
 * By default (`retainRegistryAfterDeletion: true`), `identity_document_registry`
 * entries are retained so `trg_users_retain_identity_hash` preserves production
 * duplicate prevention after `DELETE FROM users`.
 * Only the development-only TEMP reset flow passes `retainRegistryAfterDeletion: false`
 * so test accounts can reuse CNICs after reset.
 */
export function deleteUserIdentityDatabaseRecordsTx(
  db: Database,
  userId: string,
  nowIso: string = new Date().toISOString(),
  options: DeleteUserIdentityDbOptions = {}
): IdentityDbCleanupResult {
  const retainRegistry = options.retainRegistryAfterDeletion !== false;
  const storageKeys = collectUserIdentityStorageKeys(db, userId);
  const deletedCounts: Record<string, number> = {};
  let totalRowsDeleted = 0;

  // Queue storage keys atomically inside the DB transaction so crashes or I/O errors
  // never leave silently untracked encrypted files on disk.
  if (storageKeys.length > 0 && tableExists(db, 'pending_identity_storage_deletions')) {
    for (const key of storageKeys) {
      runStmt(
        db,
        `INSERT OR IGNORE INTO pending_identity_storage_deletions (
          storage_key, attempts, last_error_code, created_at, updated_at
        ) VALUES (?, 0, NULL, ?, ?)`,
        [key, nowIso, nowIso]
      );
    }
  }

  const hasVerif = tableExists(db, 'identity_verifications');
  for (const table of IDENTITY_USER_DEPENDENT_TABLES) {
    if (!tableExists(db, table)) continue;
    if (table !== 'identity_verifications' && hasVerif) {
      runStmt(
        db,
        `DELETE FROM "${table}"
         WHERE user_id = ?
            OR verification_id IN (SELECT id FROM identity_verifications WHERE user_id = ?)`,
        [userId, userId]
      );
    } else {
      runStmt(db, `DELETE FROM "${table}" WHERE user_id = ?`, [userId]);
    }
    const count = db.getRowsModified();
    if (count > 0) {
      deletedCounts[table] = count;
      totalRowsDeleted += count;
    }
  }

  // Only remove exclusive registry entries when explicitly opted in by the dev-only reset.
  // In production/self-service deletion, trg_users_retain_identity_hash marks them
  // RETAINED_AFTER_DELETION with owner_user_id = NULL on DELETE FROM users.
  if (!retainRegistry && tableExists(db, 'identity_document_registry')) {
    if (hasVerif) {
      runStmt(
        db,
        `DELETE FROM identity_document_registry
         WHERE owner_user_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM identity_verifications iv
             WHERE iv.document_number_hash = identity_document_registry.document_number_hash
               AND iv.user_id != ?
           )`,
        [userId, userId]
      );
      const regDeleted = db.getRowsModified();
      if (regDeleted > 0) {
        deletedCounts.identity_document_registry = regDeleted;
        totalRowsDeleted += regDeleted;
      }

      runStmt(
        db,
        `UPDATE identity_document_registry
         SET owner_user_id = (
           SELECT iv.user_id
           FROM identity_verifications iv
           WHERE iv.document_number_hash = identity_document_registry.document_number_hash
             AND iv.user_id != ?
           LIMIT 1
         )
         WHERE owner_user_id = ?
           AND EXISTS (
             SELECT 1 FROM identity_verifications iv
             WHERE iv.document_number_hash = identity_document_registry.document_number_hash
               AND iv.user_id != ?
           )`,
        [userId, userId, userId]
      );
    } else {
      runStmt(
        db,
        `DELETE FROM identity_document_registry WHERE owner_user_id = ?`,
        [userId]
      );
      const regDeleted = db.getRowsModified();
      if (regDeleted > 0) {
        deletedCounts.identity_document_registry = regDeleted;
        totalRowsDeleted += regDeleted;
      }
    }
  }

  return {
    storageKeys,
    deletedCounts,
    totalRowsDeleted
  };
}

/**
 * Attempts deletion of all queued encrypted identity document storage keys (including
 * retries from any earlier failed cleanup). Never deletes a key still referenced by
 * another row in `identity_documents`, never logs PII or raw paths, and retains failed
 * keys in `pending_identity_storage_deletions` for safe future retry.
 */
export async function drainPendingIdentityStorageDeletions(
  db: Database,
  storage: IdentityStorageDeletionAdapter,
  options: {
    extraKeys?: readonly string[];
    persistFn?: () => void;
    now?: () => Date;
  } = {}
): Promise<IdentityStorageCleanupResult> {
  const nowIso = (options.now ? options.now() : new Date()).toISOString();
  const hasQueueTable = tableExists(db, 'pending_identity_storage_deletions');
  const hasDocsTable = tableExists(db, 'identity_documents');

  const queuedKeys = hasQueueTable
    ? queryAll<{ storage_key: string }>(
        db,
        `SELECT storage_key FROM pending_identity_storage_deletions ORDER BY created_at ASC`
      ).map((r) => String(r.storage_key))
    : [];

  const uniqueKeys = Array.from(
    new Set([...queuedKeys, ...(options.extraKeys ?? [])].map((k) => k.trim()).filter(Boolean))
  );

  let deletedFiles = 0;
  let failedFiles = 0;
  let skippedReferencedFiles = 0;
  let queueMutated = false;

  for (const key of uniqueKeys) {
    // Safety guard: never unlink a file still referenced by any active user's metadata.
    if (hasDocsTable) {
      const stillReferenced = queryOne<{ id: string }>(
        db,
        `SELECT id FROM identity_documents WHERE storage_key = ? LIMIT 1`,
        [key]
      );
      if (stillReferenced) {
        skippedReferencedFiles += 1;
        if (hasQueueTable) {
          runStmt(
            db,
            `DELETE FROM pending_identity_storage_deletions WHERE storage_key = ?`,
            [key]
          );
          if (db.getRowsModified() > 0) queueMutated = true;
        }
        continue;
      }
    }

    try {
      const res = await storage.deleteObject(key);
      if (res.deleted) {
        deletedFiles += 1;
      }
      if (hasQueueTable) {
        runStmt(
          db,
          `DELETE FROM pending_identity_storage_deletions WHERE storage_key = ?`,
          [key]
        );
        if (db.getRowsModified() > 0) queueMutated = true;
      }
    } catch (err) {
      failedFiles += 1;
      const errCode = sanitizeStorageErrorCode(err);
      if (hasQueueTable) {
        runStmt(
          db,
          `INSERT INTO pending_identity_storage_deletions (
             storage_key, attempts, last_error_code, created_at, updated_at
           ) VALUES (?, 1, ?, ?, ?)
           ON CONFLICT(storage_key) DO UPDATE SET
             attempts = attempts + 1,
             last_error_code = excluded.last_error_code,
             updated_at = excluded.updated_at`,
          [key, errCode, nowIso, nowIso]
        );
        queueMutated = true;
      }
    }
  }

  if (queueMutated && options.persistFn) {
    options.persistFn();
  }

  const pendingFiles = hasQueueTable
    ? Number(
        queryOne<{ n: number }>(
          db,
          `SELECT COUNT(*) AS n FROM pending_identity_storage_deletions`
        )?.n || 0
      )
    : failedFiles;

  return {
    complete: failedFiles === 0 && pendingFiles === 0,
    deletedFiles,
    failedFiles,
    pendingFiles,
    skippedReferencedFiles
  };
}

/**
 * Convenience alias for explicitly retrying previously failed encrypted file cleanups.
 */
export const retryPendingIdentityStorageDeletions = drainPendingIdentityStorageDeletions;
