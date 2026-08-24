import fsp from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_FILENAME, ConfigStore } from '../../src/lib/config.js';
import { ThumbCache } from '../../src/lib/thumbs.js';
import { buildServer } from '../../src/server.js';
import { openLandropDb } from '../../src/db/index.js';
import {
  createAuditRepo,
  createClipboardRepo,
  createDevicesRepo,
  createFavoritesRepo,
  createJobsRepo,
  createRecentsRepo,
  createSendsRepo,
  createSettingsRepo,
  createSharesRepo,
  createSyncRepo,
  createTrashRepo,
  createUploadsRepo,
} from '../../src/db/repos.js';
import { JobEngine } from '../../src/jobs/engine.js';
import { createOperations } from '../../src/jobs/operations/index.js';
import { UploadManager } from '../../src/lib/uploads.js';
import { PinManager, TokenService } from '../../src/lib/auth.js';
import { RealtimeHub } from '../../src/lib/realtime.js';
import { makeSandbox, removeSandbox, writeFile } from './sandbox.js';

/** Deterministic bytes so Range assertions can check exact content. */
export function patternBytes(length) {
  const buf = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) buf[i] = i % 256;
  return buf;
}

export const BIG_BIN_SIZE = 2048;

/**
 * A sandbox with a fixed tree, a running (unbound) Fastify instance, and a
 * thumbnail cache pointed at a temp directory.
 *
 *   Documents/            root "docs", writable
 *     alpha.txt           "alpha"
 *     notes.txt           "hello landrop"
 *     zebra.md            "# zebra"
 *     big.bin             2048 deterministic bytes
 *     .hidden.txt         dotfile
 *     scratch.tmp         matches hiddenFilePatterns
 *     Sub/deep.txt
 *     Sub/nested/leaf.txt
 *     Pictures/           (populated by tests that need a real image)
 *   Media/                root "media", read-only
 *     clip.mp4
 */
