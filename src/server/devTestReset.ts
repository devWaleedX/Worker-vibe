import crypto from 'node:crypto';
import type { Database } from 'sql.js';
import { queryAll, queryOne, runStmt } from './db.ts';
import {
  countOrphanedRetainedRegistryRecords,
  deleteUserIdentityDatabaseRecordsTx,
  getUserIdentityDependentCounts,
  pruneOrphanedRetainedRegistryRecordsTx
} from './identityAccountCleanup.ts';
import type { UserRole } from '../shared/types.ts';

export const DEV_RESET_CONFIRMATION_PHRASE = 'DELETE ALL TEST ACCOUNTS';
export const DEV_RESET_CSRF_HEADER = 'x-requested-with';
export const DEV_RESET_CSRF_HEADER_VALUE = 'WorkerVibes-DevTestReset';
export const DEV_RESET_KEY_HEADER = 'x-dev-reset-key';
export const DEV_RESET_SECRET_MIN_LENGTH = 12;

const SEEDED_PROTECTED_IDS = new Set([
  'usr_applicant_1',
  'usr_applicant_2',
  'usr_company_1',
  'usr_company_2',
  'usr_admin_1',
  'usr_superadmin_1'
]);

const RUNTIME_USER_UUID_RE =
  /^usr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ordered child tables explicitly cleared before deleting from users.
export const DEPENDENT_USER_TABLES = [
  'applications',
  'project_proposals',
  'saved_opportunities',
  'recently_viewed',
  'recommendations',
  'external_clicks',
  'notifications',
  'email_verifications',
  'phone_verifications',
  'password_resets',
  'cv_versions',
  'education',
  'experiences',
  'certifications',
  'languages',
  'user_skills',
  'user_preferences',
  'user_profiles'
] as const;

export interface DevResetCaller {
  id: string;
  email: string;
  role: UserRole;
  authType: 'dev_reset_secret';
}

export interface DevTestAccountPreview {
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

export interface DevExcludedAccountPreview {
  id: string;
  email: string;
  role: string;
  reason: string;
}

export interface DevTestAccountsReport {
  devMode: true;
  allowlistConfigured: boolean;
  confirmationPhrase: string;
  eligibleAccounts: DevTestAccountPreview[];
  excludedAccounts: DevExcludedAccountPreview[];
  orphanedRetainedRegistryCount?: number;
}

export interface DevDeleteAllSuccess {
  ok: true;
  deletedAccounts: Array<{ id: string; email: string }>;
  deletedCounts: Record<string, number>;
  totalRowsDeleted: number;
  deletedSelf: boolean;
  queuedStorageKeys: string[];
  prunedOrphanedRegistryRows: number;
}

export interface DevDeleteAllError {
  ok: false;
  status: number;
  code: string;
  error: string;
}

/**
 * Strictly fails closed in production and when NODE_ENV is undefined.
 */
export function isDevBulkResetEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'production') return false;
  if (env.DEV_TEST_RESET_ENABLED === 'false') return false;
  return env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
}

export function parseAllowlistedTestEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env.DEV_TEST_ACCOUNT_EMAILS || '';
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 3 && entry.includes('@'))
  );
}

export function verifyDevResetSecret(
  providedKey: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): { ok: true } | { ok: false; status: 401 | 503; error: string } {
  const configuredSecret = (env.DEV_TEST_RESET_SECRET || '').trim();
  if (configuredSecret.length < DEV_RESET_SECRET_MIN_LENGTH) {
    return {
      ok: false,
      status: 503,
      error: `Set DEV_TEST_RESET_SECRET (at least ${DEV_RESET_SECRET_MIN_LENGTH} characters) in your local .env and restart the dev server to use this utility.`
    };
  }
  const candidate = (providedKey || '').trim();
  if (!candidate) {
    return {
      ok: false,
      status: 401,
      error: 'Enter your local DEV_TEST_RESET_SECRET key to unlock test account management.'
    };
  }
  const expectedDigest = crypto.createHash('sha256').update(configuredSecret, 'utf8').digest();
  const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  if (!crypto.timingSafeEqual(expectedDigest, candidateDigest)) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid local development reset key.'
    };
  }
  return { ok: true };
}

