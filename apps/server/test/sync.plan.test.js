/**
 * The delta pass (§10).
 *
 * The planner is pure, so every case that would take a filesystem and a clock
 * to reproduce is one object literal here — including the ones that are
 * expensive to get wrong: a deletion mistaken for a creation, a conflict that
 * silently overwrites, and a file that looks changed on every pass because two
 * filesystems disagree about timestamps.
 */

import { describe, expect, it } from 'vitest';
import { SYNC_MTIME_TOLERANCE_MS } from '@landrop/shared';
import { actionable, buildPlan, conflictName, sameFile } from '../src/sync/plan.js';

const T = 1_700_000_000_000;
const file = (size, mtime) => ({ size, mtime });
const map = (object) => new Map(Object.entries(object));

const plan = (args) =>
  buildPlan({
    local: map(args.local ?? {}),
    remote: map(args.remote ?? {}),
    index: map(args.index ?? {}),
    mode: args.mode ?? 'two-way',
    propagateDeletes: args.propagateDeletes ?? false,
    names: args.names ?? { local: 'Laptop', remote: 'Backup' },
    now: args.now ?? T,
  });

const find = (result, path) => result.entries.find((entry) => entry.path === path);

/* ================================================================== *
 * Comparison
 * ================================================================== */

describe('sameFile', () => {
  it('needs the size to match exactly', () => {
    expect(sameFile(file(100, T), file(101, T))).toBe(false);
    expect(sameFile(file(100, T), file(100, T))).toBe(true);
  });

  it('tolerates 2 seconds of timestamp drift', () => {
    // §10: FAT32 stores 2-second granularity, and a cross-filesystem copy can
    // land a second off. Without this, everything looks changed every pass.
    expect(sameFile(file(100, T), file(100, T + SYNC_MTIME_TOLERANCE_MS))).toBe(true);
    expect(sameFile(file(100, T), file(100, T + SYNC_MTIME_TOLERANCE_MS + 1))).toBe(false);
  });

  it('treats a missing side as different', () => {
    expect(sameFile(file(100, T), null)).toBe(false);
    expect(sameFile(null, null)).toBe(false);
  });
});

describe('conflictName', () => {
  it('matches the shape §10 specifies', () => {
    expect(conflictName('report.txt', 'Rizwan-Phone', Date.parse('2026-07-27T10:00:00Z'))).toBe(
      'report (conflict from Rizwan-Phone 2026-07-27).txt',
    );
  });

  it('keeps a compound extension readable and leaves dotfiles alone', () => {
    expect(conflictName('archive.tar.gz', 'Laptop', T)).toMatch(/^archive\.tar \(conflict from/);
    expect(conflictName('.gitignore', 'Laptop', T)).toMatch(/^\.gitignore \(conflict from/);
    expect(conflictName('README', 'Laptop', T)).toMatch(/^README \(conflict from/);
  });
});

/* ================================================================== *
 * Two-way
 * ================================================================== */

describe('two-way sync', () => {
  it('does nothing when both sides match', () => {
    const result = plan({
      local: { 'a.txt': file(10, T) },
      remote: { 'a.txt': file(10, T) },
      index: { 'a.txt': file(10, T) },
    });
    expect(find(result, 'a.txt').action).toBe('unchanged');
    expect(actionable(result.entries)).toHaveLength(0);
  });

  it('copies a new file in whichever direction it appeared', () => {
    const fromLocal = plan({ local: { 'new.txt': file(10, T) } });
    expect(find(fromLocal, 'new.txt')).toMatchObject({
      action: 'copy',
      direction: 'local->remote',
      reason: 'new locally',
    });

    const fromRemote = plan({ remote: { 'new.txt': file(10, T) } });
    expect(find(fromRemote, 'new.txt')).toMatchObject({
      action: 'copy',
      direction: 'remote->local',
      reason: 'new remotely',
    });
  });

  it('copies a change from the side that changed', () => {
    const result = plan({
      local: { 'a.txt': file(20, T + 60_000) },
      remote: { 'a.txt': file(10, T) },
      index: { 'a.txt': file(10, T) },
    });
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'copy',
      direction: 'local->remote',
      reason: 'changed locally',
      bytes: 20,
    });
  });

  it('keeps both versions when both sides changed', () => {
    // §10: never an overwrite, never a silent loss.
    const result = plan({
      local: { 'a.txt': file(20, T + 60_000) },
      remote: { 'a.txt': file(30, T + 30_000) },
      index: { 'a.txt': file(10, T) },
      names: { local: 'Laptop', remote: 'Rizwan-Phone' },
    });

    const entry = find(result, 'a.txt');
    expect(entry.action).toBe('conflict');
    // Local is newer, so it wins and the remote copy is preserved under a name
    // that says where it came from.
    expect(entry.direction).toBe('local->remote');
    expect(entry.side).toBe('remote');
    expect(entry.conflictName).toMatch(/^a \(conflict from Rizwan-Phone \d{4}-\d{2}-\d{2}\)\.txt$/);
  });

  it('lets the newer side win the conflict, whichever it is', () => {
    const remoteNewer = plan({
      local: { 'a.txt': file(20, T + 10_000) },
      remote: { 'a.txt': file(30, T + 90_000) },
      index: { 'a.txt': file(10, T) },
      names: { local: 'Laptop', remote: 'Backup' },
    });
    const entry = find(remoteNewer, 'a.txt');
    expect(entry.direction).toBe('remote->local');
    expect(entry.side).toBe('local');
    expect(entry.conflictName).toContain('from Laptop');
  });
});

/* ================================================================== *
 * Deletions
 * ================================================================== */

describe('deletions', () => {
  const deletedLocally = {
    remote: { 'a.txt': file(10, T) },
    index: { 'a.txt': file(10, T) },
  };

  it('does not propagate by default', () => {
    // §10, exactly: deletions do not propagate unless explicitly enabled.
    const result = plan(deletedLocally);
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'skip',
      reason: 'deleted locally; deletes are not propagated',
    });
  });

  it('does not resurrect the file on the next pass either', () => {
    // The index entry is kept, so the same input keeps producing the same
    // no-op rather than flipping to "new remotely" and copying it back.
    const first = plan(deletedLocally);
    const second = plan(deletedLocally);
    expect(find(first, 'a.txt').action).toBe('skip');
    expect(find(second, 'a.txt').action).toBe('skip');
  });

  it('propagates when the pair asks for it', () => {
    const result = plan({ ...deletedLocally, propagateDeletes: true });
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'delete',
      side: 'remote',
      reason: 'deleted locally',
    });
  });

  it('tells a deletion apart from a file that never arrived', () => {
    // Same "missing locally, present remotely" shape — the index is the only
    // thing that distinguishes them.
    const neverHere = plan({ remote: { 'a.txt': file(10, T) } });
    expect(find(neverHere, 'a.txt').action).toBe('copy');

    const deleted = plan(deletedLocally);
    expect(find(deleted, 'a.txt').action).toBe('skip');
  });

  it('prefers the surviving copy when a deleted file also changed elsewhere', () => {
    const result = plan({
      remote: { 'a.txt': file(99, T + 60_000) },
      index: { 'a.txt': file(10, T) },
      propagateDeletes: true,
    });
    // Deleted here, but edited there since. Copying it back is the
    // non-destructive reading.
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'copy',
      direction: 'remote->local',
    });
  });

  it('drops a path that is gone from both sides', () => {
    const result = plan({ index: { 'a.txt': file(10, T) } });
    expect(find(result, 'a.txt').action).toBe('unchanged');
  });
});