export async function startTestServer({ thumbnails = false } = {}) {
  const sandbox = await makeSandbox('landrop-api-');
  const docs = path.join(sandbox, 'Documents');
  const media = path.join(sandbox, 'Media');

  await writeFile(path.join(docs, 'alpha.txt'), 'alpha');
  await writeFile(path.join(docs, 'notes.txt'), 'hello landrop');
  await writeFile(path.join(docs, 'zebra.md'), '# zebra');
  await writeFile(path.join(docs, '.hidden.txt'), 'hidden');
  await writeFile(path.join(docs, 'scratch.tmp'), 'temp');
  await writeFile(path.join(docs, 'Sub', 'deep.txt'), 'deep');
  await writeFile(path.join(docs, 'Sub', 'nested', 'leaf.txt'), 'leaf');
  await fsp.mkdir(path.join(docs, 'Pictures'), { recursive: true });
  await fsp.writeFile(path.join(docs, 'big.bin'), patternBytes(BIG_BIN_SIZE));
  await writeFile(path.join(media, 'clip.mp4'), 'not really a video');

  const configPath = path.join(sandbox, CONFIG_FILENAME);
  await writeFile(
    configPath,
    JSON.stringify({
      deviceName: 'Test-Laptop',
      roots: [
        { id: 'docs', label: 'Documents', path: './Documents', writable: true },
        { id: 'media', label: 'Media', path: './Media', writable: false },
      ],
      hiddenFilePatterns: ['*.tmp', 'Thumbs.db'],
    }),
  );

  const store = await ConfigStore.open(configPath);
  const thumbs = new ThumbCache({
    dir: path.join(sandbox, '.landrop-cache', 'thumbs'),
    enabled: thumbnails,
  });
  await thumbs.init();

  const db = openLandropDb(path.join(sandbox, 'landrop.db'));
  const jobsRepo = createJobsRepo(db);
  const trashRepo = createTrashRepo(db);
  const auditRepo = createAuditRepo(db);
  const syncRepo = createSyncRepo(db);
  const jobs = new JobEngine({
    jobsRepo,
    auditRepo,
    configStore: store,
    operations: createOperations({ trashRepo, syncRepo }),
  });

  const uploadsRepo = createUploadsRepo(db);
  const uploads = new UploadManager({ uploadsRepo, configStore: store });

  const devicesRepo = createDevicesRepo(db);
  const settingsRepo = createSettingsRepo(db);
  const tokens = new TokenService({ settings: settingsRepo, devices: devicesRepo });
  const pins = new PinManager();
  const realtime = new RealtimeHub({ configStore: store });
  jobs.on('progress', (job) => realtime.broadcastJob(job));
  jobs.on('finished', (job) => realtime.broadcastJob(job));

  const clipboardRepo = createClipboardRepo(db);
  const sendsRepo = createSendsRepo(db);
  const sharesRepo = createSharesRepo(db);
  const favoritesRepo = createFavoritesRepo(db);
  const recentsRepo = createRecentsRepo(db);

  const app = await buildServer({
    configStore: store,
    thumbs,
    jobs,
    trash: trashRepo,
    audit: auditRepo,
    uploads,
    devices: devicesRepo,
    tokens,
    pins,
    realtime,
    clipboard: clipboardRepo,
    sends: sendsRepo,
    shares: sharesRepo,
    favorites: favoritesRepo,
    recents: recentsRepo,
    sync: syncRepo,
  });
  await app.ready();

  /**
   * Auth is mandatory from Phase 6 on (§3.5). Rather than thread a token
   * through several hundred existing assertions, the helper pairs one device
   * and `inject` attaches its token by default. Tests that care about auth use
   * `injectRaw`, which does not.
   */
  const injectRaw = app.inject.bind(app);
  const paired = JSON.parse(
    (
      await injectRaw({
        method: 'POST',
        url: '/api/pair/init',
        payload: { pin: pins.pin, deviceName: 'Test-Device', platform: 'web' },
      })
    ).body,
  ).data;

  app.inject = (options) =>
    injectRaw({
      ...options,
      headers: { authorization: `Bearer ${paired.token}`, ...(options.headers ?? {}) },
    });

  return {
    app,
    sandbox,
    docs,
    media,
    store,
    thumbs,
    jobs,
    db,
    jobsRepo,
    trashRepo,
    auditRepo,
    uploads,
    uploadsRepo,
    configPath,
    devicesRepo,
    tokens,
    pins,
    realtime,
    clipboardRepo,
    sendsRepo,
    sharesRepo,
    favoritesRepo,
    recentsRepo,
    syncRepo,
    /** The paired device this helper created: { deviceId, token, ... }. */
    paired,
    /** Inject without the Authorization header, for the auth tests. */
    injectRaw,
    async close() {
      jobs.close();
      await realtime.close();
      await app.close();
      store.close();
      db.close();
      await removeSandbox(sandbox);
    },
  };
}

/**
 * Submit an operation and wait for it to reach a terminal state.
 * Fails loudly if it parks on a conflict nobody is going to answer.
 */
export async function runOp(server, kind, request, { expectStatus = 202 } = {}) {
  const res = await server.app.inject({
    method: 'POST',
    url: `/api/ops/${kind}`,
    payload: request,
  });
  if (res.statusCode !== expectStatus) {
    return { response: res, job: null };
  }
  const submitted = JSON.parse(res.body).data;
  const job = await settle(server, submitted.id);
  return { response: res, job };
}

/** Wait until a job stops moving. Resolves on terminal state or a conflict. */
export async function settle(server, jobId, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = server.jobs.get(jobId);
    if (
      ['done', 'partial', 'failed', 'cancelled', 'awaiting_decision', 'paused'].includes(job.state)
    ) {
      return job;
    }
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not settle: ${job.state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Parse a `{ ok, data }` / `{ ok, error }` envelope from an inject response. */
export const body = (response) => JSON.parse(response.body);

/** Every NDJSON line from a streamed response. */
export const ndjson = (response) =>
  response.body
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
