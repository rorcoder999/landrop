/**
 * Row <-> object mapping for jobs, trash and the audit log.
 *
 * Kept together because they share one database handle and one set of JSON
 * column conventions; kept out of the engine so the engine deals in objects.
 */

/* ------------------------------------------------------------------ *
 * Jobs
 * ------------------------------------------------------------------ */

const jobFromRow = (row) =>
  row && {
    id: row.id,
    kind: row.kind,
    state: row.state,
    deviceId: row.device_id,
    request: JSON.parse(row.request),
    progress: JSON.parse(row.progress),
    errors: JSON.parse(row.errors),
    completed: JSON.parse(row.completed),
    result: row.result ? JSON.parse(row.result) : null,
    undo: row.undo ? JSON.parse(row.undo) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };

export function createJobsRepo(db) {
  return {
    insert(job) {
      db.run(
        `INSERT INTO jobs (id, kind, state, device_id, request, progress, errors, completed,
                           result, undo, created_at, updated_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        job.id,
        job.kind,
        job.state,
        job.deviceId ?? null,
        JSON.stringify(job.request),
        JSON.stringify(job.progress),
        JSON.stringify(job.errors ?? []),
        JSON.stringify(job.completed ?? []),
        job.result === null || job.result === undefined ? null : JSON.stringify(job.result),
        job.undo ? JSON.stringify(job.undo) : null,
        job.createdAt,
        job.updatedAt,
        job.finishedAt ?? null,
      );
    },

    update(job) {
      db.run(
        `UPDATE jobs SET state = ?, progress = ?, errors = ?, completed = ?, result = ?,
                         undo = ?, updated_at = ?, finished_at = ?
         WHERE id = ?`,
        job.state,
        JSON.stringify(job.progress),
        JSON.stringify(job.errors ?? []),
        JSON.stringify(job.completed ?? []),
        job.result === null || job.result === undefined ? null : JSON.stringify(job.result),
        job.undo ? JSON.stringify(job.undo) : null,
        job.updatedAt,
        job.finishedAt ?? null,
        job.id,
      );
    },

    get: (id) => jobFromRow(db.get('SELECT * FROM jobs WHERE id = ?', id)),

    /** Jobs that were mid-flight when the process stopped. */
    unfinished: () =>
      db
        .all(
          `SELECT * FROM jobs
           WHERE state IN ('queued', 'running', 'paused', 'awaiting_decision')
           ORDER BY created_at ASC`,
        )
        .map(jobFromRow),

    recentFinished: (limit) =>
      db
        .all(
          `SELECT * FROM jobs
           WHERE state IN ('done', 'partial', 'failed', 'cancelled')
           ORDER BY COALESCE(finished_at, updated_at) DESC
           LIMIT ?`,
          limit,
        )
        .map(jobFromRow),
  };
}

/* ------------------------------------------------------------------ *
 * Trash
 * ------------------------------------------------------------------ */

const trashFromRow = (row) =>
  row && {
    id: row.id,
    root: row.root_id,
    originalPath: row.original_path,
    storedPath: row.stored_path,
    name: row.name,
    isDir: row.is_dir === 1,
    size: row.size,
    deletedAt: row.deleted_at,
    jobId: row.job_id,
  };

export function createTrashRepo(db) {
  return {
    insert(item) {
      db.run(
        `INSERT INTO trash (id, root_id, original_path, stored_path, name, is_dir, size,
                            deleted_at, job_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        item.id,
        item.root,
        item.originalPath,
        item.storedPath,
        item.name,
        item.isDir,
        item.size,
        item.deletedAt,
        item.jobId ?? null,
      );
    },

    get: (id) => trashFromRow(db.get('SELECT * FROM trash WHERE id = ?', id)),

    list: () =>
      db.all('SELECT * FROM trash ORDER BY deleted_at DESC').map(trashFromRow),

    listByRoot: (rootId) =>
      db
        .all('SELECT * FROM trash WHERE root_id = ? ORDER BY deleted_at DESC', rootId)
        .map(trashFromRow),

    remove: (id) => db.run('DELETE FROM trash WHERE id = ?', id),

    clear: () => db.run('DELETE FROM trash'),
  };
}

/* ------------------------------------------------------------------ *
 * Uploads
 * ------------------------------------------------------------------ */

const uploadFromRow = (row) =>
  row && {
    id: row.id,
    root: row.root_id,
    destPath: row.dest_path,
    name: row.name,
    size: row.size,
    chunkSize: row.chunk_size,
    totalChunks: row.total_chunks,
    clientId: row.client_id,
    deviceId: row.device_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };

export function createUploadsRepo(db) {
  return {
    insert(upload) {
      db.run(
        `INSERT INTO uploads (id, root_id, dest_path, name, size, chunk_size, total_chunks,
                              client_id, device_id, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        upload.id,
        upload.root,
        upload.destPath,
        upload.name,
        upload.size,
        upload.chunkSize,
        upload.totalChunks,
        upload.clientId ?? null,
        upload.deviceId ?? null,
        upload.createdAt,
        upload.updatedAt,
        upload.completedAt ?? null,
      );
    },

    get: (id) => uploadFromRow(db.get('SELECT * FROM uploads WHERE id = ?', id)),

    touch: (id, at) => db.run('UPDATE uploads SET updated_at = ? WHERE id = ?', at, id),

    complete: (id, at) =>
      db.run('UPDATE uploads SET completed_at = ?, updated_at = ? WHERE id = ?', at, at, id),

    remove: (id) => db.run('DELETE FROM uploads WHERE id = ?', id),

    /** Find an unfinished session a resuming client can adopt. */
    findResumable: ({ clientId, root, destPath, name, size, chunkSize }) =>
      uploadFromRow(
        db.get(
          `SELECT * FROM uploads
           WHERE completed_at IS NULL AND client_id = ? AND root_id = ?
             AND dest_path = ? AND name = ? AND size = ? AND chunk_size = ?
           ORDER BY created_at DESC LIMIT 1`,
          clientId,
          root,
          destPath,
          name,
          size,
          chunkSize,
        ),
      ),

    /** §4: partial uploads are collected after 24 h. */
    staleBefore: (cutoff) =>
      db
        .all(
          'SELECT * FROM uploads WHERE completed_at IS NULL AND updated_at < ?',
          cutoff,
        )
        .map(uploadFromRow),

    all: () => db.all('SELECT * FROM uploads').map(uploadFromRow),
  };
}

/* ------------------------------------------------------------------ *
 * Devices
 * ------------------------------------------------------------------ */

const deviceFromRow = (row) =>
  row && {
    id: row.id,
    name: row.name,
    platform: row.platform,
    scopes: JSON.parse(row.scopes),
    pairedAt: row.paired_at,
    lastSeen: row.last_seen,
    revoked: row.revoked_at !== null,
    revokedAt: row.revoked_at,
    pairedIp: row.paired_ip,
  };

export function createDevicesRepo(db) {
  return {
    insert(device) {
      db.run(
        `INSERT INTO devices (id, name, platform, scopes, paired_at, last_seen, revoked_at, paired_ip)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        device.id,
        device.name,
        device.platform,
        JSON.stringify(device.scopes),
        device.pairedAt,
        device.lastSeen,
        device.pairedIp ?? null,
      );
    },

    get: (id) => deviceFromRow(db.get('SELECT * FROM devices WHERE id = ?', id)),

    list: () =>
      db.all('SELECT * FROM devices ORDER BY last_seen DESC').map(deviceFromRow),

    touch: (id, at) => db.run('UPDATE devices SET last_seen = ? WHERE id = ?', at, id),

    /** Revocation is a tombstone, not a delete: the audit log still refers to it. */
    revoke: (id, at) =>
      db.run('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', at, id),

    countActive: () =>
      db.get('SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL')?.n ?? 0,
  };
}

/* ------------------------------------------------------------------ *
 * Server settings (the JWT signing key)
 * ------------------------------------------------------------------ */

export function createSettingsRepo(db) {
  return {
    get: (key) => db.get('SELECT value FROM server_settings WHERE key = ?', key)?.value ?? null,
    set: (key, value) =>
      db.run(
        `INSERT INTO server_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        key,
        value,
      ),
  };
}

/* ------------------------------------------------------------------ *
 * Clipboard — one row, shared by every device
 * ------------------------------------------------------------------ */

export function createClipboardRepo(db) {
  return {
    get() {
      const row = db.get('SELECT * FROM clipboard WHERE id = 1');
      if (!row) return null;
      return {
        kind: row.kind,
        mode: row.mode,
        items: JSON.parse(row.items),
        sourceDevice: row.source_device,
        updatedAt: row.updated_at,
      };
    },

    set(state) {
      db.run(
        `INSERT INTO clipboard (id, kind, mode, items, source_device, updated_at)
         VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind, mode = excluded.mode, items = excluded.items,
           source_device = excluded.source_device, updated_at = excluded.updated_at`,
        state.kind,
        state.mode,
        JSON.stringify(state.items),
        state.sourceDevice ?? null,
        state.updatedAt,
      );
    },

    clear: () => db.run('DELETE FROM clipboard WHERE id = 1'),
  };
}

/* ------------------------------------------------------------------ *
 * Sends
 * ------------------------------------------------------------------ */

const sendFromRow = (row) =>
  row && {
    id: row.id,
    toDeviceId: row.to_device_id,
    fromDeviceId: row.from_device_id,
    refs: JSON.parse(row.refs),
    note: row.note,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
  };

export function createSendsRepo(db) {
  return {
    insert(send) {
      db.run(
        `INSERT INTO sends (id, to_device_id, from_device_id, refs, note, created_at, delivered_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        send.id,
        send.toDeviceId,
        send.fromDeviceId ?? null,
        JSON.stringify(send.refs),
        send.note ?? null,
        send.createdAt,
      );
    },

    get: (id) => sendFromRow(db.get('SELECT * FROM sends WHERE id = ?', id)),

    /** What a device has not acknowledged yet — delivered on next connect. */
    pendingFor: (deviceId) =>
      db
        .all(
          'SELECT * FROM sends WHERE to_device_id = ? AND delivered_at IS NULL ORDER BY created_at ASC',
          deviceId,
        )
        .map(sendFromRow),

    acknowledge: (id, at) =>
      db.run('UPDATE sends SET delivered_at = ? WHERE id = ?', at, id),

    /** Housekeeping: acknowledged pushes are not history worth keeping. */
    pruneBefore: (cutoff) =>
      db.run('DELETE FROM sends WHERE delivered_at IS NOT NULL AND delivered_at < ?', cutoff),
  };
}

/* ------------------------------------------------------------------ *
 * Shares (§3.8)
 * ------------------------------------------------------------------ */

const shareFromRow = (row) =>
  row && {
    token: row.token,
    root: row.root_id,
    path: row.path,
    passwordHash: row.password_hash,
    allowDownload: row.allow_download === 1,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    hits: row.hits,
    lastHitAt: row.last_hit_at,
  };

export function createSharesRepo(db) {
  return {
    insert(share) {
      db.run(
        `INSERT INTO shares (token, root_id, path, password_hash, allow_download,
                             expires_at, created_at, created_by, hits, last_hit_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
        share.token,
        share.root,
        share.path,
        share.passwordHash ?? null,
        share.allowDownload,
        share.expiresAt ?? null,
        share.createdAt,
        share.createdBy ?? null,
      );
    },

    get: (token) => shareFromRow(db.get('SELECT * FROM shares WHERE token = ?', token)),

    list: () =>
      db.all('SELECT * FROM shares ORDER BY created_at DESC').map(shareFromRow),

    remove: (token) => db.run('DELETE FROM shares WHERE token = ?', token),

    recordHit: (token, at) =>
      db.run('UPDATE shares SET hits = hits + 1, last_hit_at = ? WHERE token = ?', at, token),

    /** Expired links are dead weight and a small liability; sweep them. */
    pruneExpired: (now) =>
      db.run('DELETE FROM shares WHERE expires_at IS NOT NULL AND expires_at < ?', now),
  };
}

/* ------------------------------------------------------------------ *
 * Favorites and recents
 * ------------------------------------------------------------------ */

const favoriteFromRow = (row) =>
  row && {
    id: row.id,
    root: row.root_id,
    path: row.path,
    label: row.label,
    createdAt: row.created_at,
  };

export function createFavoritesRepo(db) {
  return {
    insert(favorite) {
      db.run(
        'INSERT INTO favorites (id, root_id, path, label, created_at) VALUES (?, ?, ?, ?, ?)',
        favorite.id,
        favorite.root,
        favorite.path,
        favorite.label,
        favorite.createdAt,
      );
    },

    get: (id) => favoriteFromRow(db.get('SELECT * FROM favorites WHERE id = ?', id)),

    findByPath: (root, path) =>
      favoriteFromRow(
        db.get('SELECT * FROM favorites WHERE root_id = ? AND path = ?', root, path),
      ),

    list: () =>
      db.all('SELECT * FROM favorites ORDER BY created_at ASC').map(favoriteFromRow),

    remove: (id) => db.run('DELETE FROM favorites WHERE id = ?', id),
  };
}

export function createRecentsRepo(db) {
  return {
    /** Opening the same file again bumps it rather than adding a duplicate. */
    touch(entry) {
      db.run(
        `INSERT INTO recents (root_id, path, name, is_dir, at, device_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(root_id, path) DO UPDATE SET
           at = excluded.at, device_id = excluded.device_id, name = excluded.name`,
        entry.root,
        entry.path,
        entry.name,
        entry.isDir,
        entry.at,
        entry.deviceId ?? null,
      );
    },

    list: (limit) =>
      db
        .all('SELECT * FROM recents ORDER BY at DESC LIMIT ?', limit)
        .map((row) => ({
          root: row.root_id,
          path: row.path,
          name: row.name,
          isDir: row.is_dir === 1,
          at: row.at,
        })),

    remove: (root, path) =>
      db.run('DELETE FROM recents WHERE root_id = ? AND path = ?', root, path),

    /** Keep the table from growing without bound. */
    trimTo(keep) {
      db.run(
        `DELETE FROM recents WHERE rowid NOT IN (
           SELECT rowid FROM recents ORDER BY at DESC LIMIT ?
         )`,
        keep,
      );
    },
  };
}

/* ------------------------------------------------------------------ *
 * Sync (§10)
 * ------------------------------------------------------------------ */

const pairFromRow = (row) =>
  row && {
    id: row.id,
    name: row.name,
    localRoot: row.local_root,
    localPath: row.local_path,
    remoteDeviceId: row.remote_device_id,
    remoteRoot: row.remote_root,
    remotePath: row.remote_path,
    mode: row.mode,
    propagateDeletes: row.propagate_deletes === 1,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    lastRunAt: row.last_run_at,
    lastResult: row.last_result ? JSON.parse(row.last_result) : null,
  };

export function createSyncRepo(db) {
  return {
    insertPair(pair) {
      db.run(
        `INSERT INTO sync_pairs (id, name, local_root, local_path, remote_device_id,
                                 remote_root, remote_path, mode, propagate_deletes,
                                 enabled, created_at, last_run_at, last_result)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        pair.id,
        pair.name,
        pair.localRoot,
        pair.localPath,
        pair.remoteDeviceId ?? null,
        pair.remoteRoot,
        pair.remotePath,
        pair.mode,
        pair.propagateDeletes,
        pair.enabled,
        pair.createdAt,
      );
    },

    getPair: (id) => pairFromRow(db.get('SELECT * FROM sync_pairs WHERE id = ?', id)),

    listPairs: () =>
      db.all('SELECT * FROM sync_pairs ORDER BY created_at ASC').map(pairFromRow),

    updatePair(id, patch) {
      const pair = this.getPair(id);
      if (!pair) return null;
      const next = { ...pair, ...patch };
      db.run(
        `UPDATE sync_pairs SET name = ?, mode = ?, propagate_deletes = ?, enabled = ?
         WHERE id = ?`,
        next.name,
        next.mode,
        next.propagateDeletes,
        next.enabled,
        id,
      );
      return this.getPair(id);
    },

    recordRun: (id, at, result) =>
      db.run(
        'UPDATE sync_pairs SET last_run_at = ?, last_result = ? WHERE id = ?',
        at,
        JSON.stringify(result),
        id,
      ),

    removePair(id) {
      db.run('DELETE FROM sync_index WHERE pair_id = ?', id);
      db.run('DELETE FROM sync_pairs WHERE id = ?', id);
    },

    /* --- the index ------------------------------------------------- */

    loadIndex: (pairId) => {
      const map = new Map();
      for (const row of db.all('SELECT * FROM sync_index WHERE pair_id = ?', pairId)) {
        map.set(row.path, {
          size: row.size,
          mtime: row.mtime,
          isDir: row.is_dir === 1,
          sha256: row.sha256,
        });
      }
      return map;
    },

    setIndexEntry: (pairId, path, state, at) =>
      db.run(
        `INSERT INTO sync_index (pair_id, path, size, mtime, is_dir, sha256, seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(pair_id, path) DO UPDATE SET
           size = excluded.size, mtime = excluded.mtime, is_dir = excluded.is_dir,
           sha256 = excluded.sha256, seen_at = excluded.seen_at`,
        pairId,
        path,
        state.size,
        state.mtime,
        state.isDir ? 1 : 0,
        state.sha256 ?? null,
        at,
      ),

    removeIndexEntry: (pairId, path) =>
      db.run('DELETE FROM sync_index WHERE pair_id = ? AND path = ?', pairId, path),

    clearIndex: (pairId) => db.run('DELETE FROM sync_index WHERE pair_id = ?', pairId),
  };
}

/* ------------------------------------------------------------------ *
 * Audit log (§3.7)
 * ------------------------------------------------------------------ */

export function createAuditRepo(db) {
  return {
    /**
     * @param {object} entry
     * @param {string} entry.action    e.g. 'ops.move'
     * @param {Array<{root: string, path: string}>} entry.paths
     * @param {string} entry.result    'accepted' | 'done' | 'partial' | 'failed' | 'denied'
     */
    append({ action, paths = [], result, deviceId = null, detail = null }) {
      db.run(
        'INSERT INTO ops_log (ts, device_id, action, paths, result, detail) VALUES (?, ?, ?, ?, ?, ?)',
        Date.now(),
        deviceId,
        action,
        JSON.stringify(paths),
        result,
        detail ? JSON.stringify(detail) : null,
      );
    },

    recent: (limit = 100) =>
      db
        .all('SELECT * FROM ops_log ORDER BY ts DESC LIMIT ?', limit)
        .map((row) => ({
          id: row.id,
          ts: row.ts,
          deviceId: row.device_id,
          action: row.action,
          paths: JSON.parse(row.paths),
          result: row.result,
          detail: row.detail ? JSON.parse(row.detail) : null,
        })),
  };
}
