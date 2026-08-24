/**
 * Schema and migrations for landrop.db.
 *
 * Migrations are forward-only and numbered. Each runs inside a transaction, so
 * a failure leaves the database on the previous version rather than half-built.
 */

import { openDatabase } from './driver.js';

const MIGRATIONS = [
  {
    version: 1,
    name: 'jobs, trash and the audit log',
    sql: `
      CREATE TABLE jobs (
        id           TEXT PRIMARY KEY,
        kind         TEXT    NOT NULL,
        state        TEXT    NOT NULL,
        device_id    TEXT,
        request      TEXT    NOT NULL,
        progress     TEXT    NOT NULL,
        errors       TEXT    NOT NULL DEFAULT '[]',
        -- Source paths already finished, so an interrupted job can resume
        -- without redoing them (§5).
        completed    TEXT    NOT NULL DEFAULT '[]',
        result       TEXT,
        undo         TEXT,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        finished_at  INTEGER
      );
      CREATE INDEX idx_jobs_created ON jobs (created_at DESC);
      CREATE INDEX idx_jobs_state   ON jobs (state);

      -- One row per deleted item. original_path is what makes restore exact.
      CREATE TABLE trash (
        id            TEXT PRIMARY KEY,
        root_id       TEXT    NOT NULL,
        original_path TEXT    NOT NULL,
        stored_path   TEXT    NOT NULL,
        name          TEXT    NOT NULL,
        is_dir        INTEGER NOT NULL,
        size          INTEGER NOT NULL,
        deleted_at    INTEGER NOT NULL,
        job_id        TEXT
      );
      CREATE INDEX idx_trash_deleted ON trash (deleted_at DESC);
      CREATE INDEX idx_trash_root    ON trash (root_id);

      -- §3.7: every mutating operation appends here.
      CREATE TABLE ops_log (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        ts        INTEGER NOT NULL,
        device_id TEXT,
        action    TEXT    NOT NULL,
        paths     TEXT    NOT NULL,
        result    TEXT    NOT NULL,
        detail    TEXT
      );
      CREATE INDEX idx_ops_log_ts ON ops_log (ts DESC);
    `,
  },
  {
    version: 2,
    name: 'resumable upload sessions',
    sql: `
      -- Which chunks have arrived is NOT stored here. It is read from the
      -- chunk directory instead, so there is one source of truth: a row
      -- claiming a chunk that is not on disk would corrupt the assembled file.
      CREATE TABLE uploads (
        id            TEXT PRIMARY KEY,
        root_id       TEXT    NOT NULL,
        dest_path     TEXT    NOT NULL,
        name          TEXT    NOT NULL,
        size          INTEGER NOT NULL,
        chunk_size    INTEGER NOT NULL,
        total_chunks  INTEGER NOT NULL,
        client_id     TEXT,
        device_id     TEXT,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        completed_at  INTEGER
      );
      CREATE INDEX idx_uploads_updated ON uploads (updated_at);
      -- Lets a client that lost its uploadId find its own session again.
      CREATE INDEX idx_uploads_client  ON uploads (client_id, root_id, dest_path, name);
    `,
  },
  {
    version: 3,
    name: 'paired devices and server secrets',
    sql: `
      -- §1: a server-side revocation table. Revoking sets revoked_at, and every
      -- request re-reads the row, so a revoked token stops working immediately
      -- rather than at its 90-day expiry.
      CREATE TABLE devices (
        id         TEXT PRIMARY KEY,
        name       TEXT    NOT NULL,
        platform   TEXT    NOT NULL,
        scopes     TEXT    NOT NULL,
        paired_at  INTEGER NOT NULL,
        last_seen  INTEGER NOT NULL,
        revoked_at INTEGER,
        paired_ip  TEXT
      );
      CREATE INDEX idx_devices_last_seen ON devices (last_seen DESC);

      -- The JWT signing key lives here so restarting the server does not sign
      -- every paired device out.
      CREATE TABLE server_settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: 'clipboard, sends, shares, favorites and recents',
    sql: `
      -- One clipboard for the whole network, hence the single-row constraint.
      CREATE TABLE clipboard (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        kind          TEXT    NOT NULL,
        mode          TEXT    NOT NULL,
        items         TEXT    NOT NULL,
        source_device TEXT,
        updated_at    INTEGER NOT NULL
      );

      -- A push to another device, kept until that device acknowledges it so a
      -- phone that was asleep still receives what was sent.
      CREATE TABLE sends (
        id             TEXT PRIMARY KEY,
        to_device_id   TEXT    NOT NULL,
        from_device_id TEXT,
        refs           TEXT    NOT NULL,
        note           TEXT,
        created_at     INTEGER NOT NULL,
        delivered_at   INTEGER
      );
      CREATE INDEX idx_sends_to ON sends (to_device_id, delivered_at);

      -- §3.8: public links are read-only, single-path scoped, expiring, and
      -- optionally password-gated. The token IS the credential.
      CREATE TABLE shares (
        token          TEXT PRIMARY KEY,
        root_id        TEXT    NOT NULL,
        path           TEXT    NOT NULL,
        password_hash  TEXT,
        allow_download INTEGER NOT NULL DEFAULT 1,
        expires_at     INTEGER,
        created_at     INTEGER NOT NULL,
        created_by     TEXT,
        hits           INTEGER NOT NULL DEFAULT 0,
        last_hit_at    INTEGER
      );
      CREATE INDEX idx_shares_created ON shares (created_at DESC);

      CREATE TABLE favorites (
        id         TEXT PRIMARY KEY,
        root_id    TEXT    NOT NULL,
        path       TEXT    NOT NULL,
        label      TEXT    NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (root_id, path)
      );

      -- One row per path; opening it again bumps the timestamp rather than
      -- filling the list with the same file.
      CREATE TABLE recents (
        root_id   TEXT    NOT NULL,
        path      TEXT    NOT NULL,
        name      TEXT    NOT NULL,
        is_dir    INTEGER NOT NULL,
        at        INTEGER NOT NULL,
        device_id TEXT,
        PRIMARY KEY (root_id, path)
      );
      CREATE INDEX idx_recents_at ON recents (at DESC);
    `,
  },
  {
    version: 5,
    name: 'sync pairs and the sync index',
    sql: `
      CREATE TABLE sync_pairs (
        id                TEXT PRIMARY KEY,
        name              TEXT    NOT NULL,
        local_root        TEXT    NOT NULL,
        local_path        TEXT    NOT NULL,
        -- Reserved for federation. §10 describes pairs against a remote
        -- device, but a LANDROP client does not serve files, so today both
        -- sides are roots this server can reach and this stays NULL.
        remote_device_id  TEXT,
        remote_root       TEXT    NOT NULL,
        remote_path       TEXT    NOT NULL,
        mode              TEXT    NOT NULL,
        propagate_deletes INTEGER NOT NULL DEFAULT 0,
        enabled           INTEGER NOT NULL DEFAULT 1,
        created_at        INTEGER NOT NULL,
        last_run_at       INTEGER,
        last_result       TEXT
      );

      -- What was on each side at the end of the last successful pass. This is
      -- what lets the delta tell a deletion from a creation (§10).
      CREATE TABLE sync_index (
        pair_id TEXT    NOT NULL,
        path    TEXT    NOT NULL,
        size    INTEGER NOT NULL,
        mtime   INTEGER NOT NULL,
        is_dir  INTEGER NOT NULL DEFAULT 0,
        -- Computed lazily, only when a conflict needs settling (§10).
        sha256  TEXT,
        seen_at INTEGER NOT NULL,
        PRIMARY KEY (pair_id, path)
      );
    `,
  },
];

export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)');
  const current = db.get('SELECT MAX(version) AS v FROM schema_version')?.v ?? 0;

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.run('INSERT INTO schema_version (version) VALUES (?)', migration.version);
    });
  }
  return db.get('SELECT MAX(version) AS v FROM schema_version')?.v ?? 0;
}

/**
 * @param {string} file
 * @returns {ReturnType<typeof openDatabase>}
 */
export function openLandropDb(file) {
  const db = openDatabase(file);
  migrate(db);
  return db;
}