function getBackfillTimestampMs(db: Database): number | null {
  const meta = queryOne<{ applied_at: string }>(
    db,
    `SELECT applied_at FROM schema_meta WHERE meta_key = 'worker_verification_v1_backfilled_at'`
  );
  if (!meta?.applied_at) return null;
  const parsed = Date.parse(String(meta.applied_at));
  return Number.isFinite(parsed) ? parsed : null;
}

function getDependentCountsForUser(
  db: Database,
  userId: string
): { counts: Record<string, number>; total: number } {
  const counts: Record<string, number> = {};
  let total = 0;

  const docCount = Number(
    queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n
       FROM application_documents
       WHERE application_id IN (SELECT id FROM applications WHERE user_id = ?)`,
      [userId]
    )?.n || 0
  );
  if (docCount > 0) {
    counts.application_documents = docCount;
    total += docCount;
  }

  for (const table of DEPENDENT_USER_TABLES) {
    const n = Number(
      queryOne<{ n: number }>(
        db,
        `SELECT COUNT(*) AS n FROM "${table}" WHERE user_id = ?`,
        [userId]
      )?.n || 0
    );
    if (n > 0) {
      counts[table] = n;
      total += n;
    }
  }

  const identityCounts = getUserIdentityDependentCounts(db, userId);
  for (const [table, count] of Object.entries(identityCounts)) {
    counts[table] = count;
    total += count;
  }

  return { counts, total };
}

function checkStructuralEligibility(
  db: Database,
  row: Record<string, unknown>,
  backfillMs: number | null
): { ok: true; evidence: string[] } | { ok: false; reason: string } {
  const id = String(row.id);
  const role = String(row.role);
  const isLegacy = Number(row.is_legacy_account) !== 0;
  const createdAtMs = Date.parse(String(row.created_at || ''));

  if (role !== 'USER') {
    return { ok: false, reason: `Protected non-worker role (${role}).` };
  }
  if (SEEDED_PROTECTED_IDS.has(id)) {
    return { ok: false, reason: 'Protected seeded account ID.' };
  }
  if (isLegacy) {
    return { ok: false, reason: 'Protected legacy account.' };
  }
  if (!RUNTIME_USER_UUID_RE.test(id)) {
    return { ok: false, reason: 'Account ID is not a runtime worker UUID.' };
  }
  if (backfillMs === null || !Number.isFinite(createdAtMs) || createdAtMs <= backfillMs) {
    return { ok: false, reason: 'Account was not created after the seeded/backfill baseline.' };
  }

  if (Number(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM company_members WHERE user_id = ?`, [id])?.n || 0) > 0) {
    return { ok: false, reason: 'Account is linked to a company workspace.' };
  }
  if (Number(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM admin_roles WHERE user_id = ?`, [id])?.n || 0) > 0) {
    return { ok: false, reason: 'Account holds admin role permissions.' };
  }
  if (Number(queryOne<{ n: number }>(db, `SELECT COUNT(*) AS n FROM audit_logs WHERE actor_id = ?`, [id])?.n || 0) > 0) {
    return { ok: false, reason: 'Account is referenced by governance audit logs.' };
  }

  const evCount = Number(
    queryOne<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM email_verifications WHERE user_id = ?`,
      [id]
    )?.n || 0
  );
  if (evCount < 1) {
    return {
      ok: false,
      reason: 'Missing Phase 2 email verification provenance; ownership cannot be confirmed.'
    };
  }

  return {
    ok: true,
    evidence: [
      'Worker role (USER)',
      'Non-legacy & non-seeded ID',
      'Runtime UUID account ID',
      'Created after backfill baseline',
      `${evCount} email verification record${evCount === 1 ? '' : 's'}`,
      'No company, admin, or audit-log links'
    ]
  };
}

