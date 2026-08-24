import fsp from 'node:fs/promises';
import path from 'node:path';
import { ErrorCode, RATE_LIMIT_LISTING, StatQuerySchema } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { describeEntry, parentRelOf } from '../lib/entries.js';
import { LandropError } from '../lib/errors.js';
import { hashFile } from '../lib/hash.js';
import { parse } from '../lib/validate.js';

/**
 * Full metadata for one entry. Separate from /api/list precisely so a listing
 * never blocks on hashing (§12) — sha256 is computed only when asked for.
 */
export default async function statRoutes(app) {
  app.get(
    '/api/stat',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const query = parse(StatQuerySchema, request.query);
      const config = app.landrop.config;
      const root = getRoot(config, query.root);

      // resolveFinal:false so a symlink is described as itself, not its target.
      const safe = await resolveSafe(root, query.path, {
        resolveFinal: false,
        mustExist: true,
      });

      const isRoot = safe.rel === '';
      const entry = await describeEntry({
        dirReal: path.dirname(safe.real),
        root,
        name: path.basename(safe.real),
        rel: safe.rel,
        direntIsDir: null,
        isSymlink: null,
        canThumb: (kind) => app.landrop.thumbs.canThumb(kind),
      });
      // At the root the on-disk folder name is an implementation detail; the
      // user configured a label and that is what the UI shows.
      if (isRoot) entry.name = root.label;

      const stats = await fsp.lstat(safe.real);
      const linkTarget = entry.isSymlink
        ? await fsp.readlink(safe.real).catch(() => null)
        : null;

      /** @type {import('@landrop/shared').StatResult} */
      const data = {
        ...entry,
        birthtime: Math.round(stats.birthtimeMs),
        mode: stats.mode & 0o7777,
        linkTarget,
        parent: parentRelOf(safe.rel),
      };

      if (entry.isDir) {
        // One readdir for one directory is affordable here, unlike in a listing.
        data.childCount = await fsp
          .readdir(safe.real)
          .then((names) => names.length)
          .catch(() => undefined);
      }

      if (query.hash) {
        if (entry.isDir) {
          throw new LandropError(ErrorCode.IS_DIRECTORY, 'a folder has no checksum');
        }
        data.sha256 = await hashFile(safe.real, 'sha256');
      }

      return { ok: true, data };
    },
  );
}
