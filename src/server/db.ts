import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import initSqlJs from 'sql.js';
import type { Database } from 'sql.js';
import bcrypt from 'bcryptjs';
import { OPPORTUNITY_CATEGORIES } from '../shared/types.ts';
import type {
  FullApplicantProfile,
  OpportunityRecord,
  AuthUser
} from '../shared/types.ts';
import { SEED_COMPANIES, SEED_OPPORTUNITIES, SEED_BLOG_GUIDES } from './seedData.ts';

const DB_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DB_DIR, 'global_opportunity_hub.sqlite');

let dbInstance: Database | null = null;
let initPromise: Promise<Database> | null = null;

export function persistDb(): void {
  if (!dbInstance) return;
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }
  const binary = dbInstance.export();
  fs.writeFileSync(DB_FILE, Buffer.from(binary));
}

export function queryAll<T = Record<string, unknown>>(
  db: Database,
  sql: string,
  params: (string | number | null)[] = []
): T[] {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows: T[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject() as T);
  }
  stmt.free();
  return rows;
}

export function queryOne<T = Record<string, unknown>>(
  db: Database,
  sql: string,
  params: (string | number | null)[] = []
): T | null {
  const rows = queryAll<T>(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function runStmt(
  db: Database,
  sql: string,
  params: (string | number | null)[] = []
): void {
  db.run(sql, params);
}

export function runTransaction<T>(db: Database, fn: () => T): T {
  db.run('BEGIN TRANSACTION');
  try {
    const res = fn();
    db.run('COMMIT');
    persistDb();
    return res;
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
}

export async function getDb(): Promise<Database> {
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        path.resolve(process.cwd(), 'node_modules', 'sql.js', 'dist', file)
    });

    if (fs.existsSync(DB_FILE)) {
      const fileBuffer = fs.readFileSync(DB_FILE);
      dbInstance = new SQL.Database(fileBuffer);
      const paidProjectsChanged = ensurePaidProjectsSchema(dbInstance);
      const workerVerificationChanged = ensureWorkerVerificationSchema(dbInstance);
      const registrationFeeChanged = ensureRegistrationFeeSchema(dbInstance);
      const identityVerificationChanged = ensureIdentityVerificationSchema(dbInstance);
      if (
        paidProjectsChanged ||
        workerVerificationChanged ||
        registrationFeeChanged ||
        identityVerificationChanged
      ) {
        persistDb();
      }
      return dbInstance;
    }

    const db = new SQL.Database();
    dbInstance = db;
    initializeSchemaAndSeed(db);
    ensurePaidProjectsSchema(db);
    ensureWorkerVerificationSchema(db);
    ensureRegistrationFeeSchema(db);
    ensureIdentityVerificationSchema(db);
    persistDb();
    return db;
  })();

  return initPromise;
}

function getSchemaObjectNames(
  db: Database,
  type: 'table' | 'index' | 'trigger'
): Set<string> {
  return new Set(
    queryAll<{ name: string }>(
      db,
      `SELECT name FROM sqlite_master WHERE type = ?`,
      [type]
    ).map((row) => row.name)
  );
}

function ensurePaidProjectsSchema(db: Database): boolean {
  db.run('PRAGMA foreign_keys = ON');
  const tables = getSchemaObjectNames(db, 'table');
  const indexes = getSchemaObjectNames(db, 'index');
  let changed = false;

  if (!tables.has('paid_projects')) {
    db.run(`
      CREATE TABLE paid_projects (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        budget_type TEXT NOT NULL CHECK (budget_type IN ('FIXED', 'HOURLY')),
        budget_min REAL NOT NULL,
        budget_max REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        duration TEXT NOT NULL,
        deadline TEXT,
        skills_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'PUBLISHED',
        views_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
    `);
    changed = true;
  }

  if (!indexes.has('idx_paid_projects_status_created')) {
    db.run(`
      CREATE INDEX idx_paid_projects_status_created
        ON paid_projects(status, created_at);
    `);
    changed = true;
  }

  if (!indexes.has('idx_paid_projects_company')) {
    db.run(`
      CREATE INDEX idx_paid_projects_company
        ON paid_projects(company_id, status);
    `);
    changed = true;
  }

  if (!tables.has('project_proposals')) {
    db.run(`
      CREATE TABLE project_proposals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES paid_projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        cover_letter TEXT NOT NULL,
        bid_amount REAL NOT NULL,
        delivery_days INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'SUBMITTED',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, user_id)
      );
    `);
    changed = true;
  }

  if (!indexes.has('idx_project_proposals_project')) {
    db.run(`
      CREATE INDEX idx_project_proposals_project
        ON project_proposals(project_id, created_at);
    `);
    changed = true;
  }

  return changed;
}

function hasEmailDeliveryStatusCheck(db: Database): boolean {
  const row = queryOne<{ sql: string | null }>(
    db,
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_verifications'`
  );
  if (!row?.sql) return false;
  return /CHECK\s*\(\s*delivery_status\s+IN\s*\(\s*'PENDING'\s*,\s*'SENT'\s*,\s*'FAILED'\s*\)\s*\)/i.test(
    row.sql
  );
}

