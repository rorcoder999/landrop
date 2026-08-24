/**
 * rename, mkdir, newfile, delete, checksum, and the trash operations.
 *
 * Deletes go to trash by default (§5). The trash lives inside the root the item
 * came from, so a delete never crosses a filesystem boundary and never lands
 * somewhere the user did not authorise. Each item gets its own folder named by
 * a uuid, which keeps two files called `notes.txt` from colliding and preserves
 * the original filename exactly for the restore.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../../lib/errors.js';
import { assertWritable, getRoot, resolveSafe } from '../../lib/fsguard.js';
import { JobCancelled } from '../engine.js';
import {
  ensureDir,
  exists,
  measureTree,
  moveFileAcrossDevices,
  removePath,
  statOrNull,
} from '../fsops.js';

const joinRel = (parent, name) => (parent ? `${parent}/${name}` : name);
const parentRel = (rel) => {
  const cut = rel.lastIndexOf('/');
  return cut === -1 ? '' : rel.slice(0, cut);
};

/** The trash is LANDROP's own storage; it is not an ordinary folder to edit. */
function assertNotTrash(config, rel) {
  const head = rel.split('/')[0];
  if (head === config.trashDirName) {
    throw new LandropError(
      ErrorCode.INVALID_PATH,
      'the trash is managed through /api/trash, not as a folder',
    );
  }
}

/** Resolve a writable target inside a root, guarding the name. */
async function resolveWritable(config, ref, { mustExist = true, resolveFinal = false } = {}) {
  const root = getRoot(config, ref.root);
  assertWritable(root);
  const safe = await resolveSafe(root, ref.path, { mustExist, resolveFinal });
  assertNotTrash(config, safe.rel);
  return { root, safe };
}

/* ------------------------------------------------------------------ *
 * rename
 * ------------------------------------------------------------------ */

export async function rename(ctx) {
  const { request, config } = ctx;
  const { root, safe } = await resolveWritable(config, request.src);

  if (safe.rel === '') {
    throw new LandropError(ErrorCode.INVALID_PATH, 'a root cannot be renamed');
  }

  const dirRel = parentRel(safe.rel);
  const targetRel = joinRel(dirRel, request.newName);
  // Back through fsguard rather than a bare join: the name is user input.
  const target = await resolveSafe(root, targetRel, { resolveFinal: false });

  if (await exists(target.real)) {
    throw new LandropError(
      ErrorCode.ALREADY_EXISTS,
      `"${request.newName}" already exists in that folder`,
    );
  }

  ctx.setTotals({ items: 1, bytes: 0 });
  ctx.setCurrent(safe.rel);
  await fsp.rename(safe.real, target.real);
  ctx.itemDone();

  ctx.setUndo({
    kind: 'rename',
    request: {
      src: { root: root.id, path: target.rel },
      newName: path.basename(safe.rel),
    },
  });
}

/* ------------------------------------------------------------------ *
 * mkdir / newfile
 * ------------------------------------------------------------------ */

async function createInside(ctx, make) {
  const { request, config } = ctx;
  const { root, safe } = await resolveWritable(config, request.dest);

  const targetRel = joinRel(safe.rel, request.name);
  const target = await resolveSafe(root, targetRel, { resolveFinal: false });

  if (await exists(target.real)) {
    throw new LandropError(
      ErrorCode.ALREADY_EXISTS,
      `"${request.name}" already exists in that folder`,
    );
  }

  ctx.setTotals({ items: 1, bytes: 0 });
  ctx.setCurrent(target.rel);
  await make(target.real);
  ctx.itemDone();
  ctx.setResult({ root: root.id, path: target.rel, name: request.name });
}

export const mkdir = (ctx) => createInside(ctx, (real) => fsp.mkdir(real));

export const newfile = (ctx) =>
  createInside(ctx, async (real) => {
    // 'wx' fails rather than truncating, closing the gap between the existence
    // check above and the write.
    const handle = await fsp.open(real, 'wx');
    await handle.close();
  });

/* ------------------------------------------------------------------ *
 * delete
 * ------------------------------------------------------------------ */

