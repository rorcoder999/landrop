/**
 * The delta pass (§10).
 *
 * Pure: it takes three snapshots — what is on each side *now*, and what was
 * there at the end of the last successful pass — and returns a plan. No
 * filesystem, no database, no clock beyond what is passed in.
 *
 * That third snapshot is what makes this a sync rather than a mirror. Without
 * it you cannot tell "created on A" from "deleted on B", and every two-way
 * sync degenerates into either resurrecting deleted files forever or losing
 * them. With it, both are answerable.
 */

import { SYNC_MTIME_TOLERANCE_MS } from '@landrop/shared';

/**
 * @typedef {object} FileState
 * @property {number} size
 * @property {number} mtime  epoch ms
 * @property {boolean} [isDir]
 */

/**
 * @typedef {object} PlanEntry
 * @property {string} path         relative to the pair's root on both sides
 * @property {import('@landrop/shared').SyncAction} action
 * @property {'local->remote' | 'remote->local' | null} direction
 * @property {'local' | 'remote' | null} side  which side is acted on
 * @property {string} reason       plain words, shown in the dry-run
 * @property {number} bytes        how much this entry will move
 * @property {string} [conflictName] the name the losing copy is renamed to
 */

/**
 * Two files are "the same" when size matches and mtime is within tolerance.
 *
 * Size first: it is exact and free. mtime alone would call a file changed on
 * every pass across filesystems with different timestamp precision.
 */
export function sameFile(a, b, toleranceMs = SYNC_MTIME_TOLERANCE_MS) {
  if (!a || !b) return false;
  if (a.size !== b.size) return false;
  return Math.abs(a.mtime - b.mtime) <= toleranceMs;
}

/**
 * §10's conflict name: `name (conflict from Rizwan-Phone 2026-07-27).ext`.
 */
export function conflictName(name, deviceName, when) {
  const date = new Date(when);
  const stamp = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');

  const dot = name.lastIndexOf('.');
  // A leading dot is part of the name, not an extension.
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return `${stem} (conflict from ${deviceName} ${stamp})${ext}`;
}

const basename = (path) => {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? path : path.slice(cut + 1);
};

/**
 * Build the plan.
 *
 * @param {object} args
 * @param {Map<string, FileState>} args.local   what is on the local side now
 * @param {Map<string, FileState>} args.remote  what is on the remote side now
 * @param {Map<string, FileState>} args.index   what was there last pass
 * @param {import('@landrop/shared').SyncMode} args.mode
 * @param {boolean} args.propagateDeletes
 * @param {{ local: string, remote: string }} args.names  for conflict naming
 * @param {number} [args.now]
 * @param {number} [args.toleranceMs]
 * @returns {{ entries: PlanEntry[], summary: object }}
 */