/**
 * Classifies testing Worker accounts strictly using multi-signal structural checks
 * plus explicit DEV_TEST_ACCOUNT_EMAILS ownership authorization.
 */
export function inspectDevTestAccounts(
  db: Database,
  _caller: DevResetCaller,
  env: NodeJS.ProcessEnv = process.env
): DevTestAccountsReport {
  const allowlist = parseAllowlistedTestEmails(env);
  const backfillMs = getBackfillTimestampMs(db);

  const rows = queryAll<Record<string, unknown>>(
    db,
    `SELECT id, email, full_name, role, country, email_verified, phone_verified,
            is_legacy_account, onboarding_status, created_at
     FROM users
     WHERE role = 'USER'
     ORDER BY created_at DESC`
  );

  const eligibleAccounts: DevTestAccountPreview[] = [];
  const excludedAccounts: DevExcludedAccountPreview[] = [];

  for (const row of rows) {
    const id = String(row.id);
    const email = String(row.email).trim().toLowerCase();
    const role = String(row.role);

    const structural = checkStructuralEligibility(db, row, backfillMs);
    if (!structural.ok) {
      excludedAccounts.push({ id, email, role, reason: structural.reason });
      continue;
    }

    if (!allowlist.has(email)) {
      excludedAccounts.push({
        id,
        email,
        role,
        reason:
          allowlist.size === 0
            ? 'DEV_TEST_ACCOUNT_EMAILS is not configured in local .env; ownership not authorized.'
            : 'Email is not listed in DEV_TEST_ACCOUNT_EMAILS; ownership uncertain.'
      });
      continue;
    }

    const deps = getDependentCountsForUser(db, id);
    eligibleAccounts.push({
      id,
      email,
      fullName: String(row.full_name || ''),
      country: String(row.country || ''),
      createdAt: String(row.created_at || ''),
      emailVerified: Boolean(row.email_verified),
      phoneVerified: Boolean(row.phone_verified),
      onboardingStatus: String(row.onboarding_status || ''),
      ownershipProof: 'DEV_OWNER_KEY_ALLOWLISTED',
      evidence: [
        ...structural.evidence,
        'Authorized with DEV_TEST_RESET_SECRET and listed in DEV_TEST_ACCOUNT_EMAILS'
      ],
      dependentCounts: deps.counts,
      totalDependentRows: deps.total
    });
  }

  return {
    devMode: true,
    allowlistConfigured: allowlist.size > 0,
    confirmationPhrase: DEV_RESET_CONFIRMATION_PHRASE,
    eligibleAccounts,
    excludedAccounts,
    orphanedRetainedRegistryCount: countOrphanedRetainedRegistryRecords(db)
  };
}

/**
 * Atomically deletes ALL confirmed eligible testing Worker accounts matching the preview IDs
 * inside a single SQLite transaction with foreign keys enabled. Rolls back completely on any error.
 */