/* ================================================================== *
 * One-way modes
 * ================================================================== */

describe('push', () => {
  it('sends local changes and ignores remote ones', () => {
    const result = plan({
      local: { 'a.txt': file(20, T + 60_000), 'b.txt': file(5, T) },
      remote: { 'a.txt': file(10, T), 'b.txt': file(99, T + 60_000) },
      index: { 'a.txt': file(10, T), 'b.txt': file(5, T) },
      mode: 'push',
    });

    expect(find(result, 'a.txt')).toMatchObject({ action: 'copy', direction: 'local->remote' });
    expect(find(result, 'b.txt').action).toBe('skip');
  });

  it('restores a file deleted on the far side rather than losing it', () => {
    const result = plan({
      local: { 'a.txt': file(10, T) },
      index: { 'a.txt': file(10, T) },
      mode: 'push',
    });
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'copy',
      direction: 'local->remote',
      reason: 'restoring: pair only pushes',
    });
  });

  it('never writes to the local side', () => {
    const result = plan({
      remote: { 'only-there.txt': file(10, T) },
      mode: 'push',
    });
    expect(result.entries.every((entry) => entry.side !== 'local')).toBe(true);
  });
});

describe('pull', () => {
  it('takes remote changes and ignores local ones', () => {
    const result = plan({
      local: { 'a.txt': file(20, T + 60_000) },
      remote: { 'a.txt': file(10, T) },
      index: { 'a.txt': file(10, T) },
      mode: 'pull',
    });
    expect(find(result, 'a.txt').action).toBe('skip');
  });

  it('never writes to the remote side', () => {
    const result = plan({
      local: { 'only-here.txt': file(10, T) },
      mode: 'pull',
    });
    expect(result.entries.every((entry) => entry.side !== 'remote')).toBe(true);
  });

  it('resolves a two-sided change by taking the remote copy', () => {
    const result = plan({
      local: { 'a.txt': file(20, T + 90_000) },
      remote: { 'a.txt': file(30, T + 10_000) },
      index: { 'a.txt': file(10, T) },
      mode: 'pull',
    });
    // Not a conflict: a one-way pair has an unambiguous answer.
    expect(find(result, 'a.txt')).toMatchObject({
      action: 'copy',
      direction: 'remote->local',
    });
  });
});

/* ================================================================== *
 * Folders and the summary
 * ================================================================== */

describe('folders and summary', () => {
  it('creates a missing folder without treating it as content', () => {
    const result = plan({ local: { Sub: { size: 0, mtime: T, isDir: true } } });
    expect(find(result, 'Sub')).toMatchObject({
      action: 'copy',
      direction: 'local->remote',
      reason: 'new folder',
      bytes: 0,
    });
  });

  it('counts what the dry-run has to show', () => {
    const result = plan({
      local: { 'new.txt': file(100, T), 'same.txt': file(5, T) },
      remote: { 'other.txt': file(200, T), 'same.txt': file(5, T) },
      index: { 'same.txt': file(5, T) },
    });

    expect(result.summary).toMatchObject({ copy: 2, conflict: 0, delete: 0, bytes: 300 });
    expect(actionable(result.entries).map((entry) => entry.path).sort()).toEqual([
      'new.txt',
      'other.txt',
    ]);
  });

  it('returns entries in a stable order', () => {
    // The dry-run is something a person reads and re-reads; it must not
    // reshuffle between passes.
    const first = plan({ local: { 'b.txt': file(1, T), 'a.txt': file(1, T) } });
    const second = plan({ local: { 'a.txt': file(1, T), 'b.txt': file(1, T) } });
    expect(first.entries.map((e) => e.path)).toEqual(second.entries.map((e) => e.path));
  });
});