function ensureWorkerVerificationSchema(db: Database): boolean {
  db.run('PRAGMA foreign_keys = ON');
  let changed = false;

  const tables = getSchemaObjectNames(db, 'table');
  let indexes = getSchemaObjectNames(db, 'index');

  // Lightweight key/value metadata table so one-time backfills never re-run
  if (!tables.has('schema_meta')) {
    db.run(`
      CREATE TABLE schema_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
    changed = true;
  }

  const userCols = new Set(
    queryAll<{ name: string }>(db, `PRAGMA table_info(users)`).map((col) => col.name)
  );
  const addUserCol = (name: string, definition: string) => {
    if (!userCols.has(name)) {
      db.run(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
      changed = true;
    }
  };

  addUserCol('is_legacy_account', 'INTEGER NOT NULL DEFAULT 0');
  addUserCol('email_verified_at', 'TEXT');
  addUserCol('phone_e164', 'TEXT');
  addUserCol('verified_phone_e164', 'TEXT');
  addUserCol('phone_verified', 'INTEGER NOT NULL DEFAULT 0');
  addUserCol('phone_verified_at', 'TEXT');
  addUserCol(
    'onboarding_status',
    "TEXT NOT NULL DEFAULT 'EMAIL_VERIFICATION_PENDING'"
  );

  // MySQL 8-compatible uniqueness: nullable column allows multiple NULLs
  // while enforcing uniqueness across all non-NULL verified numbers.
  if (!indexes.has('idx_users_verified_phone_unique')) {
    db.run(`
      CREATE UNIQUE INDEX idx_users_verified_phone_unique
        ON users(verified_phone_e164);
    `);
    changed = true;
  }
  if (!indexes.has('idx_users_onboarding_status')) {
    db.run(`
      CREATE INDEX idx_users_onboarding_status
        ON users(role, is_legacy_account, onboarding_status);
    `);
    changed = true;
  }

  const emailVerifCols = new Set(
    queryAll<{ name: string }>(db, `PRAGMA table_info(email_verifications)`).map(
      (col) => col.name
    )
  );
  const addEmailVerifCol = (name: string, definition: string) => {
    if (!emailVerifCols.has(name)) {
      db.run(`ALTER TABLE email_verifications ADD COLUMN ${name} ${definition}`);
      emailVerifCols.add(name);
      changed = true;
    }
  };

  addEmailVerifCol('sent_email', 'TEXT');
  addEmailVerifCol(
    'delivery_status',
    "TEXT NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED'))"
  );
  addEmailVerifCol('last_error', 'TEXT');
  addEmailVerifCol('invalidated_at', 'TEXT');
  addEmailVerifCol('created_at', 'TEXT');

  // If an earlier migration added delivery_status without the CHECK constraint,
  // rebuild email_verifications atomically while preserving all existing rows.
  if (tables.has('email_verifications') && !hasEmailDeliveryStatusCheck(db)) {
    db.run('BEGIN TRANSACTION');
    try {
      db.run(`
        CREATE TABLE email_verifications_new (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token TEXT UNIQUE NOT NULL,
          sent_email TEXT,
          delivery_status TEXT NOT NULL DEFAULT 'PENDING'
            CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED')),
          last_error TEXT,
          invalidated_at TEXT,
          created_at TEXT,
          expires_at TEXT NOT NULL,
          used_at TEXT
        );
      `);
      db.run(`
        INSERT INTO email_verifications_new (
          id, user_id, token, sent_email, delivery_status, last_error,
          invalidated_at, created_at, expires_at, used_at
        )
        SELECT
          id,
          user_id,
          token,
          sent_email,
          CASE
            WHEN delivery_status IN ('PENDING', 'SENT', 'FAILED') THEN delivery_status
            ELSE 'PENDING'
          END,
          last_error,
          invalidated_at,
          created_at,
          expires_at,
          used_at
        FROM email_verifications;
      `);
      db.run('DROP TABLE email_verifications');
      db.run('ALTER TABLE email_verifications_new RENAME TO email_verifications');
      db.run('COMMIT');
      changed = true;
      indexes = getSchemaObjectNames(db, 'index');
    } catch (err) {
      try {
        db.run('ROLLBACK');
      } catch {
        // Transaction may already be rolled back
      }
      throw err;
    }
  }

  if (!indexes.has('idx_email_verif_user_created')) {
    db.run(`
      CREATE INDEX idx_email_verif_user_created
        ON email_verifications(user_id, created_at);
    `);
    changed = true;
  }

  if (!tables.has('phone_verifications')) {
    db.run(`
      CREATE TABLE phone_verifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        phone_e164 TEXT NOT NULL,
        channel TEXT NOT NULL CHECK (channel IN ('SMS', 'WHATSAPP')),
        otp_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        expires_at TEXT NOT NULL,
        verified_at TEXT,
        invalidated_at TEXT,
        delivery_status TEXT NOT NULL DEFAULT 'PENDING'
          CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED')),
        provider_message_id TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL
      );
    `);
    changed = true;
  }
  if (!indexes.has('idx_phone_verif_user_created')) {
    db.run(`
      CREATE INDEX idx_phone_verif_user_created
        ON phone_verifications(user_id, created_at);
    `);
    changed = true;
  }
  if (!indexes.has('idx_phone_verif_phone_created')) {
    db.run(`
      CREATE INDEX idx_phone_verif_phone_created
        ON phone_verifications(phone_e164, created_at);
    `);
    changed = true;
  }

  // One-time honest legacy backfill:
  // - Wrapped in an explicit transaction so partial updates never commit.
  // - Never sets phone_verified = 1 or verified_phone_e164 without real evidence.
  // - Never fabricates email_verified_at or legacy email_verifications.created_at.
  // - Never modifies user_profiles.phone (preserved as unverified contact data).
  const backfillKey = 'worker_verification_v1_backfilled_at';
  const alreadyBackfilled = queryOne<{ meta_value: string }>(
    db,
    `SELECT meta_value FROM schema_meta WHERE meta_key = ?`,
    [backfillKey]
  );

  if (!alreadyBackfilled) {
    const appliedAt = new Date().toISOString();
    db.run('BEGIN TRANSACTION');
    try {
      runStmt(
        db,
        `UPDATE users
         SET is_legacy_account = 1,
             onboarding_status = 'NOT_APPLICABLE'
         WHERE role IN ('COMPANY', 'ADMIN', 'SUPER_ADMIN')
           AND onboarding_status = 'EMAIL_VERIFICATION_PENDING'`
      );
      runStmt(
        db,
        `UPDATE users
         SET is_legacy_account = 1,
             onboarding_status = 'LEGACY_PHONE_PENDING'
         WHERE role = 'USER'
           AND email_verified = 1
           AND phone_verified = 0
           AND onboarding_status = 'EMAIL_VERIFICATION_PENDING'`
      );
      runStmt(
        db,
        `UPDATE email_verifications
         SET sent_email = (SELECT email FROM users WHERE users.id = email_verifications.user_id)
         WHERE sent_email IS NULL`
      );
      runStmt(
        db,
        `INSERT INTO schema_meta (meta_key, meta_value, applied_at) VALUES (?, ?, ?)`,
        [backfillKey, '1', appliedAt]
      );
      db.run('COMMIT');
      changed = true;
    } catch (err) {
      try {
        db.run('ROLLBACK');
      } catch {
        // Transaction may already be rolled back
      }
      throw err;
    }
  }

  return changed;
}

/**
 * Idempotently adds the Worker $1 USD registration fee foundation columns,
 * single-column CHECK constraints, status/mode consistency triggers, and
 * lookup index to the users table.
 *
 * Strictly additive and backward-compatible:
 * - Does not alter onboarding_status, is_legacy_account, email_verified,
 *   or phone_verified for any existing row.
 * - Existing legacy Workers, Company, Admin, and Super Admin rows retain
 *   default UNPAID / NONE metadata without marking onboarding COMPLETED.
 * - Valid (registration_fee_status, registration_fee_mode) pairs are:
 *   ('UNPAID', 'NONE'), ('DEMO_COMPLETED', 'DEMO'), ('PAID', 'LIVE').
 */
export function ensureRegistrationFeeSchema(db: Database): boolean {
  const tables = getSchemaObjectNames(db, 'table');
  if (!tables.has('users')) {
    return false;
  }

  const indexes = getSchemaObjectNames(db, 'index');
  const triggers = getSchemaObjectNames(db, 'trigger');
  const userCols = new Set(
    queryAll<{ name: string }>(db, `PRAGMA table_info(users)`).map((col) => col.name)
  );
  let changed = false;

  const addUserCol = (name: string, definition: string) => {
    if (!userCols.has(name)) {
      db.run(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
      userCols.add(name);
      changed = true;
    }
  };

  addUserCol(
    'registration_fee_status',
    "TEXT NOT NULL DEFAULT 'UNPAID' CHECK (registration_fee_status IN ('UNPAID', 'DEMO_COMPLETED', 'PAID'))"
  );
  addUserCol(
    'registration_fee_mode',
    "TEXT NOT NULL DEFAULT 'NONE' CHECK (registration_fee_mode IN ('NONE', 'DEMO', 'LIVE'))"
  );
  addUserCol(
    'registration_fee_amount_cents',
    'INTEGER NOT NULL DEFAULT 100 CHECK (registration_fee_amount_cents > 0)'
  );
  addUserCol(
    'registration_fee_currency',
    "TEXT NOT NULL DEFAULT 'USD' CHECK (registration_fee_currency = 'USD')"
  );
  addUserCol('registration_fee_updated_at', 'TEXT');

  if (
    !indexes.has('idx_users_registration_fee') &&
    userCols.has('role') &&
    userCols.has('is_legacy_account')
  ) {
    db.run(`
      CREATE INDEX idx_users_registration_fee
        ON users(role, is_legacy_account, registration_fee_status, registration_fee_mode);
    `);
    changed = true;
  }

  if (!triggers.has('trg_users_reg_fee_insert')) {
    db.run(`
      CREATE TRIGGER trg_users_reg_fee_insert
      BEFORE INSERT ON users
      FOR EACH ROW
      WHEN NOT (
        (NEW.registration_fee_status = 'UNPAID' AND NEW.registration_fee_mode = 'NONE')
        OR (NEW.registration_fee_status = 'DEMO_COMPLETED' AND NEW.registration_fee_mode = 'DEMO')
        OR (NEW.registration_fee_status = 'PAID' AND NEW.registration_fee_mode = 'LIVE')
      )
      BEGIN
        SELECT RAISE(ABORT, 'Invalid registration fee status/mode combination');
      END;
    `);
    changed = true;
  }

  if (!triggers.has('trg_users_reg_fee_update')) {
    db.run(`
      CREATE TRIGGER trg_users_reg_fee_update
      BEFORE UPDATE OF registration_fee_status, registration_fee_mode ON users
      FOR EACH ROW
      WHEN NOT (
        (NEW.registration_fee_status = 'UNPAID' AND NEW.registration_fee_mode = 'NONE')
        OR (NEW.registration_fee_status = 'DEMO_COMPLETED' AND NEW.registration_fee_mode = 'DEMO')
        OR (NEW.registration_fee_status = 'PAID' AND NEW.registration_fee_mode = 'LIVE')
      )
      BEGIN
        SELECT RAISE(ABORT, 'Invalid registration fee status/mode combination');
      END;
    `);
    changed = true;
  }

  return changed;
}

/**
 * Idempotently adds the Worker Identity Verification database foundation:
 * - Additive users columns for identity status & 30-day real-payment onboarding deadline
 * - identity_verifications (unique per Worker, keyed HMAC hash only — never plaintext IDs)
 * - identity_documents (metadata only — never raw image binaries in SQLite)
 * - identity_document_registry (retained after account deletion for duplicate prevention)
 * - identity_verification_history (initial submission + monotonic resubmissions; 5-attempt cap removed)
 * - Triggers protecting APPROVED status, monotonic resubmission count, retention on delete,
 *   and ensuring DEMO_COMPLETED never starts the 30-day real-payment deadline.
 */
function hasIdentityDocumentDataPageCheck(db: Database): boolean {
  const row = queryOne<{ sql: string | null }>(
    db,
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'identity_documents'`
  );
  if (!row?.sql) return false;
  return /CHECK\s*\(\s*kind\s+IN\s*\([^)]*'DOCUMENT_DATA_PAGE'[^)]*\)\s*\)/i.test(row.sql);
}

function tableSqlHasLegacyResubmissionCap(db: Database, tableName: string): boolean {
  const row = queryOne<{ sql: string | null }>(
    db,
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  );
  if (!row?.sql) return false;
  return (
    /resubmission_count\s*<=\s*5/i.test(row.sql) ||
    /submission_number\s*<=\s*5/i.test(row.sql) ||
    /max_resubmissions\s*=\s*5/i.test(row.sql)
  );
}

function triggerSqlHasLegacyResubmissionCap(db: Database, triggerName: string): boolean {
  const row = queryOne<{ sql: string | null }>(
    db,
    `SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?`,
    [triggerName]
  );
  if (!row?.sql) return false;
  return /max_resubmissions/i.test(row.sql) || /NEW\.resubmission_count\s*>/i.test(row.sql);
}