export function deleteAllConfirmedTestAccounts(
  db: Database,
  caller: DevResetCaller,
  requestedAccountIds: string[],
  env: NodeJS.ProcessEnv = process.env,
  persistFn?: () => void,
  beforeUserDeleteHook?: (targetId: string) => void
): DevDeleteAllSuccess | DevDeleteAllError {
  if (!isDevBulkResetEnabled(env)) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Not found.'
    };
  }

  const uniqueIds = [...new Set(requestedAccountIds.map((id) => id.trim()))].filter(Boolean);
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'NO_ACCOUNTS_SELECTED',
      error: 'No eligible test accounts were provided for deletion.'
    };
  }

  class ResetRollbackError extends Error {
    public readonly result: DevDeleteAllError;
    constructor(result: DevDeleteAllError) {
      super(result.error);
      this.result = result;
    }
  }

  db.run('PRAGMA foreign_keys = ON;');
  try {
    db.run('BEGIN TRANSACTION;');
    try {
      const report = inspectDevTestAccounts(db, caller, env);
      const eligibleById = new Map(report.eligibleAccounts.map((acct) => [acct.id, acct]));

      const targets: DevTestAccountPreview[] = [];
      for (const reqId of uniqueIds) {
        const eligible = eligibleById.get(reqId);
        if (!eligible) {
          throw new ResetRollbackError({
            ok: false,
            status: 409,
            code: 'ACCOUNT_NOT_ELIGIBLE',
            error: `Account ${reqId} is not eligible for deletion. Transaction rolled back; no accounts were deleted.`
          });
        }
        targets.push(eligible);
      }

      const deletedCounts: Record<string, number> = {};
      const queuedStorageKeysSet = new Set<string>();
      let totalRowsDeleted = 0;
      const nowIso = new Date().toISOString();

      for (const target of targets) {
        const identityCleanup = deleteUserIdentityDatabaseRecordsTx(db, target.id, nowIso, {
          retainRegistryAfterDeletion: false
        });
        for (const key of identityCleanup.storageKeys) {
          queuedStorageKeysSet.add(key);
        }
        for (const [table, count] of Object.entries(identityCleanup.deletedCounts)) {
          deletedCounts[table] = (deletedCounts[table] || 0) + count;
        }
        totalRowsDeleted += identityCleanup.totalRowsDeleted;

        runStmt(
          db,
          `DELETE FROM application_documents
           WHERE application_id IN (SELECT id FROM applications WHERE user_id = ?)`,
          [target.id]
        );
        const docDeleted = db.getRowsModified();
        if (docDeleted > 0) {
          deletedCounts.application_documents = (deletedCounts.application_documents || 0) + docDeleted;
          totalRowsDeleted += docDeleted;
        }

        for (const table of DEPENDENT_USER_TABLES) {
          runStmt(db, `DELETE FROM "${table}" WHERE user_id = ?`, [target.id]);
          const count = db.getRowsModified();
          if (count > 0) {
            deletedCounts[table] = (deletedCounts[table] || 0) + count;
            totalRowsDeleted += count;
          }
        }

        if (beforeUserDeleteHook) {
          beforeUserDeleteHook(target.id);
        }

        runStmt(
          db,
          `DELETE FROM users
           WHERE id = ?
             AND LOWER(email) = LOWER(?)
             AND role = 'USER'
             AND is_legacy_account = 0`,
          [target.id, target.email]
        );
        if (db.getRowsModified() !== 1) {
          throw new ResetRollbackError({
            ok: false,
            status: 409,
            code: 'DELETE_GUARD_FAILED',
            error: `Safety guard stopped deletion for ${target.id}. Transaction rolled back.`
          });
        }
        deletedCounts.users = (deletedCounts.users || 0) + 1;
        totalRowsDeleted += 1;
      }

      // Dev-only: also clear stale orphaned RETAINED_AFTER_DELETION registry entries
      // left by previously deleted test accounts so CNICs can be reused in local dev testing.
      const prunedOrphanedRegistryRows = pruneOrphanedRetainedRegistryRecordsTx(db);
      if (prunedOrphanedRegistryRows > 0) {
        deletedCounts.identity_document_registry =
          (deletedCounts.identity_document_registry || 0) + prunedOrphanedRegistryRows;
        totalRowsDeleted += prunedOrphanedRegistryRows;
      }

      db.run('COMMIT;');
      if (persistFn) {
        persistFn();
      }

      return {
        ok: true,
        deletedAccounts: targets.map((t) => ({ id: t.id, email: t.email })),
        deletedCounts,
        totalRowsDeleted,
        deletedSelf: targets.some((t) => t.id === caller.id),
        queuedStorageKeys: Array.from(queuedStorageKeysSet),
        prunedOrphanedRegistryRows
      };
    } catch (err) {
      db.run('ROLLBACK;');
      throw err;
    }
  } catch (err) {
    if (err instanceof ResetRollbackError) {
      return err.result;
    }
    throw err;
  }
}