export function buildPlan({
  local,
  remote,
  index,
  mode,
  propagateDeletes,
  names,
  now = Date.now(),
  toleranceMs = SYNC_MTIME_TOLERANCE_MS,
}) {
  const paths = [...new Set([...local.keys(), ...remote.keys(), ...index.keys()])].sort();
  const entries = [];

  for (const path of paths) {
    const here = local.get(path) ?? null;
    const there = remote.get(path) ?? null;
    const before = index.get(path) ?? null;

    // Directories only need to exist; their contents are separate entries.
    if (here?.isDir || there?.isDir) {
      if (here && !there && mode !== 'pull') {
        entries.push(entry(path, 'copy', 'local->remote', 'remote', 'new folder', 0));
      } else if (there && !here && mode !== 'push') {
        entries.push(entry(path, 'copy', 'remote->local', 'local', 'new folder', 0));
      }
      continue;
    }

    const changedHere = here !== null && !sameFile(here, before, toleranceMs);
    const changedThere = there !== null && !sameFile(there, before, toleranceMs);

    /* --- gone from one or both sides ------------------------------- */

    if (here === null && there === null) {
      // Both gone. Nothing to do; the caller drops the index entry.
      entries.push(entry(path, 'unchanged', null, null, 'gone from both sides', 0));
      continue;
    }

    if (here === null) {
      // Missing locally. Either deleted here, or never arrived.
      const wasKnown = before !== null;
      if (wasKnown && !changedThere) {
        // Deleted locally since the last pass.
        if (mode === 'pull') {
          entries.push(
            entry(path, 'copy', 'remote->local', 'local', 'restoring: pair only pulls', there.size),
          );
        } else if (propagateDeletes) {
          entries.push(entry(path, 'delete', null, 'remote', 'deleted locally', 0));
        } else {
          // §10: deletions do not propagate unless enabled. The index entry is
          // kept, so this stays a stable no-op instead of resurrecting the file
          // on the next pass.
          entries.push(
            entry(path, 'skip', null, null, 'deleted locally; deletes are not propagated', 0),
          );
        }
      } else if (mode !== 'push') {
        entries.push(
          entry(path, 'copy', 'remote->local', 'local', wasKnown ? 'changed remotely' : 'new remotely', there.size),
        );
      } else {
        entries.push(entry(path, 'skip', null, null, 'pair only pushes', 0));
      }
      continue;
    }

    if (there === null) {
      const wasKnown = before !== null;
      if (wasKnown && !changedHere) {
        if (mode === 'push') {
          entries.push(
            entry(path, 'copy', 'local->remote', 'remote', 'restoring: pair only pushes', here.size),
          );
        } else if (propagateDeletes) {
          entries.push(entry(path, 'delete', null, 'local', 'deleted remotely', 0));
        } else {
          entries.push(
            entry(path, 'skip', null, null, 'deleted remotely; deletes are not propagated', 0),
          );
        }
      } else if (mode !== 'pull') {
        entries.push(
          entry(path, 'copy', 'local->remote', 'remote', wasKnown ? 'changed locally' : 'new locally', here.size),
        );
      } else {
        entries.push(entry(path, 'skip', null, null, 'pair only pulls', 0));
      }
      continue;
    }

    /* --- present on both sides ------------------------------------- */

    if (sameFile(here, there, toleranceMs)) {
      entries.push(entry(path, 'unchanged', null, null, 'identical', 0));
      continue;
    }

    if (changedHere && changedThere) {
      // §10: never an overwrite, never a silent loss.
      if (mode === 'two-way') {
        // Newest wins and is copied across; the loser is preserved under a
        // conflict name on the side it was already on, so both survive.
        const localWins = here.mtime >= there.mtime;
        const loserSide = localWins ? 'remote' : 'local';
        const loserName = conflictName(
          basename(path),
          localWins ? names.remote : names.local,
          localWins ? there.mtime : here.mtime,
        );
        entries.push({
          path,
          action: 'conflict',
          direction: localWins ? 'local->remote' : 'remote->local',
          side: loserSide,
          reason: `changed on both sides; keeping both, ${localWins ? 'local' : 'remote'} is newer`,
          bytes: localWins ? here.size : there.size,
          conflictName: loserName,
        });
      } else if (mode === 'push') {
        entries.push(
          entry(path, 'copy', 'local->remote', 'remote', 'changed on both; pair pushes', here.size),
        );
      } else {
        entries.push(
          entry(path, 'copy', 'remote->local', 'local', 'changed on both; pair pulls', there.size),
        );
      }
      continue;
    }

    if (changedHere && mode !== 'pull') {
      entries.push(entry(path, 'copy', 'local->remote', 'remote', 'changed locally', here.size));
      continue;
    }
    if (changedThere && mode !== 'push') {
      entries.push(entry(path, 'copy', 'remote->local', 'local', 'changed remotely', there.size));
      continue;
    }

    // Differs, but the change is on the side this pair does not write to.
    entries.push(
      entry(path, 'skip', null, null, `differs, but pair only ${mode === 'push' ? 'pushes' : 'pulls'}`, 0),
    );
  }

  return { entries, summary: summarise(entries) };
}

function entry(path, action, direction, side, reason, bytes) {
  return { path, action, direction, side, reason, bytes };
}

export function summarise(entries) {
  const summary = {
    total: entries.length,
    copy: 0,
    delete: 0,
    conflict: 0,
    skip: 0,
    unchanged: 0,
    bytes: 0,
  };
  for (const item of entries) {
    summary[item.action] += 1;
    summary.bytes += item.bytes;
  }
  return summary;
}

/** The entries that actually do something — what a dry-run should show. */
export const actionable = (entries) =>
  entries.filter((item) => item.action === 'copy' || item.action === 'delete' || item.action === 'conflict');