function rebuildTableAtomic(
  db: Database,
  params: {
    tableName: string;
    createTempSql: string;
    columns: readonly string[];
  }
): void {
  const tempName = `${params.tableName}_new`;
  const colList = params.columns.join(', ');
  // Temporarily disable foreign keys so rebuilding a parent table never fires ON DELETE CASCADE.
  db.run('PRAGMA foreign_keys = OFF');
  try {
    db.run('BEGIN TRANSACTION');
    try {
      db.run(`DROP TABLE IF EXISTS ${tempName}`);
      db.run(params.createTempSql);
      db.run(`INSERT INTO ${tempName} (${colList}) SELECT ${colList} FROM ${params.tableName}`);
      db.run(`DROP TABLE ${params.tableName}`);
      db.run(`ALTER TABLE ${tempName} RENAME TO ${params.tableName}`);
      db.run('COMMIT');
    } catch (err) {
      try {
        db.run('ROLLBACK');
      } catch {
        // Transaction may already be rolled back
      }
      throw err;
    }
  } finally {
    db.run('PRAGMA foreign_keys = ON');
  }
}

export function ensureIdentityVerificationSchema(db: Database): boolean {
  db.run('PRAGMA foreign_keys = ON');
  const tables = getSchemaObjectNames(db, 'table');
  if (!tables.has('users')) {
    return false;
  }

  let changed = false;
  const userCols = new Set(
    queryAll<{ name: string }>(db, `PRAGMA table_info(users)`).map((col) => col.name)
  );

  const addUserCol = (name: string, definition: string) => {
    if (!userCols.has(name)) {
      db.run(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
      userCols.add(name);
      changed = true;
    }
  };

  addUserCol(
    'identity_verification_status',
    "TEXT NOT NULL DEFAULT 'NOT_STARTED' CHECK (identity_verification_status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED'))"
  );
  addUserCol('registration_fee_paid_at', 'TEXT');
  addUserCol('onboarding_deadline_at', 'TEXT');
  addUserCol('onboarding_completed_at', 'TEXT');

  const identityVerificationsCreateBody = (tableName: string) => `
      CREATE TABLE ${tableName} (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'NOT_STARTED'
          CHECK (status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')),
        document_type TEXT NOT NULL
          CHECK (document_type IN ('NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE')),
        legal_full_name TEXT NOT NULL CHECK (length(trim(legal_full_name)) >= 2),
        date_of_birth TEXT NOT NULL
          CHECK (date_of_birth GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        document_country TEXT NOT NULL CHECK (length(trim(document_country)) >= 2),
        document_number_hash TEXT NOT NULL
          CHECK (length(document_number_hash) = 64 AND document_number_hash NOT GLOB '*[^0-9a-fA-F]*'),
        document_number_last4 TEXT NOT NULL
          CHECK (length(document_number_last4) BETWEEN 1 AND 4),
        resubmission_count INTEGER NOT NULL DEFAULT 0
          CHECK (resubmission_count >= 0),
        max_resubmissions INTEGER DEFAULT NULL
          CHECK (max_resubmissions IS NULL OR max_resubmissions >= 0),
        review_reason TEXT,
        reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        submitted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `;

  if (!tables.has('identity_verifications')) {
    db.run(identityVerificationsCreateBody('identity_verifications'));
    changed = true;
  } else if (tableSqlHasLegacyResubmissionCap(db, 'identity_verifications')) {
    rebuildTableAtomic(db, {
      tableName: 'identity_verifications',
      createTempSql: identityVerificationsCreateBody('identity_verifications_new'),
      columns: [
        'id',
        'user_id',
        'status',
        'document_type',
        'legal_full_name',
        'date_of_birth',
        'document_country',
        'document_number_hash',
        'document_number_last4',
        'resubmission_count',
        'max_resubmissions',
        'review_reason',
        'reviewed_by',
        'reviewed_at',
        'submitted_at',
        'created_at',
        'updated_at'
      ]
    });
    changed = true;
  }

  if (!tables.has('identity_documents')) {
    db.run(`
      CREATE TABLE identity_documents (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('DOCUMENT_FRONT', 'DOCUMENT_BACK', 'DOCUMENT_DATA_PAGE', 'SELFIE')),
        storage_key TEXT NOT NULL UNIQUE CHECK (length(trim(storage_key)) >= 16),
        mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        sha256_checksum TEXT NOT NULL
          CHECK (length(sha256_checksum) = 64 AND sha256_checksum NOT GLOB '*[^0-9a-fA-F]*'),
        encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
        created_at TEXT NOT NULL
      );
    `);
    changed = true;
  } else if (!hasIdentityDocumentDataPageCheck(db)) {
    // SQLite cannot alter a CHECK constraint in place; rebuild atomically while preserving all rows.
    db.run('BEGIN TRANSACTION');
    try {
      db.run(`
        CREATE TABLE identity_documents_new (
          id TEXT PRIMARY KEY,
          verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('DOCUMENT_FRONT', 'DOCUMENT_BACK', 'DOCUMENT_DATA_PAGE', 'SELFIE')),
          storage_key TEXT NOT NULL UNIQUE CHECK (length(trim(storage_key)) >= 16),
          mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
          byte_size INTEGER NOT NULL CHECK (byte_size > 0),
          sha256_checksum TEXT NOT NULL
            CHECK (length(sha256_checksum) = 64 AND sha256_checksum NOT GLOB '*[^0-9a-fA-F]*'),
          encrypted INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
          created_at TEXT NOT NULL
        );
      `);
      db.run(`
        INSERT INTO identity_documents_new (
          id, verification_id, user_id, kind, storage_key, mime_type,
          byte_size, sha256_checksum, encrypted, created_at
        )
        SELECT
          id, verification_id, user_id, kind, storage_key, mime_type,
          byte_size, sha256_checksum, encrypted, created_at
        FROM identity_documents;
      `);
      db.run('DROP TABLE identity_documents');
      db.run('ALTER TABLE identity_documents_new RENAME TO identity_documents');
      db.run('COMMIT');
      changed = true;
    } catch (err) {
      try {
        db.run('ROLLBACK');
      } catch {
        // Transaction may already be rolled back
      }
      throw err;
    }
  }

  if (!tables.has('identity_document_registry')) {
    db.run(`
      CREATE TABLE identity_document_registry (
        id TEXT PRIMARY KEY,
        document_number_hash TEXT NOT NULL UNIQUE
          CHECK (length(document_number_hash) = 64 AND document_number_hash NOT GLOB '*[^0-9a-fA-F]*'),
        document_type TEXT NOT NULL
          CHECK (document_type IN ('NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE')),
        document_country TEXT NOT NULL CHECK (length(trim(document_country)) >= 2),
        owner_user_id TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE'
          CHECK (status IN ('ACTIVE', 'RETAINED_AFTER_DELETION')),
        first_registered_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        retained_until TEXT
      );
    `);
    changed = true;
  }

  const historyCreateBody = (tableName: string) => `
      CREATE TABLE ${tableName} (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0),
        document_type TEXT NOT NULL
          CHECK (document_type IN ('NATIONAL_ID', 'PASSPORT', 'DRIVERS_LICENSE')),
        document_number_last4 TEXT NOT NULL CHECK (length(document_number_last4) BETWEEN 1 AND 4),
        status TEXT NOT NULL
          CHECK (status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')),
        review_reason TEXT,
        reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at TEXT,
        submitted_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (verification_id, submission_number)
      );
    `;

  if (!tables.has('identity_verification_history')) {
    db.run(historyCreateBody('identity_verification_history'));
    changed = true;
  } else if (tableSqlHasLegacyResubmissionCap(db, 'identity_verification_history')) {
    rebuildTableAtomic(db, {
      tableName: 'identity_verification_history',
      createTempSql: historyCreateBody('identity_verification_history_new'),
      columns: [
        'id',
        'verification_id',
        'user_id',
        'submission_number',
        'document_type',
        'document_number_last4',
        'status',
        'review_reason',
        'reviewed_by',
        'reviewed_at',
        'submitted_at',
        'created_at'
      ]
    });
    changed = true;
  }

  const checksCreateBody = (tableName: string) => `
      CREATE TABLE ${tableName} (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0),
        check_name TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('PASS', 'FAIL', 'INCONCLUSIVE', 'PROVIDER_NOT_CONFIGURED')),
        severity TEXT NOT NULL CHECK (severity IN ('BLOCKING', 'ADVISORY')),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `;

  if (!tables.has('identity_verification_checks')) {
    db.run(checksCreateBody('identity_verification_checks'));
    changed = true;
  } else if (tableSqlHasLegacyResubmissionCap(db, 'identity_verification_checks')) {
    rebuildTableAtomic(db, {
      tableName: 'identity_verification_checks',
      createTempSql: checksCreateBody('identity_verification_checks_new'),
      columns: [
        'id',
        'verification_id',
        'user_id',
        'submission_number',
        'check_name',
        'outcome',
        'severity',
        'reason',
        'created_at'
      ]
    });
    changed = true;
  }

  const ocrDiagCreateBody = (tableName: string) => `
      CREATE TABLE ${tableName} (
        id TEXT PRIMARY KEY,
        verification_id TEXT NOT NULL REFERENCES identity_verifications(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        submission_number INTEGER NOT NULL CHECK (submission_number >= 0),
        diagnostics_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (verification_id, submission_number)
      );
    `;

  if (!tables.has('identity_verification_ocr_diagnostics')) {
    db.run(ocrDiagCreateBody('identity_verification_ocr_diagnostics'));
    changed = true;
  } else if (tableSqlHasLegacyResubmissionCap(db, 'identity_verification_ocr_diagnostics')) {
    rebuildTableAtomic(db, {
      tableName: 'identity_verification_ocr_diagnostics',
      createTempSql: ocrDiagCreateBody('identity_verification_ocr_diagnostics_new'),
      columns: [
        'id',
        'verification_id',
        'user_id',
        'submission_number',
        'diagnostics_json',
        'created_at'
      ]
    });
    changed = true;
  }

  if (!tables.has('pending_identity_storage_deletions')) {
    db.run(`
      CREATE TABLE pending_identity_storage_deletions (
        storage_key TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        last_error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    tables.add('pending_identity_storage_deletions');
    changed = true;
  }

  const indexes = getSchemaObjectNames(db, 'index');
  const ensureIndex = (name: string, sql: string) => {
    if (!indexes.has(name)) {
      db.run(sql);
      indexes.add(name);
      changed = true;
    }
  };

  ensureIndex(
    'idx_identity_checks_verification',
    'CREATE INDEX idx_identity_checks_verification ON identity_verification_checks(verification_id, submission_number DESC);'
  );
  ensureIndex(
    'idx_identity_ocr_diag_user',
    'CREATE INDEX idx_identity_ocr_diag_user ON identity_verification_ocr_diagnostics(user_id, submission_number DESC);'
  );

  ensureIndex(
    'idx_users_identity_status',
    'CREATE INDEX idx_users_identity_status ON users(role, identity_verification_status);'
  );
  ensureIndex(
    'idx_identity_verifications_status',
    'CREATE INDEX idx_identity_verifications_status ON identity_verifications(status, submitted_at);'
  );
  ensureIndex(
    'idx_identity_verifications_doc_hash_unique',
    'CREATE UNIQUE INDEX idx_identity_verifications_doc_hash_unique ON identity_verifications(document_number_hash);'
  );
  ensureIndex(
    'idx_identity_documents_verification',
    'CREATE INDEX idx_identity_documents_verification ON identity_documents(verification_id, kind);'
  );
  ensureIndex(
    'idx_identity_documents_user',
    'CREATE INDEX idx_identity_documents_user ON identity_documents(user_id);'
  );
  ensureIndex(
    'idx_identity_registry_owner',
    'CREATE INDEX idx_identity_registry_owner ON identity_document_registry(owner_user_id);'
  );
  ensureIndex(
    'idx_identity_history_verification',
    'CREATE INDEX idx_identity_history_verification ON identity_verification_history(verification_id, submission_number DESC);'
  );

  const triggers = getSchemaObjectNames(db, 'trigger');
  const ensureTrigger = (name: string, sql: string) => {
    if (!triggers.has(name)) {
      db.run(sql);
      triggers.add(name);
      changed = true;
    }
  };

  // Prevent approved identity status from ever being reset or downgraded on either table.
  ensureTrigger(
    'trg_identity_verif_approved_lock',
    `
      CREATE TRIGGER trg_identity_verif_approved_lock
      BEFORE UPDATE OF status ON identity_verifications
      FOR EACH ROW
      WHEN OLD.status = 'APPROVED' AND NEW.status != 'APPROVED'
      BEGIN
        SELECT RAISE(ABORT, 'Approved identity verification cannot be reset');
      END;
    `
  );

  ensureTrigger(
    'trg_users_identity_status_approved_lock',
    `
      CREATE TRIGGER trg_users_identity_status_approved_lock
      BEFORE UPDATE OF identity_verification_status ON users
      FOR EACH ROW
      WHEN OLD.identity_verification_status = 'APPROVED'
        AND NEW.identity_verification_status != 'APPROVED'
      BEGIN
        SELECT RAISE(ABORT, 'Approved identity verification status cannot be reset');
      END;
    `
  );

  // Enforce monotonic non-decrementing resubmission count for audit integrity (5-attempt cap removed).
  if (
    triggers.has('trg_identity_verif_resubmission_limit') &&
    triggerSqlHasLegacyResubmissionCap(db, 'trg_identity_verif_resubmission_limit')
  ) {
    db.run('DROP TRIGGER trg_identity_verif_resubmission_limit');
    triggers.delete('trg_identity_verif_resubmission_limit');
    changed = true;
  }

  ensureTrigger(
    'trg_identity_verif_resubmission_limit',
    `
      CREATE TRIGGER trg_identity_verif_resubmission_limit
      BEFORE UPDATE OF resubmission_count ON identity_verifications
      FOR EACH ROW
      WHEN NEW.resubmission_count < OLD.resubmission_count
      BEGIN
        SELECT RAISE(ABORT, 'Invalid identity resubmission count transition');
      END;
    `
  );

  // Retain duplicate-prevention HMAC registry entries after Worker account deletion.
  ensureTrigger(
    'trg_users_retain_identity_hash',
    `
      CREATE TRIGGER trg_users_retain_identity_hash
      AFTER DELETE ON users
      FOR EACH ROW
      BEGIN
        UPDATE identity_document_registry
        SET owner_user_id = NULL,
            status = 'RETAINED_AFTER_DELETION'
        WHERE owner_user_id = OLD.id;
      END;
    `
  );

  // Enforce that 30-day onboarding deadline fields can ONLY be set for real PAID/LIVE fees.
  ensureTrigger(
    'trg_users_onboarding_deadline_insert',
    `
      CREATE TRIGGER trg_users_onboarding_deadline_insert
      BEFORE INSERT ON users
      FOR EACH ROW
      WHEN (NEW.registration_fee_paid_at IS NOT NULL OR NEW.onboarding_deadline_at IS NOT NULL)
        AND NOT (NEW.registration_fee_status = 'PAID' AND NEW.registration_fee_mode = 'LIVE')
      BEGIN
        SELECT RAISE(ABORT, 'Onboarding deadline requires real PAID/LIVE registration fee');
      END;
    `
  );

  ensureTrigger(
    'trg_users_onboarding_deadline_update',
    `
      CREATE TRIGGER trg_users_onboarding_deadline_update
      BEFORE UPDATE OF registration_fee_status, registration_fee_mode, registration_fee_paid_at, onboarding_deadline_at ON users
      FOR EACH ROW
      WHEN (NEW.registration_fee_paid_at IS NOT NULL OR NEW.onboarding_deadline_at IS NOT NULL)
        AND NOT (NEW.registration_fee_status = 'PAID' AND NEW.registration_fee_mode = 'LIVE')
      BEGIN
        SELECT RAISE(ABORT, 'Onboarding deadline requires real PAID/LIVE registration fee');
      END;
    `
  );

  return changed;
}

function initializeSchemaAndSeed(db: Database): void {
  db.run(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'USER',
      country TEXT NOT NULL DEFAULT 'Global',
      email_verified INTEGER NOT NULL DEFAULT 0,
      email_verified_at TEXT,
      phone_e164 TEXT,
      verified_phone_e164 TEXT,
      phone_verified INTEGER NOT NULL DEFAULT 0,
      phone_verified_at TEXT,
      is_legacy_account INTEGER NOT NULL DEFAULT 0,
      onboarding_status TEXT NOT NULL DEFAULT 'EMAIL_VERIFICATION_PENDING',
      registration_fee_status TEXT NOT NULL DEFAULT 'UNPAID'
        CHECK (registration_fee_status IN ('UNPAID', 'DEMO_COMPLETED', 'PAID')),
      registration_fee_mode TEXT NOT NULL DEFAULT 'NONE'
        CHECK (registration_fee_mode IN ('NONE', 'DEMO', 'LIVE')),
      registration_fee_amount_cents INTEGER NOT NULL DEFAULT 100
        CHECK (registration_fee_amount_cents > 0),
      registration_fee_currency TEXT NOT NULL DEFAULT 'USD'
        CHECK (registration_fee_currency = 'USD'),
      registration_fee_updated_at TEXT,
      identity_verification_status TEXT NOT NULL DEFAULT 'NOT_STARTED'
        CHECK (identity_verification_status IN ('NOT_STARTED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED')),
      registration_fee_paid_at TEXT,
      onboarding_deadline_at TEXT,
      onboarding_completed_at TEXT,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX idx_users_role ON users(role, is_suspended);

    CREATE TABLE user_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      headline TEXT DEFAULT '',
      photo_url TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      city TEXT DEFAULT '',
      nationality TEXT DEFAULT NULL,
      summary TEXT DEFAULT '',
      gpa REAL,
      highest_degree TEXT DEFAULT NULL,
      field_of_study TEXT DEFAULT NULL,
      years_of_experience INTEGER DEFAULT NULL,
      portfolio_url TEXT DEFAULT '',
      linkedin_url TEXT DEFAULT '',
      github_url TEXT DEFAULT '',
      projects_json TEXT DEFAULT '[]',
      awards_json TEXT DEFAULT '[]',
      publications_json TEXT DEFAULT '[]',
      visibility TEXT DEFAULT 'COMPANIES_ONLY',
      cv_file_url TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE cv_versions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      target_track TEXT NOT NULL,
      summary TEXT NOT NULL,
      skills_csv TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE education (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      institution TEXT NOT NULL,
      degree TEXT NOT NULL,
      major TEXT NOT NULL,
      field_of_study TEXT NOT NULL,
      graduation_year INTEGER NOT NULL,
      gpa TEXT DEFAULT '',
      achievements TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE experiences (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      company TEXT NOT NULL,
      job_title TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT DEFAULT 'Present',
      description TEXT NOT NULL,
      achievements TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE skills (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      category TEXT NOT NULL DEFAULT 'TECHNICAL'
    );

    CREATE TABLE user_skills (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      proficiency TEXT NOT NULL DEFAULT 'ADVANCED',
      UNIQUE(user_id, skill_id)
    );

    CREATE TABLE languages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      proficiency TEXT NOT NULL
    );

    CREATE TABLE certifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      issuer TEXT NOT NULL,
      issue_year INTEGER NOT NULL,
      credential_url TEXT DEFAULT ''
    );

    CREATE TABLE user_preferences (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      preferred_countries TEXT DEFAULT '',
      preferred_types TEXT DEFAULT '',
      career_interests TEXT DEFAULT '',
      funding_requirement TEXT DEFAULT 'ANY',
      remote_only INTEGER DEFAULT 0,
      email_alerts INTEGER DEFAULT 1,
      deadline_reminders INTEGER DEFAULT 1,
      status_notifications INTEGER DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      official_email TEXT UNIQUE NOT NULL,
      website TEXT NOT NULL,
      logo_url TEXT,
      country TEXT NOT NULL,
      city TEXT DEFAULT '',
      industry TEXT NOT NULL,
      description TEXT NOT NULL,
      is_verified INTEGER NOT NULL DEFAULT 0,
      approval_status TEXT NOT NULL DEFAULT 'PENDING',
      is_suspended INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE company_members (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      member_role TEXT NOT NULL DEFAULT 'OWNER',
      created_at TEXT NOT NULL,
      UNIQUE(company_id, user_id)
    );

    CREATE TABLE opportunity_categories (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE opportunities (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      organization_name TEXT NOT NULL,
      organization_logo TEXT,
      organization_verified INTEGER NOT NULL DEFAULT 0,
      company_id TEXT REFERENCES companies(id),
      category_slug TEXT NOT NULL,
      type TEXT NOT NULL,
      country TEXT NOT NULL,
      city TEXT NOT NULL,
      work_mode TEXT NOT NULL DEFAULT 'ON_SITE',
      funding_type TEXT NOT NULL,
      compensation_text TEXT NOT NULL,
      salary_min INTEGER,
      salary_max INTEGER,
      currency TEXT NOT NULL DEFAULT 'USD',
      duration TEXT NOT NULL,
      deadline TEXT NOT NULL,
      published_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PUBLISHED',
      is_featured INTEGER NOT NULL DEFAULT 0,
      application_method TEXT NOT NULL DEFAULT 'EXTERNAL',
      external_url TEXT,
      required_degree TEXT NOT NULL DEFAULT 'ANY',
      minimum_gpa REAL,
      eligible_nationalities TEXT NOT NULL DEFAULT 'ALL',
      min_experience_years INTEGER NOT NULL DEFAULT 0,
      field_of_study TEXT NOT NULL DEFAULT 'ALL',
      summary TEXT NOT NULL,
      description TEXT NOT NULL,
      responsibilities_json TEXT NOT NULL DEFAULT '[]',
      eligibility_json TEXT NOT NULL DEFAULT '[]',
      benefits_json TEXT NOT NULL DEFAULT '[]',
      required_documents_json TEXT NOT NULL DEFAULT '[]',
      application_instructions TEXT NOT NULL,
      views_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX idx_opp_status_type ON opportunities(status, type, deadline);
    CREATE INDEX idx_opp_country ON opportunities(country, status);

    CREATE TABLE opportunity_tags (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      tag TEXT NOT NULL
    );

    CREATE TABLE opportunity_skills (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      is_mandatory INTEGER NOT NULL DEFAULT 0,
      UNIQUE(opportunity_id, skill_id)
    );

    CREATE TABLE applications (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cover_letter TEXT NOT NULL,
      cv_version_id TEXT,
      status TEXT NOT NULL DEFAULT 'SUBMITTED',
      company_notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(opportunity_id, user_id)
    );

    CREATE TABLE application_documents (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      storage_key TEXT NOT NULL,
      uploaded_at TEXT NOT NULL
    );

    CREATE TABLE saved_opportunities (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, opportunity_id)
    );

    CREATE TABLE recently_viewed (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      viewed_at TEXT NOT NULL,
      UNIQUE(user_id, opportunity_id)
    );

    CREATE TABLE recommendations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      score INTEGER NOT NULL,
      reasons_json TEXT NOT NULL,
      computed_at TEXT NOT NULL,
      UNIQUE(user_id, opportunity_id)
    );

    CREATE TABLE notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      action_url TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE external_clicks (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      user_id TEXT,
      referrer_path TEXT,
      clicked_at TEXT NOT NULL
    );

    CREATE TABLE newsletter_subscribers (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      country TEXT DEFAULT 'Global',
      interests TEXT DEFAULT 'All',
      is_active INTEGER NOT NULL DEFAULT 1,
      subscribed_at TEXT NOT NULL
    );

    CREATE TABLE blog_categories (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL
    );

    CREATE TABLE blog_posts (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      content TEXT NOT NULL,
      cover_image TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      reading_time INTEGER NOT NULL DEFAULT 6,
      category_id TEXT NOT NULL REFERENCES blog_categories(id),
      is_guide INTEGER NOT NULL DEFAULT 1,
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE admin_roles (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permissions TEXT NOT NULL
    );

    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE email_verifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT UNIQUE NOT NULL,
      sent_email TEXT,
      delivery_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED')),
      last_error TEXT,
      invalidated_at TEXT,
      created_at TEXT,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );

    CREATE TABLE password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );

    CREATE TABLE reports (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      reporter_id TEXT,
      reason TEXT NOT NULL,
      details TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL
    );
  `);

  const now = '2026-11-05T10:00:00.000Z';
  const demoPassHash = bcrypt.hashSync('DemoPass123!', 10);

  // Seed Users across all 4 roles
  const seedUsers = [
    {
      id: 'usr_applicant_1',
      email: 'applicant@globalhub.org',
      fullName: 'Amira Al-Mansoor',
      role: 'USER',
      country: 'Jordan'
    },
    {
      id: 'usr_applicant_2',
      email: 'lucas.ferreira@globalhub.org',
      fullName: 'Lucas Ferreira',
      role: 'USER',
      country: 'Brazil'
    },
    {
      id: 'usr_company_1',
      email: 'talent@siemens-energy-demo.org',
      fullName: 'Hannah Bergmann',
      role: 'COMPANY',
      country: 'Germany'
    },
    {
      id: 'usr_company_2',
      email: 'careers@nordicbiocompute.se',
      fullName: 'Erik Lindholm',
      role: 'COMPANY',
      country: 'Sweden'
    },
    {
      id: 'usr_admin_1',
      email: 'admin@globalhub.org',
      fullName: 'Sofia Chen',
      role: 'ADMIN',
      country: 'Singapore'
    },
    {
      id: 'usr_superadmin_1',
      email: 'superadmin@globalhub.org',
      fullName: 'David Okafor',
      role: 'SUPER_ADMIN',
      country: 'United Kingdom'
    }
  ];

  for (const u of seedUsers) {
    const onboardingStatus =
      u.role === 'USER' ? 'LEGACY_PHONE_PENDING' : 'NOT_APPLICABLE';
    runStmt(
      db,
      `INSERT INTO users (
         id, email, password_hash, full_name, role, country,
         email_verified, email_verified_at,
         phone_verified, phone_verified_at, phone_e164, verified_phone_e164,
         is_legacy_account, onboarding_status, is_suspended, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, 0, NULL, NULL, NULL, 1, ?, 0, ?, ?)`,
      [u.id, u.email, demoPassHash, u.fullName, u.role, u.country, onboardingStatus, now, now]
    );
  }

  runStmt(
    db,
    `INSERT INTO admin_roles (id, user_id, permissions) VALUES (?, ?, ?), (?, ?, ?)`,
    [
      'adm_1',
      'usr_admin_1',
      'MODERATE_OPPORTUNITIES,VERIFY_COMPANIES,MANAGE_REPORTS',
      'adm_2',
      'usr_superadmin_1',
      'ALL_PERMISSIONS,MANAGE_ADMINS,PLATFORM_CONFIG,AUDIT_LOGS'
    ]
  );

  // Seed Rich Applicant Profile for Amira
  runStmt(
    db,
    `INSERT INTO user_profiles (
      id, user_id, headline, phone, city, nationality, summary, gpa, highest_degree,
      field_of_study, years_of_experience, portfolio_url, linkedin_url, github_url,
      projects_json, awards_json, publications_json, visibility, cv_file_url, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'prof_1',
      'usr_applicant_1',
      'Full-Stack & Distributed Systems Engineer · B.Sc. Computer Science (Honours)',
      '+962 79 555 0184',
      'Amman',
      'Jordan',
      'Software engineer specializing in fault-tolerant TypeScript/Node.js telemetry pipelines, PostgreSQL optimization, and quantitative research tooling. Seeking visa-sponsored European engineering roles or funded graduate research fellowships.',
      3.82,
      'BACHELORS',
      'Computer Science',
      3,
      'https://amira-systems.example.dev',
      'https://linkedin.com/in/amira-almansoor',
      'https://github.com/amira-almansoor',
      JSON.stringify([
        {
          title: 'GridPulse Real-Time Solar Telemetry Aggregator',
          link: 'https://github.com/amira-almansoor/gridpulse',
          description: 'Ingests 150k MQTT inverter metrics/sec with deterministic windowing and PostgreSQL partitioning.'
        },
        {
          title: 'OpenScholar Citation Graph Explorer',
          link: 'https://github.com/amira-almansoor/openscholar',
          description: 'Interactive React + TypeScript academic literature graph indexing 48,000 open-access papers.'
        }
      ]),
      JSON.stringify([
        { title: 'Dean’s First-Class Honours Medal', year: '2023', issuer: 'German Jordanian University' },
        { title: 'MENA Open Source Systems Grant Winner', year: '2025', issuer: 'Digital Public Goods Alliance' }
      ]),
      JSON.stringify([
        {
          title: 'Low-Latency Anomaly Detection on Microgrid Telemetry Streams',
          venue: 'IEEE International Energy Conference Proceedings',
          year: '2025'
        }
      ]),
      'COMPANIES_ONLY',
      'https://storage.globalopportunityhub.example/cvs/amira_almansoor_cv_2026.pdf',
      now
    ]
  );

  // Profile for Lucas
  runStmt(
    db,
    `INSERT INTO user_profiles (
      id, user_id, headline, phone, city, nationality, summary, gpa, highest_degree,
      field_of_study, years_of_experience, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'prof_2',
      'usr_applicant_2',
      'Computational Biology Graduate Researcher & Python Developer',
      '+55 11 98812 4401',
      'São Paulo',
      'Brazil',
      'Bioinformatics graduate student building reproducible genomic workflows in Python and React.',
      3.65,
      'BACHELORS',
      'Bioinformatics & Computer Science',
      1,
      now
    ]
  );

  // Education & Experience for Amira
  runStmt(
    db,
    `INSERT INTO education (id, user_id, institution, degree, major, field_of_study, graduation_year, gpa, achievements, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'edu_1',
      'usr_applicant_1',
      'German Jordanian University (incl. Exchange Semester at TU Munich)',
      "Bachelor's Degree (B.Sc.)",
      'Computer Science & Engineering',
      'Computer Science',
      2023,
      '3.82 / 4.00',
      'Graduated top 3% of cohort; Exchange thesis on Distributed Stream Processing at TUM.',
      now
    ]
  );

  runStmt(
    db,
    `INSERT INTO experiences (id, user_id, company, job_title, start_date, end_date, description, achievements, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'exp_1',
      'usr_applicant_1',
      'Levantine Cloud Infrastructure',
      'Backend & Platform Software Engineer',
      '2024-02',
      'Present',
      'Lead backend engineer for multi-tenant financial and IoT event ingestion APIs serving 180 enterprise clients.',
      'Reduced p99 API latency from 310ms to 68ms via SQL composite indexing and Redis read-through caching.',
      now,
      'exp_2',
      'usr_applicant_1',
      'Fraunhofer Smart Energy Lab (Exchange Intern)',
      'Research Software Engineering Intern',
      '2023-03',
      '2023-09',
      'Developed time-series forecasting validation pipelines in Python and TypeScript.',
      'Co-authored open-source benchmark suite adopted by 4 partner universities.',
      now
    ]
  );

  runStmt(
    db,
    `INSERT INTO languages (id, user_id, name, proficiency) VALUES
     ('lang_1', 'usr_applicant_1', 'English', 'FLUENT'),
     ('lang_2', 'usr_applicant_1', 'Arabic', 'NATIVE'),
     ('lang_3', 'usr_applicant_1', 'German', 'CONVERSATIONAL')`
  );

  runStmt(
    db,
    `INSERT INTO certifications (id, user_id, name, issuer, issue_year, credential_url) VALUES
     ('cert_1', 'usr_applicant_1', 'Linux Foundation Kubernetes Application Developer (CKAD)', 'Cloud Native Computing Foundation', 2025, 'https://training.linuxfoundation.org/certification/verify'),
     ('cert_2', 'usr_applicant_1', 'CS50 Web Programming with Python and JavaScript', 'HarvardX / CS50', 2024, 'https://cs50.harvard.edu/certificates')`
  );

  runStmt(
    db,
    `INSERT INTO cv_versions (id, user_id, title, target_track, summary, skills_csv, is_default, created_at, updated_at) VALUES
     ('cv_v1', 'usr_applicant_1', 'International Backend & Distributed Systems CV', 'International & Remote Engineering Jobs', 'Distributed systems engineer with 3 years of experience scaling TypeScript, Node.js, PostgreSQL, and Docker infrastructure.', 'TypeScript, Node.js, PostgreSQL, Docker, Distributed Systems, React', 1, ?, ?),
     ('cv_v2', 'usr_applicant_1', 'Academic Research & Master’s Scholarship CV', 'Funded Master’s & Research Fellowships', 'First-class Honours Computer Science graduate (3.82 GPA, IEEE co-author) researching resilient clean-energy data systems.', 'Research Methodology, Python, Data Analysis, Academic Writing, Mathematics, TypeScript', 0, ?, ?)`,
    [now, now, now, now]
  );

  runStmt(
    db,
    `INSERT INTO user_preferences (id, user_id, preferred_countries, preferred_types, career_interests, funding_requirement, remote_only, updated_at)
     VALUES ('pref_1', 'usr_applicant_1', 'Germany,Switzerland,Canada,Sweden,United Kingdom', 'INTERNATIONAL_JOB,REMOTE_JOB,MASTERS_SCHOLARSHIP,FULLY_FUNDED_SCHOLARSHIP', 'Distributed Systems,Clean Energy,Research Engineering', 'ANY', 0, ?)`,
    [now]
  );

  // Seed Skills dictionary
  const allSkillNames = new Set<string>([
    'TypeScript',
    'Node.js',
    'PostgreSQL',
    'Docker',
    'Distributed Systems',
    'React',
    'Python',
    'SQL',
    'JavaScript',
    'Git',
    'Research Methodology',
    'Academic Writing',
    'Data Analysis',
    'Mathematics',
    'Public Policy',
    'Cross-Cultural Communication'
  ]);

  let skillIdx = 1;
  const skillMap = new Map<string, string>();
  for (const sName of allSkillNames) {
    const sId = `sk_${skillIdx++}`;
    skillMap.set(sName, sId);
    const cat = ['Academic Writing', 'Public Policy', 'Cross-Cultural Communication'].includes(sName)
      ? 'SOFT'
      : 'TECHNICAL';
    runStmt(db, `INSERT INTO skills (id, name, category) VALUES (?, ?, ?)`, [sId, sName, cat]);
  }

  const amiraSkills = [
    ['TypeScript', 'EXPERT'],
    ['Node.js', 'EXPERT'],
    ['PostgreSQL', 'ADVANCED'],
    ['Docker', 'ADVANCED'],
    ['Distributed Systems', 'ADVANCED'],
    ['React', 'ADVANCED'],
    ['Python', 'INTERMEDIATE'],
    ['Research Methodology', 'ADVANCED'],
    ['Academic Writing', 'ADVANCED']
  ];
  amiraSkills.forEach(([sName, prof], idx) => {
    const sId = skillMap.get(sName);
    if (sId) {
      runStmt(db, `INSERT INTO user_skills (id, user_id, skill_id, proficiency) VALUES (?, ?, ?, ?)`, [
        `usk_${idx + 1}`,
        'usr_applicant_1',
        sId,
        prof
      ]);
    }
  });

  // Seed Categories
  OPPORTUNITY_CATEGORIES.forEach((cat, idx) => {
    runStmt(
      db,
      `INSERT INTO opportunity_categories (id, slug, name, description) VALUES (?, ?, ?, ?)`,
      [`cat_${idx + 1}`, cat.slug, cat.label, cat.description]
    );
  });

  // Seed Companies
  for (const c of SEED_COMPANIES) {
    runStmt(
      db,
      `INSERT INTO companies (id, name, slug, official_email, website, country, city, industry, description, is_verified, approval_status, is_suspended, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        c.id,
        c.name,
        c.slug,
        c.officialEmail,
        c.website,
        c.country,
        c.city,
        c.industry,
        c.description,
        c.isVerified,
        c.approvalStatus,
        c.isSuspended,
        now,
        now
      ]
    );
  }

  runStmt(
    db,
    `INSERT INTO company_members (id, company_id, user_id, member_role, created_at) VALUES
     ('cm_1', 'comp_siemens_energy', 'usr_company_1', 'OWNER', ?),
     ('cm_2', 'comp_nordic_bio', 'usr_company_2', 'OWNER', ?)`,
    [now, now]
  );

  // Seed Opportunities
  let tagCounter = 1;
  let oppSkillCounter = 1;
  for (const opp of SEED_OPPORTUNITIES) {
    runStmt(
      db,
      `INSERT INTO opportunities (
        id, slug, title, organization_name, organization_verified, company_id, category_slug,
        type, country, city, work_mode, funding_type, compensation_text, salary_min, salary_max,
        currency, duration, deadline, published_at, status, is_featured, application_method,
        external_url, required_degree, minimum_gpa, eligible_nationalities, min_experience_years,
        field_of_study, summary, description, responsibilities_json, eligibility_json,
        benefits_json, required_documents_json, application_instructions, views_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        opp.id,
        opp.slug,
        opp.title,
        opp.organizationName,
        opp.organizationVerified ? 1 : 0,
        opp.companyId,
        opp.categorySlug,
        opp.type,
        opp.country,
        opp.city,
        opp.workMode,
        opp.fundingType,
        opp.compensationText,
        opp.salaryMin,
        opp.salaryMax,
        opp.currency,
        opp.duration,
        opp.deadline,
        opp.publishedAt,
        opp.status,
        opp.isFeatured ? 1 : 0,
        opp.applicationMethod,
        opp.externalUrl,
        opp.requiredDegree,
        opp.minimumGpa,
        opp.eligibleNationalities,
        opp.minExperienceYears,
        opp.fieldOfStudy,
        opp.summary,
        opp.description,
        JSON.stringify(opp.responsibilities),
        JSON.stringify(opp.eligibility),
        JSON.stringify(opp.benefits),
        JSON.stringify(opp.requiredDocuments),
        opp.applicationInstructions,
        opp.viewsCount,
        opp.publishedAt,
        opp.publishedAt
      ]
    );

    for (const tag of opp.tags) {
      runStmt(db, `INSERT INTO opportunity_tags (id, opportunity_id, tag) VALUES (?, ?, ?)`, [
        `otag_${tagCounter++}`,
        opp.id,
        tag
      ]);
    }

    for (const skName of opp.skills) {
      let sId = skillMap.get(skName);
      if (!sId) {
        sId = `sk_${skillIdx++}`;
        skillMap.set(skName, sId);
        runStmt(db, `INSERT INTO skills (id, name, category) VALUES (?, ?, 'TECHNICAL')`, [
          sId,
          skName
        ]);
      }
      const isMand = opp.mandatorySkills.includes(skName) ? 1 : 0;
      runStmt(
        db,
        `INSERT INTO opportunity_skills (id, opportunity_id, skill_id, is_mandatory) VALUES (?, ?, ?, ?)`,
        [`osk_${oppSkillCounter++}`, opp.id, sId, isMand]
      );
    }
  }

  // Seed Initial Applications, Saved Items, External Clicks & Notifications
  runStmt(
    db,
    `INSERT INTO applications (id, opportunity_id, user_id, cover_letter, cv_version_id, status, company_notes, created_at, updated_at)
     VALUES
     ('app_1', 'opp_munich_swe', 'usr_applicant_1', 'I have spent the past three years designing fault-tolerant TypeScript and PostgreSQL telemetry ingestion pipelines and completed an exchange thesis at TU Munich on distributed stream processing.', 'cv_v1', 'SHORTLISTED', 'Strong distributed telemetry background + TUM exchange experience. Invite to technical panel.', '2026-11-02T14:20:00.000Z', '2026-11-06T09:15:00.000Z'),
     ('app_2', 'opp_stockholm_internship', 'usr_applicant_2', 'As a Computational Biology researcher building clinical genomics pipelines in Python and TypeScript, I would be thrilled to join Nordic BioCompute Labs in Stockholm.', NULL, 'UNDER_REVIEW', 'Reviewing GitHub genomics repo.', '2026-11-04T11:00:00.000Z', '2026-11-04T11:00:00.000Z')`
  );

  runStmt(
    db,
    `INSERT INTO application_documents (id, application_id, file_name, file_type, file_size, storage_key, uploaded_at)
     VALUES ('doc_1', 'app_1', 'Amira_AlMansoor_Distributed_Systems_CV.pdf', 'application/pdf', 284120, 'secure://applications/app_1/cv.pdf', '2026-11-02T14:20:00.000Z')`
  );

  runStmt(
    db,
    `INSERT INTO saved_opportunities (id, user_id, opportunity_id, created_at) VALUES
     ('sav_1', 'usr_applicant_1', 'opp_eth_masters', '2026-11-03T10:00:00.000Z'),
     ('sav_2', 'usr_applicant_1', 'opp_canada_scholarship', '2026-11-04T16:00:00.000Z'),
     ('sav_3', 'usr_applicant_1', 'opp_remote_staff_product', '2026-11-06T12:00:00.000Z')`
  );

  runStmt(
    db,
    `INSERT INTO recently_viewed (id, user_id, opportunity_id, viewed_at) VALUES
     ('rv_1', 'usr_applicant_1', 'opp_munich_swe', '2026-11-08T18:20:00.000Z'),
     ('rv_2', 'usr_applicant_1', 'opp_eth_masters', '2026-11-08T17:45:00.000Z')`
  );

  runStmt(
    db,
    `INSERT INTO external_clicks (id, opportunity_id, user_id, referrer_path, clicked_at) VALUES
     ('clk_1', 'opp_canada_scholarship', 'usr_applicant_1', '/scholarships/fully-funded-scholarship-canada', '2026-11-05T09:00:00.000Z'),
     ('clk_2', 'opp_eth_masters', 'usr_applicant_1', '/scholarships/eth-zurich-excellence-masters-scholarship', '2026-11-06T14:00:00.000Z'),
     ('clk_3', 'opp_harvard_cert', NULL, '/certifications/harvard-cs50-web-programming-certificate', '2026-11-07T11:30:00.000Z')`
  );

  runStmt(
    db,
    `INSERT INTO notifications (id, user_id, type, title, message, action_url, is_read, created_at) VALUES
     ('notif_1', 'usr_applicant_1', 'APPLICATION_STATUS', 'Application Shortlisted — Siemens Grid Technologies', 'Your application for Senior Distributed Systems Engineer (Munich) has been shortlisted for technical review.', '/dashboard/applications', 0, '2026-11-06T09:15:00.000Z'),
     ('notif_2', 'usr_applicant_1', 'DEADLINE_REMINDER', 'Upcoming Deadline: ETH Zurich ESOP Master’s Scholarship', '36 days remaining before the December 15, 2026 deadline for ETH Zurich ESOP.', '/scholarships/eth-zurich-excellence-masters-scholarship', 0, '2026-11-08T08:00:00.000Z'),
     ('notif_3', 'usr_company_1', 'NEW_APPLICATION', 'New Candidate Application Received', 'Amira Al-Mansoor applied for Senior Distributed Systems Engineer (Munich).', '/company/applications', 0, '2026-11-02T14:20:00.000Z'),
     ('notif_4', 'usr_admin_1', 'COMPANY_VERIFICATION', 'Pending Organization Verification', 'Helvetia Clearing Systems (Zurich) requested verified employer status.', '/admin/companies', 0, '2026-11-05T10:00:00.000Z')`
  );

  // Seed Blog Categories & Guides
  const blogCats = [
    { id: 'bcat_1', slug: 'scholarship-strategy', name: 'Scholarship Strategy' },
    { id: 'bcat_2', slug: 'international-careers', name: 'International Careers' },
    { id: 'bcat_3', slug: 'remote-work', name: 'Remote Work' }
  ];
  for (const bc of blogCats) {
    runStmt(db, `INSERT INTO blog_categories (id, slug, name) VALUES (?, ?, ?)`, [
      bc.id,
      bc.slug,
      bc.name
    ]);
  }

  for (const bg of SEED_BLOG_GUIDES) {
    const catObj = blogCats.find((c) => c.slug === bg.categorySlug) || blogCats[0];
    runStmt(
      db,
      `INSERT INTO blog_posts (id, slug, title, excerpt, content, cover_image, author_name, author_role, reading_time, category_id, is_guide, published_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        bg.id,
        bg.slug,
        bg.title,
        bg.excerpt,
        bg.content,
        bg.coverImage,
        bg.authorName,
        bg.authorRole,
        bg.readingTime,
        catObj.id,
        bg.isGuide,
        bg.publishedAt,
        bg.publishedAt
      ]
    );
  }

  runStmt(
    db,
    `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, metadata, created_at)
     VALUES ('aud_1', 'usr_superadmin_1', 'VERIFY_COMPANY', 'COMPANY', 'comp_siemens_energy', '{"status":"APPROVED"}', '2026-10-28T08:00:00.000Z')`
  );
}

export function hydrateOpportunityRow(
  db: Database,
  row: Record<string, unknown>,
  currentUserId?: string | null
): OpportunityRecord {
  const oppId = String(row.id);

  const skillRows = queryAll<{ name: string; is_mandatory: number }>(
    db,
    `SELECT s.name, os.is_mandatory
     FROM opportunity_skills os
     JOIN skills s ON s.id = os.skill_id
     WHERE os.opportunity_id = ?`,
    [oppId]
  );

  const tagRows = queryAll<{ tag: string }>(
    db,
    `SELECT tag FROM opportunity_tags WHERE opportunity_id = ?`,
    [oppId]
  );

  const appCountRow = queryOne<{ cnt: number }>(
    db,
    `SELECT COUNT(*) as cnt FROM applications WHERE opportunity_id = ?`,
    [oppId]
  );

  const clickCountRow = queryOne<{ cnt: number }>(
    db,
    `SELECT COUNT(*) as cnt FROM external_clicks WHERE opportunity_id = ?`,
    [oppId]
  );

  let isSaved = false;
  if (currentUserId) {
    const savedRow = queryOne<{ id: string }>(
      db,
      `SELECT id FROM saved_opportunities WHERE user_id = ? AND opportunity_id = ?`,
      [currentUserId, oppId]
    );
    isSaved = Boolean(savedRow);
  }

  let companySlug: string | null = null;
  if (row.company_id) {
    const compRow = queryOne<{ slug: string }>(db, `SELECT slug FROM companies WHERE id = ?`, [
      String(row.company_id)
    ]);
    companySlug = compRow?.slug ?? null;
  }

  return {
    id: oppId,
    slug: String(row.slug),
    title: String(row.title),
    organizationName: String(row.organization_name),
    organizationLogo: row.organization_logo ? String(row.organization_logo) : null,
    organizationVerified: Boolean(row.organization_verified),
    companyId: row.company_id ? String(row.company_id) : null,
    companySlug,
    categorySlug: String(row.category_slug),
    type: row.type as OpportunityRecord['type'],
    country: String(row.country),
    city: String(row.city),
    workMode: row.work_mode as OpportunityRecord['workMode'],
    fundingType: row.funding_type as OpportunityRecord['fundingType'],
    compensationText: String(row.compensation_text),
    salaryMin: row.salary_min !== null ? Number(row.salary_min) : null,
    salaryMax: row.salary_max !== null ? Number(row.salary_max) : null,
    currency: String(row.currency || 'USD'),
    duration: String(row.duration),
    deadline: String(row.deadline),
    publishedAt: String(row.published_at),
    status: row.status as OpportunityRecord['status'],
    isFeatured: Boolean(row.is_featured),
    applicationMethod: (row.application_method as 'EXTERNAL' | 'INTERNAL') || 'EXTERNAL',
    externalUrl: row.external_url ? String(row.external_url) : null,
    requiredDegree: (row.required_degree as OpportunityRecord['requiredDegree']) || 'ANY',
    minimumGpa: row.minimum_gpa !== null ? Number(row.minimum_gpa) : null,
    eligibleNationalities: String(row.eligible_nationalities || 'ALL'),
    minExperienceYears: Number(row.min_experience_years || 0),
    fieldOfStudy: String(row.field_of_study || 'ALL'),
    summary: String(row.summary),
    description: String(row.description),
    responsibilities: safeJsonArray(row.responsibilities_json),
    eligibility: safeJsonArray(row.eligibility_json),
    benefits: safeJsonArray(row.benefits_json),
    requiredDocuments: safeJsonArray(row.required_documents_json),
    applicationInstructions: String(row.application_instructions),
    skills: skillRows.map((s) => s.name),
    mandatorySkills: skillRows.filter((s) => Boolean(s.is_mandatory)).map((s) => s.name),
    tags: tagRows.map((t) => t.tag),
    viewsCount: Number(row.views_count || 0),
    applicationsCount: Number(appCountRow?.cnt || 0),
    externalClicksCount: Number(clickCountRow?.cnt || 0),
    isSaved
  };
}

function safeJsonArray<T = string>(raw: unknown): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getFullApplicantProfile(db: Database, userId: string): FullApplicantProfile | null {
  const userRow = queryOne<Record<string, unknown>>(
    db,
    `SELECT id, email, full_name, role, country,
            email_verified, email_verified_at,
            phone_verified, is_legacy_account, onboarding_status
     FROM users WHERE id = ? AND deleted_at IS NULL`,
    [userId]
  );
  if (!userRow) return null;

  let profRow = queryOne<Record<string, unknown>>(
    db,
    `SELECT * FROM user_profiles WHERE user_id = ?`,
    [userId]
  );
  if (!profRow) {
    const now = new Date().toISOString();
    runStmt(
      db,
      `INSERT INTO user_profiles (
         id, user_id, nationality, highest_degree, field_of_study, years_of_experience, updated_at
       ) VALUES (?, ?, NULL, NULL, NULL, NULL, ?)`,
      [`prof_${crypto.randomUUID()}`, userId, now]
    );
    profRow = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM user_profiles WHERE user_id = ?`,
      [userId]
    )!;
  }

  let prefRow = queryOne<Record<string, unknown>>(
    db,
    `SELECT * FROM user_preferences WHERE user_id = ?`,
    [userId]
  );
  if (!prefRow) {
    const now = new Date().toISOString();
    runStmt(
      db,
      `INSERT INTO user_preferences (id, user_id, preferred_countries, preferred_types, career_interests, updated_at)
       VALUES (?, ?, '', '', '', ?)`,
      [`pref_${crypto.randomUUID()}`, userId, now]
    );
    prefRow = queryOne<Record<string, unknown>>(
      db,
      `SELECT * FROM user_preferences WHERE user_id = ?`,
      [userId]
    )!;
  }

  const educations = queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM education WHERE user_id = ? ORDER BY graduation_year DESC`,
    [userId]
  ).map((e) => ({
    id: String(e.id),
    institution: String(e.institution),
    degree: String(e.degree),
    major: String(e.major),
    fieldOfStudy: String(e.field_of_study),
    graduationYear: Number(e.graduation_year),
    gpa: String(e.gpa || ''),
    achievements: String(e.achievements || '')
  }));

  const experiences = queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM experiences WHERE user_id = ? ORDER BY start_date DESC`,
    [userId]
  ).map((x) => ({
    id: String(x.id),
    company: String(x.company),
    jobTitle: String(x.job_title),
    startDate: String(x.start_date),
    endDate: String(x.end_date || 'Present'),
    description: String(x.description),
    achievements: String(x.achievements || '')
  }));

  const skills = queryAll<Record<string, unknown>>(
    db,
    `SELECT us.id, s.name, s.category, us.proficiency
     FROM user_skills us
     JOIN skills s ON s.id = us.skill_id
     WHERE us.user_id = ?`,
    [userId]
  ).map((s) => ({
    id: String(s.id),
    name: String(s.name),
    category: (String(s.category) === 'SOFT' ? 'SOFT' : 'TECHNICAL') as 'TECHNICAL' | 'SOFT',
    proficiency: (s.proficiency as 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT') || 'ADVANCED'
  }));

  const languages = queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM languages WHERE user_id = ?`,
    [userId]
  ).map((l) => ({
    id: String(l.id),
    name: String(l.name),
    proficiency: (l.proficiency as 'BASIC' | 'CONVERSATIONAL' | 'FLUENT' | 'NATIVE') || 'FLUENT'
  }));

  const certifications = queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM certifications WHERE user_id = ? ORDER BY issue_year DESC`,
    [userId]
  ).map((c) => ({
    id: String(c.id),
    name: String(c.name),
    issuer: String(c.issuer),
    issueYear: Number(c.issue_year),
    credentialUrl: String(c.credential_url || '')
  }));

  const cvVersions = queryAll<Record<string, unknown>>(
    db,
    `SELECT * FROM cv_versions WHERE user_id = ? ORDER BY is_default DESC, updated_at DESC`,
    [userId]
  ).map((v) => ({
    id: String(v.id),
    title: String(v.title),
    targetTrack: String(v.target_track),
    summary: String(v.summary),
    skillsCsv: String(v.skills_csv),
    isDefault: Boolean(v.is_default),
    updatedAt: String(v.updated_at)
  }));

  const user: AuthUser = {
    id: String(userRow.id),
    email: String(userRow.email),
    fullName: String(userRow.full_name),
    role: userRow.role as AuthUser['role'],
    country: String(userRow.country),
    emailVerified: Boolean(userRow.email_verified),
    emailVerifiedAt: userRow.email_verified_at ? String(userRow.email_verified_at) : null,
    phoneVerified: Boolean(userRow.phone_verified),
    isLegacyAccount: Boolean(userRow.is_legacy_account),
    onboardingStatus: (userRow.onboarding_status as AuthUser['onboardingStatus']) || undefined
  };

  // Compute authentic profile completion percentage
  let points = 15; // Account created
  if (profRow.headline && String(profRow.headline).length > 5) points += 15;
  if (profRow.summary && String(profRow.summary).length > 20) points += 15;
  if (educations.length > 0) points += 15;
  if (experiences.length > 0) points += 15;
  if (skills.length >= 3) points += 15;
  if (languages.length > 0 || cvVersions.length > 0) points += 10;

  return {
    user,
    headline: String(profRow.headline || ''),
    photoUrl: String(profRow.photo_url || ''),
    phone: String(profRow.phone || ''),
    city: String(profRow.city || ''),
    nationality:
      profRow.nationality !== null &&
      profRow.nationality !== undefined &&
      String(profRow.nationality).trim() !== ''
        ? String(profRow.nationality)
        : null,
    summary: String(profRow.summary || ''),
    gpa: profRow.gpa !== null && profRow.gpa !== undefined ? Number(profRow.gpa) : null,
    highestDegree:
      profRow.highest_degree !== null &&
      profRow.highest_degree !== undefined &&
      String(profRow.highest_degree).trim() !== ''
        ? (String(profRow.highest_degree) as FullApplicantProfile['highestDegree'])
        : null,
    fieldOfStudy:
      profRow.field_of_study !== null &&
      profRow.field_of_study !== undefined &&
      String(profRow.field_of_study).trim() !== ''
        ? String(profRow.field_of_study)
        : null,
    yearsOfExperience:
      profRow.years_of_experience !== null && profRow.years_of_experience !== undefined
        ? Number(profRow.years_of_experience)
        : null,
    portfolioUrl: String(profRow.portfolio_url || ''),
    linkedinUrl: String(profRow.linkedin_url || ''),
    githubUrl: String(profRow.github_url || ''),
    projects: safeJsonArray(profRow.projects_json),
    awards: safeJsonArray(profRow.awards_json),
    publications: safeJsonArray(profRow.publications_json),
    visibility: (profRow.visibility as FullApplicantProfile['visibility']) || 'COMPANIES_ONLY',
    cvFileUrl: String(profRow.cv_file_url || ''),
    completionPercentage: Math.min(100, points),
    educations,
    experiences,
    skills,
    languages,
    certifications,
    cvVersions,
    preferences: {
      preferredCountries: String(prefRow.preferred_countries || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      preferredTypes: String(prefRow.preferred_types || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as FullApplicantProfile['preferences']['preferredTypes'],
      careerInterests: String(prefRow.career_interests || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      fundingRequirement: String(prefRow.funding_requirement || 'ANY'),
      remoteOnly: Boolean(prefRow.remote_only),
      emailAlerts: Boolean(prefRow.email_alerts),
      deadlineReminders: Boolean(prefRow.deadline_reminders),
      statusNotifications: Boolean(prefRow.status_notifications)
    }
  };
}
