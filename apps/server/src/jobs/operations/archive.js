/**
 * compress and extract.
 *
 * Extraction is the dangerous half. An archive is untrusted input, and entry
 * names inside it are attacker-controlled — the classic "zip slip" is an entry
 * called `../../../.ssh/authorized_keys`. Every entry name therefore goes
 * through the same `validateRelPath` + `resolveSafe` pair that a request
 * parameter does, and an entry that fails is reported rather than written.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import archiver from 'archiver';
import StreamZip from 'node-stream-zip';
import * as tar from 'tar';
import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../../lib/errors.js';
import { assertWritable, getRoot, resolveSafe, validateRelPath } from '../../lib/fsguard.js';
import { JobCancelled } from '../engine.js';
import { planTarget } from '../conflicts.js';
import { ensureDir, exists, measureTree, removePath } from '../fsops.js';

const joinRel = (parent, name) => (parent ? `${parent}/${name}` : name);

/** planTarget only reads isDirectory(), size and mtimeMs. */
const syntheticStat = (isDir = false) => ({
  isDirectory: () => isDir,
  isSymbolicLink: () => false,
  size: 0,
  mtimeMs: Date.now(),
});

async function resolveDestDir(config, ref) {
  const root = getRoot(config, ref.root);
  assertWritable(root);
  const safe = await resolveSafe(root, ref.path, { mustExist: true });
  const stats = await fsp.stat(safe.real);
  if (!stats.isDirectory()) {
    throw new LandropError(ErrorCode.NOT_A_DIRECTORY, `"${safe.rel || '/'}" is not a folder`);
  }
  return { root, safe };
}

const EXTENSIONS = { zip: '.zip', 'tar.gz': '.tar.gz' };

function withExtension(name, format) {
  const wanted = EXTENSIONS[format];
  return name.toLowerCase().endsWith(wanted) ? name : `${name}${wanted}`;
}

/* ------------------------------------------------------------------ *
 * compress
 * ------------------------------------------------------------------ */

export async function compress(ctx) {
  const { request, config } = ctx;
  const dest = await resolveDestDir(config, request.dest);

  const sources = [];
  for (const ref of request.src) {
    const root = getRoot(config, ref.root);
    const safe = await resolveSafe(root, ref.path, { mustExist: true });
    if (safe.rel === '') {
      throw new LandropError(ErrorCode.INVALID_PATH, 'compress individual items, not a whole root');
    }
    sources.push({ root, safe, stats: await fsp.stat(safe.real) });
  }

  let totals = { items: 0, bytes: 0 };
  for (const source of sources) {
    const measured = await measureTree(source.safe.real, ctx.signal);
    totals = { items: totals.items + measured.items, bytes: totals.bytes + measured.bytes };
  }
  ctx.setTotals(totals);

  const archiveName = withExtension(request.name, request.format);
  const plan = await planTarget({
    destDirReal: dest.safe.real,
    name: archiveName,
    srcStat: syntheticStat(),
    policy: ctx.policy(request.conflictPolicy),
    ask: ctx.askConflict,
    srcRef: { root: request.src[0].root, path: request.src[0].path },
    destRootId: dest.root.id,
    destRel: dest.safe.rel,
  });

  if (plan.action === 'skip') {
    ctx.setResult({ skipped: true });
    return;
  }

  const target = await resolveSafe(dest.root, joinRel(dest.safe.rel, plan.name), {
    resolveFinal: false,
  });
  if (plan.action === 'overwrite') await removePath(target.real);

  const archive =
    request.format === 'zip'
      ? archiver('zip', { zlib: { level: 6 } })
      : archiver('tar', { gzip: true });

  const output = createWriteStream(target.real);
  const finished = once(output, 'close');

  let lastBytes = 0;
  archive.on('progress', (data) => {
    const processed = data?.fs?.processedBytes ?? 0;
    ctx.addBytes(Math.max(0, processed - lastBytes));
    lastBytes = processed;
    ctx.itemDone(0);
  });
  archive.on('entry', (entry) => {
    ctx.setCurrent(entry.name);
    ctx.itemDone();
  });
  // Missing-file warnings are per-entry problems, not archive-level failures.
  archive.on('warning', (err) => {
    ctx.addError({
      root: '',
      path: err?.data?.name ?? '',
      code: err?.code ?? ErrorCode.INTERNAL,
      message: err?.message ?? String(err),
    });
  });

  const onAbort = () => archive.abort();
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  archive.pipe(output);
  for (const source of sources) {
    const name = path.basename(source.safe.rel);
    if (source.stats.isDirectory()) archive.directory(source.safe.real, name);
    else archive.file(source.safe.real, { name });
  }

  try {
    await archive.finalize();
    await finished;
  } catch (err) {
    await removePath(target.real);
    if (ctx.signal.aborted) throw new JobCancelled();
    throw err;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }

  if (ctx.signal.aborted) {
    // A half-written archive is worse than none.
    await removePath(target.real);
    throw new JobCancelled();
  }

  const stats = await fsp.stat(target.real);
  ctx.setResult({
    root: dest.root.id,
    path: target.rel,
    name: plan.name,
    format: request.format,
    size: stats.size,
  });
}

