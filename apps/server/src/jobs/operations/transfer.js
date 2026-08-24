/**
 * copy, move, duplicate and the internal move_pairs.
 *
 * All four share one walker. The differences are narrow: whether the source is
 * removed afterwards, and where the destination directory comes from.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../../lib/errors.js';
import { assertWritable, getRoot, resolveSafe } from '../../lib/fsguard.js';
import { JobCancelled } from '../engine.js';
import { planTarget } from '../conflicts.js';
import {
  copyFileHashed,
  ensureDir,
  isSameOrInside,
  measureTree,
  moveFileAcrossDevices,
  preserveTimes,
  removePath,
} from '../fsops.js';

const joinRel = (parent, name) => (parent ? `${parent}/${name}` : name);
const parentRel = (rel) => {
  const cut = rel.lastIndexOf('/');
  return cut === -1 ? '' : rel.slice(0, cut);
};

/** Resolve the destination and prove it is a writable directory. */
async function resolveDestDir(config, ref) {
  const root = getRoot(config, ref.root);
  assertWritable(root);
  const safe = await resolveSafe(root, ref.path, { mustExist: true });
  const stats = await fsp.stat(safe.real);
  if (!stats.isDirectory()) {
    throw new LandropError(
      ErrorCode.NOT_A_DIRECTORY,
      `"${safe.rel || '/'}" is not a folder, so nothing can be put in it`,
    );
  }
  return { root, safe };
}

async function resolveSources(config, refs, { needWritable }) {
  const sources = [];
  for (const ref of refs) {
    const root = getRoot(config, ref.root);
    if (needWritable) assertWritable(root);
    // resolveFinal:false so a symlink is moved as a link, not as its target.
    const safe = await resolveSafe(root, ref.path, { mustExist: true, resolveFinal: false });
    if (safe.rel === '') {
      throw new LandropError(ErrorCode.INVALID_PATH, 'a root itself cannot be moved or copied');
    }
    sources.push({ ref, root, safe, stats: await fsp.lstat(safe.real) });
  }
  return sources;
}

/** Copy or move one file, honouring an already-decided conflict action. */
async function transferFile(ctx, { srcReal, targetReal, mode, action }) {
  if (action === 'overwrite') await removePath(targetReal);

  if (mode === 'move') {
    await moveFileAcrossDevices(srcReal, targetReal, {
      signal: ctx.signal,
      onBytes: (n) => ctx.addBytes(n),
    });
  } else {
    await copyFileHashed(srcReal, targetReal, {
      signal: ctx.signal,
      onBytes: (n) => ctx.addBytes(n),
    });
    await preserveTimes(srcReal, targetReal);
  }
  ctx.itemDone();
}

/**
 * Walk a directory, applying the conflict policy to each file inside it.
 * Directories merge; only files ever raise a prompt.
 */
async function transferDirectory(ctx, args) {
  const { srcReal, srcRel, srcRootId, targetReal, targetRel, destRootId, mode, policy } = args;

  await ensureDir(targetReal);
  ctx.itemDone();

  const dirents = await fsp.readdir(srcReal, { withFileTypes: true });
  for (const dirent of dirents) {
    await ctx.checkpoint();

    const childSrcReal = path.join(srcReal, dirent.name);
    const childSrcRel = joinRel(srcRel, dirent.name);
    ctx.setCurrent(childSrcRel);

    try {
      const childStats = await fsp.lstat(childSrcReal);
      const plan = await planTarget({
        destDirReal: targetReal,
        name: dirent.name,
        srcStat: childStats,
        policy: ctx.policy(policy),
        ask: ctx.askConflict,
        srcRef: { root: srcRootId, path: childSrcRel },
        destRootId,
        destRel: targetRel,
      });

      if (plan.action === 'skip') {
        ctx.itemDone();
        continue;
      }

      const childTargetReal = path.join(targetReal, plan.name);

      if (childStats.isDirectory() && !childStats.isSymbolicLink()) {
        if (plan.action === 'overwrite') await removePath(childTargetReal);
        await transferDirectory(ctx, {
          ...args,
          srcReal: childSrcReal,
          srcRel: childSrcRel,
          targetReal: childTargetReal,
          targetRel: joinRel(targetRel, plan.name),
        });
      } else {
        await transferFile(ctx, {
          srcReal: childSrcReal,
          targetReal: childTargetReal,
          mode,
          action: plan.action,
        });
      }
    } catch (err) {
      if (err instanceof JobCancelled) throw err;
      // One bad file does not abandon the rest of the tree (§5).
      ctx.addError({
        root: srcRootId,
        path: childSrcRel,
        code: err?.code ?? ErrorCode.INTERNAL,
        message: err?.message ?? String(err),
      });
    }
  }

  if (mode === 'move') {
    // Only succeeds once every child has gone; a skipped file legitimately
    // leaves the source folder behind, which is the correct outcome.
    await fsp.rmdir(srcReal).catch(() => {});
  }
}