export function makeDelete({ trashRepo }) {
  return async function remove(ctx) {
    const { request, config, job } = ctx;

    const targets = [];
    for (const ref of request.src) {
      const { root, safe } = await resolveWritable(config, ref);
      if (safe.rel === '') {
        throw new LandropError(ErrorCode.INVALID_PATH, 'a root cannot be deleted');
      }
      targets.push({ ref, root, safe });
    }

    let totals = { items: 0, bytes: 0 };
    for (const target of targets) {
      const measured = await measureTree(target.safe.real, ctx.signal);
      totals = { items: totals.items + measured.items, bytes: totals.bytes + measured.bytes };
    }
    ctx.setTotals(totals);

    const trashedIds = [];

    for (const target of targets) {
      await ctx.checkpoint();
      const key = `${target.ref.root}:${target.safe.rel}`;
      if (ctx.isCompleted(key)) continue;

      ctx.setCurrent(target.safe.rel);
      const stats = await statOrNull(target.safe.real);
      if (!stats) {
        ctx.addError({
          root: target.ref.root,
          path: target.safe.rel,
          code: ErrorCode.NOT_FOUND,
          message: 'already gone',
        });
        continue;
      }

      try {
        const measured = await measureTree(target.safe.real, ctx.signal);

        if (request.permanent) {
          await removePath(target.safe.real);
        } else {
          const id = randomUUID();
          const name = path.basename(target.safe.rel);
          const storedRel = `${config.trashDirName}/${id}/${name}`;
          const holderReal = path.join(target.root.realPath, config.trashDirName, id);
          await ensureDir(holderReal);
          const storedReal = path.join(holderReal, name);

          // Same root, so this is a plain rename on the same filesystem.
          try {
            await fsp.rename(target.safe.real, storedReal);
          } catch (err) {
            if (err?.code !== 'EXDEV') throw err;
            await moveFileAcrossDevices(target.safe.real, storedReal, { signal: ctx.signal });
          }

          trashRepo.insert({
            id,
            root: target.root.id,
            originalPath: target.safe.rel,
            storedPath: storedRel,
            name,
            isDir: stats.isDirectory(),
            size: measured.bytes,
            deletedAt: Date.now(),
            jobId: job.id,
          });
          trashedIds.push(id);
        }

        ctx.itemDone(measured.items);
        ctx.addBytes(measured.bytes);
        ctx.markCompleted(key);
      } catch (err) {
        if (err instanceof JobCancelled) throw err;
        ctx.addError({
          root: target.ref.root,
          path: target.safe.rel,
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
      }
    }

    // §5: a permanent delete is not undoable; a trashed one is.
    if (!request.permanent && trashedIds.length > 0) {
      ctx.setUndo({ kind: 'restore', request: { ids: trashedIds } });
    }
    ctx.setResult({ trashedIds, permanent: request.permanent === true });
  };
}

/* ------------------------------------------------------------------ *
 * trash: restore and empty
 * ------------------------------------------------------------------ */

export function makeRestore({ trashRepo }) {
  return async function restore(ctx) {
    const { request, config } = ctx;
    ctx.setTotals({ items: request.ids.length, bytes: 0 });

    for (const id of request.ids) {
      await ctx.checkpoint();
      if (ctx.isCompleted(id)) continue;

      const row = trashRepo.get(id);
      if (!row) {
        ctx.addError({
          root: '',
          path: id,
          code: ErrorCode.TRASH_NOT_FOUND,
          message: 'that item is no longer in the trash',
        });
        continue;
      }

      try {
        const root = getRoot(config, row.root);
        assertWritable(root);

        const stored = await resolveSafe(root, row.storedPath, {
          mustExist: true,
          resolveFinal: false,
        });
        const target = await resolveSafe(root, row.originalPath, { resolveFinal: false });
        ctx.setCurrent(row.originalPath);

        // §13 wants the exact original path back. Silently renaming would be a
        // lie about what was restored, so an occupied path is an error.
        if (await exists(target.real)) {
          ctx.addError({
            root: row.root,
            path: row.originalPath,
            code: ErrorCode.ALREADY_EXISTS,
            message: `"${row.name}" is back at that path already`,
          });
          continue;
        }

        await ensureDir(path.dirname(target.real));
        await fsp.rename(stored.real, target.real);
        // Drop the now-empty uuid folder.
        await fsp.rmdir(path.dirname(stored.real)).catch(() => {});

        trashRepo.remove(id);
        ctx.itemDone();
        ctx.markCompleted(id);
      } catch (err) {
        if (err instanceof JobCancelled) throw err;
        ctx.addError({
          root: row.root,
          path: row.originalPath,
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
      }
    }
  };
}

export function makeEmptyTrash({ trashRepo }) {
  return async function emptyTrash(ctx) {
    const { config } = ctx;
    const rows = trashRepo.list();
    ctx.setTotals({ items: rows.length, bytes: 0 });

    for (const row of rows) {
      await ctx.checkpoint();
      try {
        const root = getRoot(config, row.root);
        const stored = await resolveSafe(root, row.storedPath, { resolveFinal: false });
        await removePath(path.dirname(stored.real)); // the uuid folder and its contents
        trashRepo.remove(row.id);
        ctx.itemDone();
      } catch (err) {
        if (err instanceof JobCancelled) throw err;
        ctx.addError({
          root: row.root,
          path: row.originalPath,
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
      }
    }

    // Sweep anything left behind by an interrupted delete, so "empty" is empty.
    for (const root of config.roots) {
      if (!root.writable) continue;
      const trashReal = path.join(root.realPath, config.trashDirName);
      const leftovers = await fsp.readdir(trashReal).catch(() => []);
      for (const name of leftovers) {
        await removePath(path.join(trashReal, name)).catch(() => {});
      }
    }
  };
}

/* ------------------------------------------------------------------ *
 * checksum
 * ------------------------------------------------------------------ */

export async function checksum(ctx) {
  const { request, config } = ctx;
  const root = getRoot(config, request.src.root);
  const safe = await resolveSafe(root, request.src.path, { mustExist: true });

  const stats = await fsp.stat(safe.real);
  if (stats.isDirectory()) {
    throw new LandropError(ErrorCode.IS_DIRECTORY, 'a folder has no checksum');
  }

  ctx.setTotals({ items: 1, bytes: stats.size });
  ctx.setCurrent(safe.rel);

  const hash = createHash(request.algo);
  await pipeline(
    createReadStream(safe.real, { signal: ctx.signal }),
    async function* count(source) {
      for await (const chunk of source) {
        await ctx.checkpoint();
        hash.update(chunk);
        ctx.addBytes(chunk.length);
        yield chunk;
      }
    },
    // A digest is the point; the bytes themselves go nowhere.
    async function drain(source) {
      for await (const _chunk of source) {
        /* discard */
      }
    },
  );

  ctx.itemDone();
  ctx.setResult({
    algo: request.algo,
    hex: hash.digest('hex'),
    root: root.id,
    path: safe.rel,
    size: stats.size,
  });
}
