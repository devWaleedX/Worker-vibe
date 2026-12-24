import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import initSqlJs from 'sql.js';
import {
  REGISTRATION_FEE_AMOUNT_CENTS,
  REGISTRATION_FEE_CURRENCY,
  isRegistrationFeeExemptAccount,
  isRegistrationFeePaid,
  type AuthUser,
  type RegistrationFeeMode,
  type RegistrationFeeStatus
} from '../src/shared/types.ts';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-reg-fee-foundation-test-'));
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(tmpDir, 'node_modules'), 'dir');
process.chdir(tmpDir);

function assertThrowsDb(fn: () => void, message: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof Error, `${message} (expected Error)`);
    return true;
  }, message);
}

async function runTests() {
  try {
    // 1. Shared constants, types, and pure helper invariants
    assert.equal(REGISTRATION_FEE_AMOUNT_CENTS, 100);
    assert.equal(REGISTRATION_FEE_CURRENCY, 'USD');

    // DEMO_COMPLETED must NEVER be treated as PAID
    assert.equal(isRegistrationFeePaid('UNPAID', 'NONE'), false);
    assert.equal(isRegistrationFeePaid('DEMO_COMPLETED', 'DEMO'), false);
    assert.equal(isRegistrationFeePaid('PAID', 'DEMO'), false);
    assert.equal(isRegistrationFeePaid('PAID', 'NONE'), false);
    assert.equal(isRegistrationFeePaid('DEMO_COMPLETED', 'LIVE'), false);
    assert.equal(isRegistrationFeePaid('DEMO_COMPLETED', 'NONE'), false);
    assert.equal(isRegistrationFeePaid('UNPAID', 'DEMO'), false);
    assert.equal(isRegistrationFeePaid('UNPAID', 'LIVE'), false);
    assert.equal(isRegistrationFeePaid(undefined, undefined), false);
    assert.equal(isRegistrationFeePaid(null, null), false);
    assert.equal(isRegistrationFeePaid('PAID', 'LIVE'), true);

    // Exemption rules: legacy Workers, Company, Admin, Super Admin are exempt
    assert.equal(isRegistrationFeeExemptAccount({ role: 'USER', isLegacyAccount: false }), false);
    assert.equal(isRegistrationFeeExemptAccount({ role: 'USER' }), false);
    assert.equal(isRegistrationFeeExemptAccount({ role: 'USER', isLegacyAccount: true }), true);
    assert.equal(isRegistrationFeeExemptAccount({ role: 'COMPANY', isLegacyAccount: false }), true);
    assert.equal(isRegistrationFeeExemptAccount({ role: 'ADMIN', isLegacyAccount: false }), true);
    assert.equal(isRegistrationFeeExemptAccount({ role: 'SUPER_ADMIN', isLegacyAccount: false }), true);

    // Optional AuthUser typing remains backward-compatible
    const sampleUser: AuthUser = {
      id: 'u-typed',
      email: 'worker@example.com',
      fullName: 'Sample Worker',
      role: 'USER',
      country: 'Global',
      emailVerified: true,
      registrationFeeStatus: 'UNPAID',
      registrationFeeMode: 'NONE',
      registrationFeeAmountCents: REGISTRATION_FEE_AMOUNT_CENTS,
      registrationFeeCurrency: REGISTRATION_FEE_CURRENCY,
      registrationFeeUpdatedAt: null
    };
    assert.equal(isRegistrationFeePaid(sampleUser.registrationFeeStatus, sampleUser.registrationFeeMode), false);

    // 2. Fresh database schema created via getDb()
    const dbMod = await import('../src/server/db.ts');
    const db = await dbMod.getDb();

    assert.ok(
      fs.existsSync(path.join(tmpDir, 'data', 'global_opportunity_hub.sqlite')),
      'Tests must execute on an isolated temporary SQLite database'
    );

    const cols = dbMod.queryAll<{ name: string; dflt_value: string | null }>(
      db,
      `PRAGMA table_info(users)`
    );
    const colMap = new Map(cols.map((c) => [c.name, c.dflt_value]));

    assert.ok(colMap.has('registration_fee_status'), 'Missing registration_fee_status');
    assert.ok(colMap.has('registration_fee_mode'), 'Missing registration_fee_mode');
    assert.ok(colMap.has('registration_fee_amount_cents'), 'Missing registration_fee_amount_cents');
    assert.ok(colMap.has('registration_fee_currency'), 'Missing registration_fee_currency');
    assert.ok(colMap.has('registration_fee_updated_at'), 'Missing registration_fee_updated_at');

    assert.equal(colMap.get('registration_fee_status'), "'UNPAID'");
    assert.equal(colMap.get('registration_fee_mode'), "'NONE'");
    assert.equal(colMap.get('registration_fee_amount_cents'), '100');
    assert.equal(colMap.get('registration_fee_currency'), "'USD'");

    const indexes = dbMod.queryAll<{ name: string }>(
      db,
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_users_registration_fee'`
    );
    assert.equal(indexes.length, 1, 'idx_users_registration_fee must exist');

    const triggers = dbMod.queryAll<{ name: string }>(
      db,
      `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_users_reg_fee_insert', 'trg_users_reg_fee_update')`
    );
    assert.equal(triggers.length, 2, 'Both registration fee invariant triggers must exist');

    // Default values on newly inserted Worker row
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO users (
        id, email, password_hash, full_name, role, country,
        email_verified, phone_verified, is_legacy_account, onboarding_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'USER', 'Global', 1, 1, 0, 'VERIFIED_PENDING_ONBOARDING', ?, ?)`,
      ['fee-worker-1', 'fee-worker-1@example.com', 'hash', 'Fee Worker One', now, now]
    );

    const inserted = dbMod.queryOne<{
      registration_fee_status: RegistrationFeeStatus;
      registration_fee_mode: RegistrationFeeMode;
      registration_fee_amount_cents: number;
      registration_fee_currency: string;
      registration_fee_updated_at: string | null;
      onboarding_status: string;
    }>(
      db,
      `SELECT
        registration_fee_status,
        registration_fee_mode,
        registration_fee_amount_cents,
        registration_fee_currency,
        registration_fee_updated_at,
        onboarding_status
      FROM users WHERE id = ?`,
      ['fee-worker-1']
    );
    assert.ok(inserted);
    assert.equal(inserted.registration_fee_status, 'UNPAID');
    assert.equal(inserted.registration_fee_mode, 'NONE');
    assert.equal(inserted.registration_fee_amount_cents, 100);
    assert.equal(inserted.registration_fee_currency, 'USD');
    assert.equal(inserted.registration_fee_updated_at, null);
    assert.equal(inserted.onboarding_status, 'VERIFIED_PENDING_ONBOARDING');
    assert.notEqual(inserted.onboarding_status, 'COMPLETED');

    // Single-column CHECK constraints reject invalid values
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_status = 'UNKNOWN' WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Invalid registration_fee_status must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_mode = 'TEST' WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Invalid registration_fee_mode must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_currency = 'EUR' WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Non-USD registration_fee_currency must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_amount_cents = 0 WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Zero registration_fee_amount_cents must be rejected'
    );
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_amount_cents = -100 WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Negative registration_fee_amount_cents must be rejected'
    );

    // Invalid (status, mode) pairs rejected on INSERT and UPDATE
    const invalidPairs: Array<[RegistrationFeeStatus, RegistrationFeeMode]> = [
      ['PAID', 'DEMO'],
      ['PAID', 'NONE'],
      ['DEMO_COMPLETED', 'LIVE'],
      ['DEMO_COMPLETED', 'NONE'],
      ['UNPAID', 'DEMO'],
      ['UNPAID', 'LIVE']
    ];

    for (const [status, mode] of invalidPairs) {
      assertThrowsDb(
        () =>
          db.run(
            `INSERT INTO users (
              id, email, password_hash, full_name, role, country,
              registration_fee_status, registration_fee_mode,
              created_at, updated_at
            ) VALUES (?, ?, 'hash', 'Bad Pair', 'USER', 'Global', ?, ?, ?, ?)`,
            [`bad-${status}-${mode}`, `bad-${status}-${mode}@example.com`, status, mode, now, now]
          ),
        `INSERT with invalid pair (${status}, ${mode}) must be rejected`
      );

      assertThrowsDb(
        () =>
          db.run(
            `UPDATE users SET registration_fee_status = ?, registration_fee_mode = ? WHERE id = ?`,
            [status, mode, 'fee-worker-1']
          ),
        `UPDATE with invalid pair (${status}, ${mode}) must be rejected`
      );
    }

    // Valid pair: DEMO_COMPLETED / DEMO (still NOT paid, onboarding NOT completed)
    const demoTime = '2026-12-24T01:30:00.000Z';
    db.run(
      `UPDATE users
       SET registration_fee_status = 'DEMO_COMPLETED',
           registration_fee_mode = 'DEMO',
           registration_fee_updated_at = ?
       WHERE id = ?`,
      [demoTime, 'fee-worker-1']
    );

    const demoRow = dbMod.queryOne<{
      registration_fee_status: RegistrationFeeStatus;
      registration_fee_mode: RegistrationFeeMode;
      registration_fee_updated_at: string | null;
      onboarding_status: string;
    }>(
      db,
      `SELECT registration_fee_status, registration_fee_mode, registration_fee_updated_at, onboarding_status
       FROM users WHERE id = ?`,
      ['fee-worker-1']
    );
    assert.ok(demoRow);
    assert.equal(demoRow.registration_fee_status, 'DEMO_COMPLETED');
    assert.equal(demoRow.registration_fee_mode, 'DEMO');
    assert.equal(demoRow.registration_fee_updated_at, demoTime);
    assert.equal(isRegistrationFeePaid(demoRow.registration_fee_status, demoRow.registration_fee_mode), false);
    assert.notEqual(demoRow.onboarding_status, 'COMPLETED');

    // Valid pair: changing status alone without matching mode fails
    assertThrowsDb(
      () =>
        db.run(
          `UPDATE users SET registration_fee_status = 'PAID' WHERE id = ?`,
          ['fee-worker-1']
        ),
      'Promoting DEMO_COMPLETED to PAID without LIVE mode must be rejected'
    );

    // Valid pair: PAID / LIVE (reserved for future gateway)
    const liveTime = '2026-12-24T01:35:00.000Z';
    db.run(
      `UPDATE users
       SET registration_fee_status = 'PAID',
           registration_fee_mode = 'LIVE',
           registration_fee_updated_at = ?
       WHERE id = ?`,
      [liveTime, 'fee-worker-1']
    );
    const liveRow = dbMod.queryOne<{
      registration_fee_status: RegistrationFeeStatus;
      registration_fee_mode: RegistrationFeeMode;
      registration_fee_updated_at: string | null;
    }>(
      db,
      `SELECT registration_fee_status, registration_fee_mode, registration_fee_updated_at
       FROM users WHERE id = ?`,
      ['fee-worker-1']
    );
    assert.ok(liveRow);
    assert.equal(liveRow.registration_fee_status, 'PAID');
    assert.equal(liveRow.registration_fee_mode, 'LIVE');
    assert.equal(liveRow.registration_fee_updated_at, liveTime);
    assert.equal(isRegistrationFeePaid(liveRow.registration_fee_status, liveRow.registration_fee_mode), true);

    // Direct INSERT with valid DEMO_COMPLETED / DEMO succeeds
    db.run(
      `INSERT INTO users (
        id, email, password_hash, full_name, role, country,
        registration_fee_status, registration_fee_mode, registration_fee_updated_at,
        created_at, updated_at
      ) VALUES ('fee-demo-insert', 'fee-demo-insert@example.com', 'hash', 'Demo Insert', 'USER', 'Global', 'DEMO_COMPLETED', 'DEMO', ?, ?, ?)`,
      [demoTime, now, now]
    );

    // 3. Idempotent migration of a pre-existing DB without registration_fee_* columns
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        path.resolve(origCwd, 'node_modules', 'sql.js', 'dist', file)
    });

    // Empty database without users table safely returns false
    const emptyDb = new SQL.Database();
    assert.equal(dbMod.ensureRegistrationFeeSchema(emptyDb), false);
    emptyDb.close();

    const legacyDb = new SQL.Database();
    legacyDb.run(`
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
        is_suspended INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
      );
    `);

    const seedRows = [
      ['legacy-w', 'legacy-w@example.com', 'USER', 1, 1, 0, 'LEGACY_PHONE_PENDING'],
      ['new-w', 'new-w@example.com', 'USER', 0, 1, 1, 'VERIFIED_PENDING_ONBOARDING'],
      ['comp-1', 'comp@example.com', 'COMPANY', 1, 1, 0, 'NOT_APPLICABLE'],
      ['admin-1', 'admin@example.com', 'ADMIN', 1, 1, 0, 'NOT_APPLICABLE'],
      ['super-1', 'super@example.com', 'SUPER_ADMIN', 1, 1, 0, 'NOT_APPLICABLE']
    ] as const;

    for (const [id, email, role, isLegacy, emailVerified, phoneVerified, onboarding] of seedRows) {
      legacyDb.run(
        `INSERT INTO users (
          id, email, password_hash, full_name, role, country,
          email_verified, phone_verified, is_legacy_account, onboarding_status,
          created_at, updated_at
        ) VALUES (?, ?, 'hash', ?, ?, 'Global', ?, ?, ?, ?, ?, ?)`,
        [id, email, id, role, emailVerified, phoneVerified, isLegacy, onboarding, now, now]
      );
    }

    assert.equal(dbMod.ensureRegistrationFeeSchema(legacyDb), true, 'First migration run must report changes');
    assert.equal(dbMod.ensureRegistrationFeeSchema(legacyDb), false, 'Second migration run must be a no-op');

    const migratedRows = dbMod.queryAll<{
      id: string;
      role: string;
      is_legacy_account: number;
      email_verified: number;
      phone_verified: number;
      onboarding_status: string;
      registration_fee_status: RegistrationFeeStatus;
      registration_fee_mode: RegistrationFeeMode;
      registration_fee_amount_cents: number;
      registration_fee_currency: string;
      registration_fee_updated_at: string | null;
    }>(
      legacyDb,
      `SELECT
        id, role, is_legacy_account, email_verified, phone_verified, onboarding_status,
        registration_fee_status, registration_fee_mode, registration_fee_amount_cents,
        registration_fee_currency, registration_fee_updated_at
      FROM users ORDER BY id`
    );

    assert.equal(migratedRows.length, seedRows.length);
    for (const row of migratedRows) {
      const expected = seedRows.find((s) => s[0] === row.id);
      assert.ok(expected);
      assert.equal(row.role, expected[2]);
      assert.equal(row.is_legacy_account, expected[3]);
      assert.equal(row.email_verified, expected[4]);
      assert.equal(row.phone_verified, expected[5]);
      assert.equal(row.onboarding_status, expected[6]);
      assert.notEqual(row.onboarding_status, 'COMPLETED');
      assert.equal(row.registration_fee_status, 'UNPAID');
      assert.equal(row.registration_fee_mode, 'NONE');
      assert.equal(row.registration_fee_amount_cents, 100);
      assert.equal(row.registration_fee_currency, 'USD');
      assert.equal(row.registration_fee_updated_at, null);
    }

    // Triggers also guard migrated tables
    assertThrowsDb(
      () =>
        legacyDb.run(
          `UPDATE users SET registration_fee_status = 'DEMO_COMPLETED', registration_fee_mode = 'LIVE' WHERE id = 'new-w'`
        ),
      'Migrated DB must reject DEMO_COMPLETED/LIVE'
    );
    assertThrowsDb(
      () =>
        legacyDb.run(
          `UPDATE users SET registration_fee_status = 'PAID', registration_fee_mode = 'DEMO' WHERE id = 'new-w'`
        ),
      'Migrated DB must reject PAID/DEMO'
    );

    legacyDb.close();
    console.log('PASS: registrationFeeFoundation tests');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