/* ------------------------------------------------------------------ *
 * extract
 * ------------------------------------------------------------------ */

function formatOf(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar')) return 'tar';
  return null;
}

/** Strip one archive extension to name the folder an archive extracts into. */
function archiveBaseName(name) {
  return name
    .replace(/\.tar\.gz$/i, '')
    .replace(/\.tgz$/i, '')
    .replace(/\.tar$/i, '')
    .replace(/\.zip$/i, '');
}

/**
 * Turn an archive-supplied entry name into a path proven to be inside `baseRel`.
 * @throws {LandropError} ARCHIVE_ESCAPE
 */
export async function safeEntryTarget(root, baseRel, entryName) {
  let rel;
  try {
    rel = validateRelPath(entryName);
  } catch {
    throw new LandropError(
      ErrorCode.ARCHIVE_ESCAPE,
      `archive entry "${entryName}" is not a safe relative path`,
    );
  }
  if (rel === '') {
    throw new LandropError(ErrorCode.ARCHIVE_ESCAPE, 'archive entry has an empty name');
  }

  const target = await resolveSafe(root, joinRel(baseRel, rel), { resolveFinal: false });
  // resolveSafe already proved containment in the root; this proves containment
  // in the extraction directory specifically.
  const baseAbs = await resolveSafe(root, baseRel, { resolveFinal: false });
  const prefix = baseAbs.real.endsWith(path.sep) ? baseAbs.real : baseAbs.real + path.sep;
  if (!target.real.startsWith(prefix)) {
    throw new LandropError(
      ErrorCode.ARCHIVE_ESCAPE,
      `archive entry "${entryName}" would be written outside the destination`,
    );
  }
  return target;
}

export async function extract(ctx) {
  const { request, config } = ctx;

  const srcRoot = getRoot(config, request.src.root);
  const src = await resolveSafe(srcRoot, request.src.path, { mustExist: true });
  const dest = await resolveDestDir(config, request.dest);

  const archiveName = path.basename(src.rel);
  const format = formatOf(archiveName);
  if (!format) {
    throw new LandropError(
      ErrorCode.UNSUPPORTED_ARCHIVE,
      `"${archiveName}" is not a zip, tar or tar.gz archive`,
    );
  }

  // Where the contents land.
  let baseRel = dest.safe.rel;
  if (request.intoSubfolder) {
    const folderPlan = await planTarget({
      destDirReal: dest.safe.real,
      name: archiveBaseName(archiveName),
      srcStat: syntheticStat(true),
      policy: ctx.policy(request.conflictPolicy),
      ask: ctx.askConflict,
      srcRef: { root: request.src.root, path: request.src.path },
      destRootId: dest.root.id,
      destRel: dest.safe.rel,
    });
    if (folderPlan.action === 'skip') {
      ctx.setResult({ skipped: true });
      return;
    }
    baseRel = joinRel(dest.safe.rel, folderPlan.name);
    const folder = await resolveSafe(dest.root, baseRel, { resolveFinal: false });
    if (folderPlan.action === 'overwrite') await removePath(folder.real);
    await ensureDir(folder.real);
  }

  const policy = () => ctx.policy(request.conflictPolicy);

  if (format === 'zip') {
    await extractZip(ctx, { src, dest, baseRel, policy });
  } else {
    await extractTar(ctx, { src, dest, baseRel, policy });
  }

  ctx.setResult({ root: dest.root.id, path: baseRel });
}

