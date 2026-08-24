import fsp from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import { DownloadZipBodySchema, RATE_LIMIT_READ } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { parse } from '../lib/validate.js';

/** RFC 6266, same as /api/file. */
function contentDisposition(name) {
  const ascii = name.replace(/["\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export default async function downloadRoutes(app) {
  /**
   * Build and stream the archive. Shared by both verbs — see the GET below.
   */
  async function sendZip(request, reply, body) {
    const root = getRoot(app.landrop.config, body.root);

    // Resolve every path *before* a single byte of response is written.
    // Once the stream starts the status code is fixed, so a traversal has to
    // fail as a clean 400 rather than as a truncated archive.
    const entries = [];
    for (const rel of body.paths) {
      const safe = await resolveSafe(root, rel, { mustExist: true });
      const stats = await fsp.stat(safe.real);
      entries.push({
        safe,
        isDir: stats.isDirectory(),
        name: safe.rel === '' ? root.label : path.basename(safe.real),
      });
    }

    const archiveName =
      body.name ?? (entries.length === 1 ? `${entries[0].name}.zip` : `${root.label}.zip`);

    const archive = archiver('zip', { zlib: { level: 6 } });

    // §4: streamed, with no temp file on disk. Length is unknown up front,
    // so the response is chunked.
    reply
      .code(200)
      .header('content-type', 'application/zip')
      .header('content-disposition', contentDisposition(archiveName))
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff');

    for (const entry of entries) {
      if (entry.isDir) archive.directory(entry.safe.real, entry.name);
      else archive.file(entry.safe.real, { name: entry.name });
    }

    // A file vanishing mid-archive is a per-entry problem; log it and let the
    // rest of the download finish rather than killing the whole stream.
    archive.on('warning', (err) => request.log.warn({ err }, 'zip download warning'));

    app.landrop.audit.append({
      action: 'download.zip',
      paths: entries.map((entry) => ({ root: root.id, path: entry.safe.rel })),
      result: 'accepted',
      detail: { name: archiveName },
    });

    void archive.finalize();
    return reply.send(archive);
  }

  const options = {
    config: {
      rateLimit: { max: RATE_LIMIT_READ, timeWindow: '1 minute' },
      // Already-compressed output, and the response is a stream with no
      // length to preserve.
      compress: false,
    },
  };

  app.post('/api/download/zip', options, async (request, reply) =>
    sendZip(request, reply, parse(DownloadZipBodySchema, request.body)),
  );

  /**
   * The same archive, as a plain URL the browser can be pointed at.
   *
   * A POST cannot be a download. `fetch` has to read the whole response before
   * anything can be saved, which meant a folder was assembled into a Blob in
   * the tab's memory before the browser was allowed to write a byte of it —
   * fine for the four-file fixtures this was built against, and a way to run a
   * laptop out of RAM on a real folder. There is also no progress, no resume,
   * and no partial file if the tab is closed.
   *
   * A GET hands the whole job to the browser: it streams straight to disk,
   * shows its own progress, and costs the page nothing. The client uses this
   * whenever the selection fits in a URL and falls back to the POST otherwise.
   *
   * The token rides in the query string, exactly as it does for `/api/file`
   * and `/api/thumb`, and for the same reason — a browser navigation cannot
   * carry a header. It lands in the access log; that is accepted here because
   * the log is on the same machine as the files it grants.
   */
  app.get('/api/download/zip', options, async (request, reply) => {
    const query = request.query ?? {};
    // `path` repeated is how a URL expresses a list. One is not an array.
    const raw = query.path ?? query.paths ?? [];
    const paths = Array.isArray(raw) ? raw : [raw];
    return sendZip(
      request,
      reply,
      parse(DownloadZipBodySchema, { root: query.root, paths, name: query.name }),
    );
  });
}