/**
 * @param {'copy' | 'move'} mode
 */
export function makeTransfer(mode) {
  return async function run(ctx) {
    const { request, config } = ctx;

    const dest = await resolveDestDir(config, request.dest);
    const sources = await resolveSources(config, request.src, { needWritable: mode === 'move' });

    // §5: reject copying a folder into its own descendant before any bytes move.
    for (const source of sources) {
      if (source.stats.isDirectory() && isSameOrInside(source.safe.real, dest.safe.real)) {
        throw new LandropError(
          ErrorCode.E_RECURSIVE_COPY,
          `"${path.basename(source.safe.rel)}" cannot be ${
            mode === 'move' ? 'moved' : 'copied'
          } into itself`,
          { root: source.ref.root, path: source.safe.rel },
        );
      }
    }

    let totals = { items: 0, bytes: 0 };
    for (const source of sources) {
      const measured = await measureTree(source.safe.real, ctx.signal);
      totals = { items: totals.items + measured.items, bytes: totals.bytes + measured.bytes };
    }
    ctx.setTotals(totals);

    /** Pairs recorded for undo: where each item ended up, and where it came from. */
    const movedPairs = [];

    for (const source of sources) {
      await ctx.checkpoint();

      const key = `${source.ref.root}:${source.safe.rel}`;
      if (ctx.isCompleted(key)) continue; // resumed after a restart

      const name = path.basename(source.safe.real);
      ctx.setCurrent(source.safe.rel);

      try {
        // §5: pasting a cut into the folder it came from is a no-op, not an error.
        const sameFolder =
          source.root.id === dest.root.id && parentRel(source.safe.rel) === dest.safe.rel;
        if (mode === 'move' && sameFolder) {
          ctx.markCompleted(key);
          continue;
        }

        const plan = await planTarget({
          destDirReal: dest.safe.real,
          name,
          srcStat: source.stats,
          policy: ctx.policy(request.conflictPolicy),
          ask: ctx.askConflict,
          srcRef: { root: source.ref.root, path: source.safe.rel },
          destRootId: dest.root.id,
          destRel: dest.safe.rel,
        });

        if (plan.action === 'skip') {
          ctx.markCompleted(key);
          continue;
        }

        const targetReal = path.join(dest.safe.real, plan.name);
        const targetRel = joinRel(dest.safe.rel, plan.name);

        if (source.stats.isDirectory() && !source.stats.isSymbolicLink()) {
          // Fast path: a same-filesystem move of a whole tree is one syscall.
          let renamed = false;
          if (mode === 'move' && plan.action === 'write') {
            try {
              await fsp.rename(source.safe.real, targetReal);
              renamed = true;
            } catch (err) {
              if (!['EXDEV', 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(err?.code)) {
                throw err;
              }
            }
          }
          if (renamed) {
            const measured = await measureTree(targetReal, ctx.signal);
            ctx.itemDone(measured.items);
            ctx.addBytes(measured.bytes);
          } else {
            if (plan.action === 'overwrite') await removePath(targetReal);
            await transferDirectory(ctx, {
              srcReal: source.safe.real,
              srcRel: source.safe.rel,
              srcRootId: source.ref.root,
              targetReal,
              targetRel,
              destRootId: dest.root.id,
              mode,
              policy: request.conflictPolicy,
            });
          }
        } else {
          await transferFile(ctx, {
            srcReal: source.safe.real,
            targetReal,
            mode,
            action: plan.action,
          });
        }

        movedPairs.push({
          from: { root: dest.root.id, path: targetRel },
          to: { root: source.ref.root, path: source.safe.rel },
        });
        ctx.markCompleted(key);
      } catch (err) {
        if (err instanceof JobCancelled) throw err;
        ctx.addError({
          root: source.ref.root,
          path: source.safe.rel,
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
      }
    }

    // §5: a move is reversible; a copy is not, so only moves record an undo.
    if (mode === 'move' && movedPairs.length > 0) {
      ctx.setUndo({ kind: 'move_pairs', request: { pairs: movedPairs } });
    }
  };
}

/**
 * Duplicate is a copy into the source's own folder, forced to auto-rename —
 * the whole point is to end up with `file (2).ext` beside the original.
 */
export async function duplicate(ctx) {
  const { request, config } = ctx;
  const sources = await resolveSources(config, request.src, { needWritable: true });

  let totals = { items: 0, bytes: 0 };
  for (const source of sources) {
    const measured = await measureTree(source.safe.real, ctx.signal);
    totals = { items: totals.items + measured.items, bytes: totals.bytes + measured.bytes };
  }
  ctx.setTotals(totals);

  for (const source of sources) {
    await ctx.checkpoint();
    const key = `${source.ref.root}:${source.safe.rel}`;
    if (ctx.isCompleted(key)) continue;

    const dirReal = path.dirname(source.safe.real);
    const dirRel = parentRel(source.safe.rel);
    const name = path.basename(source.safe.real);
    ctx.setCurrent(source.safe.rel);

    try {
      const plan = await planTarget({
        destDirReal: dirReal,
        name,
        srcStat: source.stats,
        policy: 'rename',
        ask: ctx.askConflict,
        srcRef: { root: source.ref.root, path: source.safe.rel },
        destRootId: source.root.id,
        destRel: dirRel,
      });

      const targetReal = path.join(dirReal, plan.name);
      if (source.stats.isDirectory() && !source.stats.isSymbolicLink()) {
        await transferDirectory(ctx, {
          srcReal: source.safe.real,
          srcRel: source.safe.rel,
          srcRootId: source.ref.root,
          targetReal,
          targetRel: joinRel(dirRel, plan.name),
          destRootId: source.root.id,
          mode: 'copy',
          policy: 'rename',
        });
      } else {
        await transferFile(ctx, {
          srcReal: source.safe.real,
          targetReal,
          mode: 'copy',
          action: 'write',
        });
      }
      ctx.markCompleted(key);
    } catch (err) {
      if (err instanceof JobCancelled) throw err;
      ctx.addError({
        root: source.ref.root,
        path: source.safe.rel,
        code: err?.code ?? ErrorCode.INTERNAL,
        message: err?.message ?? String(err),
      });
    }
  }
}

/**
 * Internal: move an explicit list of from -> to pairs. Undoing a move needs
 * this because the items may have come from several different folders.
 */
export async function movePairs(ctx) {
  const { request, config } = ctx;
  ctx.setTotals({ items: request.pairs.length, bytes: 0 });

  for (const pair of request.pairs) {
    await ctx.checkpoint();
    const key = `${pair.from.root}:${pair.from.path}`;
    if (ctx.isCompleted(key)) continue;

    try {
      const fromRoot = getRoot(config, pair.from.root);
      const toRoot = getRoot(config, pair.to.root);
      assertWritable(fromRoot);
      assertWritable(toRoot);

      const fromSafe = await resolveSafe(fromRoot, pair.from.path, {
        mustExist: true,
        resolveFinal: false,
      });
      const toSafe = await resolveSafe(toRoot, pair.to.path, { resolveFinal: false });

      ctx.setCurrent(fromSafe.rel);
      await ensureDir(path.dirname(toSafe.real));

      const stats = await fsp.lstat(fromSafe.real);
      if (stats.isDirectory() && !stats.isSymbolicLink()) {
        try {
          await fsp.rename(fromSafe.real, toSafe.real);
        } catch (err) {
          if (err?.code !== 'EXDEV') throw err;
          await transferDirectory(ctx, {
            srcReal: fromSafe.real,
            srcRel: fromSafe.rel,
            srcRootId: fromRoot.id,
            targetReal: toSafe.real,
            targetRel: toSafe.rel,
            destRootId: toRoot.id,
            mode: 'move',
            policy: 'rename',
          });
        }
      } else {
        await moveFileAcrossDevices(fromSafe.real, toSafe.real, {
          signal: ctx.signal,
          onBytes: (n) => ctx.addBytes(n),
        });
      }
      ctx.itemDone();
      ctx.markCompleted(key);
    } catch (err) {
      if (err instanceof JobCancelled) throw err;
      ctx.addError({
        root: pair.from.root,
        path: pair.from.path,
        code: err?.code ?? ErrorCode.INTERNAL,
        message: err?.message ?? String(err),
      });
    }
  }
}