async function extractZip(ctx, { src, dest, baseRel, policy }) {
  const zip = new StreamZip.async({ file: src.real });
  try {
    let entries;
    try {
      entries = Object.values(await zip.entries());
    } catch (err) {
      // node-stream-zip screens entry names itself and refuses to open an
      // archive containing a traversal. That rejects the whole archive rather
      // than one entry, which is a defensible call — but it arrives as a plain
      // Error, so give the client the code that says what actually happened.
      if (/malicious/i.test(err?.message ?? '')) {
        throw new LandropError(
          ErrorCode.ARCHIVE_ESCAPE,
          `"${path.basename(src.rel)}" contains an entry that would be written outside the destination, so none of it was extracted`,
          { reason: err.message },
        );
      }
      throw err;
    }

    ctx.setTotals({
      items: entries.length,
      bytes: entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0),
    });

    for (const entry of entries) {
      await ctx.checkpoint();
      ctx.setCurrent(entry.name);

      try {
        const target = await safeEntryTarget(dest.root, baseRel, entry.name);

        if (entry.isDirectory) {
          await ensureDir(target.real);
          ctx.itemDone();
          continue;
        }

        await ensureDir(path.dirname(target.real));

        if (await exists(target.real)) {
          const plan = await planTarget({
            destDirReal: path.dirname(target.real),
            name: path.basename(target.real),
            srcStat: syntheticStat(),
            policy: policy(),
            ask: ctx.askConflict,
            srcRef: { root: src.root.id, path: `${src.rel}!${entry.name}` },
            destRootId: dest.root.id,
            destRel: path.posix.dirname(target.rel),
          });
          if (plan.action === 'skip') {
            ctx.itemDone();
            continue;
          }
          const resolved = path.join(path.dirname(target.real), plan.name);
          if (plan.action === 'overwrite') await removePath(resolved);
          await zip.extract(entry.name, resolved);
        } else {
          await zip.extract(entry.name, target.real);
        }

        ctx.addBytes(entry.size ?? 0);
        ctx.itemDone();
      } catch (err) {
        if (err instanceof JobCancelled) throw err;
        ctx.addError({
          root: dest.root.id,
          path: entry.name,
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
      }
    }
  } finally {
    await zip.close().catch(() => {});
  }
}

async function extractTar(ctx, { src, dest, baseRel, policy }) {
  const base = await resolveSafe(dest.root, baseRel, { resolveFinal: false });
  await ensureDir(base.real);

  const rejected = [];
  let items = 0;
  let bytes = 0;

  await tar.x({
    file: src.real,
    cwd: base.real,
    // The tar package sanitises absolute paths and `..` itself, but this is the
    // same guard the rest of the codebase uses, so the rule lives in one place.
    filter: (entryPath) => {
      try {
        const rel = validateRelPath(entryPath);
        if (rel === '') return false;
        return true;
      } catch {
        rejected.push(entryPath);
        return false;
      }
    },
    onentry: (entry) => {
      items += 1;
      bytes += entry.size ?? 0;
      ctx.setCurrent(entry.path);
      ctx.itemDone();
      ctx.addBytes(entry.size ?? 0);
    },
  });

  ctx.setTotals({ items, bytes });

  for (const entryPath of rejected) {
    ctx.addError({
      root: dest.root.id,
      path: entryPath,
      code: ErrorCode.ARCHIVE_ESCAPE,
      message: `archive entry "${entryPath}" would be written outside the destination`,
    });
  }
  // `policy` is unused for tar: the tar reader writes entries as it streams and
  // does not expose a per-entry decision point. Conflicting files are replaced,
  // which matches tar's own semantics.
  void policy;
}
