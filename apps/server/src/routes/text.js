import fsp from 'node:fs/promises';
import {
  ErrorCode,
  MAX_TEXT_BYTES,
  RATE_LIMIT_LISTING,
  RATE_LIMIT_OPS,
  TextQuerySchema,
  TextSaveBodySchema,
} from '@landrop/shared';
import { assertWritable, getRoot, resolveSafe } from '../lib/fsguard.js';
import { LandropError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

/**
 * Sniff whether a buffer is text we can hand to an editor.
 *
 * A NUL byte is the practical giveaway for binary, and a strict UTF-8 decode
 * catches the rest. Opening a JPEG in a code editor and letting the user press
 * save would destroy the file, so this errs towards refusing.
 */
function decodeText(buffer) {
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

export default async function textRoutes(app) {
  app.get(
    '/api/text',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const query = parse(TextQuerySchema, request.query);
      const root = getRoot(app.landrop.config, query.root);
      const safe = await resolveSafe(root, query.path, { mustExist: true });

      const stats = await fsp.stat(safe.real);
      if (stats.isDirectory()) {
        throw new LandropError(ErrorCode.IS_DIRECTORY, 'a folder has no text');
      }
      if (stats.size > MAX_TEXT_BYTES) {
        throw new LandropError(
          ErrorCode.TOO_LARGE,
          `"${safe.rel}" is larger than the ${MAX_TEXT_BYTES / 1024 / 1024} MB editor limit`,
        );
      }

      const content = decodeText(await fsp.readFile(safe.real));
      if (content === null) {
        throw new LandropError(ErrorCode.NOT_TEXT, `"${safe.rel}" is not UTF-8 text`);
      }

      return {
        ok: true,
        data: {
          root: root.id,
          path: safe.rel,
          content,
          // The editor sends this back on save; a mismatch means someone else
          // wrote the file meanwhile.
          mtime: Math.round(stats.mtimeMs),
          size: stats.size,
        },
      };
    },
  );

  app.put(
    '/api/text',
    { config: { rateLimit: { max: RATE_LIMIT_OPS, timeWindow: '1 minute' } } },
    async (request) => {
      const body = parse(TextSaveBodySchema, request.body);
      const root = getRoot(app.landrop.config, body.root);
      assertWritable(root);

      const safe = await resolveSafe(root, body.path, { mustExist: true });
      const stats = await fsp.stat(safe.real);
      if (stats.isDirectory()) {
        throw new LandropError(ErrorCode.IS_DIRECTORY, 'a folder cannot be saved as text');
      }

      // §6: stale-write detection. The UI offers Overwrite / Save a copy /
      // Discard, so this has to fail loudly rather than last-write-wins.
      if (Math.round(stats.mtimeMs) !== body.expectedMtime) {
        throw new LandropError(
          ErrorCode.STALE_WRITE,
          `"${safe.rel}" changed on disk since you opened it`,
          { currentMtime: Math.round(stats.mtimeMs), expectedMtime: body.expectedMtime },
        );
      }

      const bytes = Buffer.from(body.content, 'utf8');
      if (bytes.length > MAX_TEXT_BYTES) {
        throw new LandropError(ErrorCode.TOO_LARGE, 'that is larger than the editor limit');
      }

      await fsp.writeFile(safe.real, bytes);
      const saved = await fsp.stat(safe.real);

      app.landrop.audit.append({
        action: 'text.save',
        paths: [{ root: root.id, path: safe.rel }],
        result: 'done',
        detail: { size: saved.size },
      });

      return {
        ok: true,
        data: {
          root: root.id,
          path: safe.rel,
          mtime: Math.round(saved.mtimeMs),
          size: saved.size,
        },
      };
    },
  );
}
