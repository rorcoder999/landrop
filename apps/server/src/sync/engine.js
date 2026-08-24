/**
 * Running a sync pair (§10).
 *
 * Scanning, executing and index-keeping. The decisions all live in plan.js;
 * this file only carries them out — which is why a dry-run is not a special
 * mode here but simply "build the plan and stop".
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../lib/errors.js';
import { assertWritable, getRoot, isWithinRoot, resolveSafe } from '../lib/fsguard.js';
import { isInternalName } from '../lib/entries.js';
import { copyFileHashed, ensureDir, preserveTimes, removePath } from '../jobs/fsops.js';
import { actionable, buildPlan } from './plan.js';

/**
 * Walk one side into the flat `path -> state` map the planner expects.
 * Paths are relative to the pair's own root, with forward slashes.
 */
export async function scanSide(realRoot, config, prefix = '') {
  const states = new Map();

  async function walk(dir, rel) {
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable subtree: nothing to sync from it
    }

    for (const dirent of dirents) {
      if (isInternalName(dirent.name, config)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      const childAbs = path.join(dir, dirent.name);

      let stats;
      try {
        stats = await fsp.lstat(childAbs);
      } catch {
        continue;
      }
      // Symlinks are not followed: a sync that resolves them would copy the
      // target's bytes into the other side and quietly break the link.
      if (stats.isSymbolicLink()) continue;

      if (stats.isDirectory()) {
        states.set(childRel, { size: 0, mtime: Math.round(stats.mtimeMs), isDir: true });
        await walk(childAbs, childRel);
      } else {
        states.set(childRel, { size: stats.size, mtime: Math.round(stats.mtimeMs) });
      }
    }
  }

  await walk(realRoot, prefix);
  return states;
}

/** Resolve both sides of a pair, and refuse the ones that cannot work. */
export async function resolvePair(config, pair) {
  if (pair.remoteDeviceId) {
    // The schema keeps the column; nothing implements it yet.
    throw new LandropError(
      ErrorCode.BAD_REQUEST,
      'Device-to-device sync is not implemented: a LANDROP client does not serve files.',
    );
  }

  const localRoot = getRoot(config, pair.localRoot);
  const remoteRoot = getRoot(config, pair.remoteRoot);

  const local = await resolveSafe(localRoot, pair.localPath, { mustExist: true });
  const remote = await resolveSafe(remoteRoot, pair.remotePath, { mustExist: true });

  // Overlapping sides would have the pass copying a folder into itself.
  if (isWithinRoot(local.real, remote.real) || isWithinRoot(remote.real, local.real)) {
    throw new LandropError(
      ErrorCode.SYNC_PAIR_OVERLAPS,
      'The two sides of a pair must not contain one another.',
    );
  }

  // A pair only writes to the sides its mode actually touches.
  if (pair.mode !== 'pull') assertWritable(remoteRoot);
  if (pair.mode !== 'push') assertWritable(localRoot);

  return { localRoot, remoteRoot, local, remote };
}

/**
 * Build a plan for a pair without touching anything — §10's `--dry-run`.
 */
export async function planPair({ config, pair, syncRepo, deviceName }) {
  const sides = await resolvePair(config, pair);

  const local = await scanSide(sides.local.real, config);
  const remote = await scanSide(sides.remote.real, config);
  const index = syncRepo.loadIndex(pair.id);

  const { entries, summary } = buildPlan({
    local,
    remote,
    index,
    mode: pair.mode,
    propagateDeletes: pair.propagateDeletes,
    names: {
      local: deviceName,
      remote: pair.name || sides.remoteRoot.label,
    },
  });

  return { sides, local, remote, entries, summary };
}

/**
 * Execute a pair. Returns the same shape a dry-run does, plus what happened.
 *
 * @param {object} ctx  the job context, so this reports progress like any
 *   other operation and can be paused and cancelled
 */
export async function runPair({ ctx, config, pair, syncRepo, deviceName }) {
  const { sides, local, remote, entries, summary } = await planPair({
    config,
    pair,
    syncRepo,
    deviceName,
  });

  const work = actionable(entries);
  ctx.setTotals({ items: work.length, bytes: summary.bytes });

  const applied = [];
  const now = Date.now();

  for (const item of work) {
    await ctx.checkpoint();
    ctx.setCurrent(item.path);

    try {
      const fromReal = path.join(
        item.direction === 'local->remote' ? sides.local.real : sides.remote.real,
        ...item.path.split('/'),
      );
      const toBase = item.side === 'remote' ? sides.remote.real : sides.local.real;
      const toReal = path.join(toBase, ...item.path.split('/'));

      if (item.action === 'delete') {
        await removePath(toReal);
        syncRepo.removeIndexEntry(pair.id, item.path);
        applied.push({ ...item, ok: true });
        ctx.itemDone();
        continue;
      }

      if (item.action === 'conflict') {
        // §10: never an overwrite, never a silent loss. The losing copy is
        // renamed first, so both versions survive on both sides.
        const parent = path.dirname(toReal);
        const preserved = path.join(parent, item.conflictName);
        await fsp.rename(toReal, preserved).catch(() => {});
      }

      const source = local.get(item.path) ?? remote.get(item.path);
      if (source?.isDir) {
        await ensureDir(toReal);
      } else {
        await ensureDir(path.dirname(toReal));
        await copyFileHashed(fromReal, toReal, {
          signal: ctx.signal,
          onBytes: (count) => ctx.addBytes(count),
        });
        // Timestamps carry across, or the next pass sees a change that is not one.
        await preserveTimes(fromReal, toReal);
      }

      const written = await fsp.lstat(toReal);
      syncRepo.setIndexEntry(
        pair.id,
        item.path,
        {
          size: written.isDirectory() ? 0 : written.size,
          mtime: Math.round(written.mtimeMs),
          isDir: written.isDirectory(),
        },
        now,
      );

      applied.push({ ...item, ok: true });
      ctx.itemDone();
    } catch (err) {
      ctx.addError({
        root: pair.localRoot,
        path: item.path,
        code: err?.code ?? ErrorCode.INTERNAL,
        message: err?.message ?? String(err),
      });
      applied.push({ ...item, ok: false, error: err?.message ?? String(err) });
    }
  }

  // Everything that agreed already is recorded too, so the next pass can tell
  // an edit from a creation.
  for (const item of entries) {
    if (item.action !== 'unchanged') continue;
    const state = local.get(item.path) ?? remote.get(item.path);
    if (state) syncRepo.setIndexEntry(pair.id, item.path, state, now);
    else syncRepo.removeIndexEntry(pair.id, item.path);
  }

  const result = {
    pairId: pair.id,
    summary,
    applied: applied.length,
    failed: applied.filter((item) => !item.ok).length,
    at: now,
  };
  syncRepo.recordRun(pair.id, now, result);

  ctx.setResult(result);
  return result;
}
