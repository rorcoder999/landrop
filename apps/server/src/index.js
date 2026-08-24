/**
 * Server entry point.
 */

import path from 'node:path';
import qrcode from 'qrcode-terminal';
import { PROTOCOL_VERSION, pairingUrl } from '@landrop/shared';
import { preferredHost, reachableAddresses } from './lib/addresses.js';
import { ConfigStore, findConfigPath } from './lib/config.js';
import { ThumbCache } from './lib/thumbs.js';
import { buildServer } from './server.js';
import { LandropError } from './lib/errors.js';
import { openLandropDb } from './db/index.js';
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
} from './db/repos.js';
import { JobEngine } from './jobs/engine.js';
import { createOperations } from './jobs/operations/index.js';
import { UploadManager } from './lib/uploads.js';
import { PinManager, TokenService } from './lib/auth.js';
import { RealtimeHub } from './lib/realtime.js';
import { ScreenShare } from './lib/screen.js';
import { Discovery } from './lib/discovery.js';

function printBanner({ config, thumbs, pins, mdns }) {
  const addresses = reachableAddresses();
  const lan = addresses.filter((entry) => !entry.tailnet);
  const tailnet = addresses.filter((entry) => entry.tailnet);

  const lines = [
    '',
    // ASCII only: the default Windows console codepage mangles en dashes and
    // middots, and a boot banner is the worst place to look broken.
    `LANDROP - ${config.deviceName}`,
    '',
    `  local      http://localhost:${config.port}`,
  ];
  for (const { address, name } of lan) {
    lines.push(`  lan        http://${address}:${config.port}   (${name})`);
  }
  // Say so loudly: with no routable address the QR code below is only good on
  // this machine, and the usual cause is a Wi-Fi that never got a DHCP lease.
  if (lan.length === 0) {
    lines.push('  lan        none - this machine has no address other devices can reach');
    lines.push('             (check Wi-Fi; an unconnected adapter self-assigns 169.254.x.x)');
  }
  for (const { address } of tailnet) {
    lines.push(`  tailnet    http://${address}:${config.port}`);
  }
  if (tailnet.length === 0) lines.push('  tailnet    not detected');

  lines.push('', '  roots');
  for (const root of config.roots) {
    lines.push(
      `    ${root.id.padEnd(10)} ${root.writable ? 'rw' : 'ro'}  ${root.label}  ${root.realPath}`,
    );
  }

  lines.push('');
  lines.push(
    `  thumbnails ${
      thumbs.enabled
        ? `on (video ${thumbs.hasVideoSupport ? 'on' : 'off - ffmpeg not found'})`
        : 'off'
    }`,
  );
  lines.push(`  discovery  ${mdns ? '_landrop._tcp advertised' : 'mDNS unavailable'}`);
  console.log(lines.join('\n'));

  printPairing({ config, pins, host: preferredHost(addresses) });
}

/** §2: a terminal QR code of the pairing URL, and the 6-digit PIN. */
function printPairing({ config, pins, host }) {
  const url = pairingUrl({ host, port: config.port, pin: pins.pin });

  console.log('');
  console.log('  pair a device');
  // `small: true` uses half-block characters so the code fits an 80-column
  // terminal; most phone cameras still read it fine.
  qrcode.generate(url, { small: true }, (code) => {
    console.log(
      code
        .split('\n')
        .map((row) => `    ${row}`)
        .join('\n'),
    );
  });
  console.log(`    ${url}`);
  console.log(`    PIN ${pins.pin}   (rotates every 5 minutes)`);
  if (host === 'localhost') {
    console.log('    this address only works on this machine - see "lan" above');
  }
  console.log('');
}

async function main() {
  const configPath = findConfigPath(process.cwd());
  if (!configPath) {
    console.error(
      'landrop.config.json not found in this directory or any parent. Create one before starting the server.',
    );
    process.exit(1);
  }

  let store;
  try {
    store = await ConfigStore.open(configPath, { watch: true });
  } catch (err) {
    console.error(err instanceof LandropError ? err.message : err);
    process.exit(1);
  }

  const config = store.current;

  const thumbs = new ThumbCache({
    dir: path.join(config.configDir, '.landrop-cache', 'thumbs'),
    enabled: config.thumbnails,
  });
  await thumbs.init({ logger: console });

  const db = openLandropDb(path.join(config.configDir, 'landrop.db'));
  const jobsRepo = createJobsRepo(db);
  const trashRepo = createTrashRepo(db);
  const auditRepo = createAuditRepo(db);
  const devicesRepo = createDevicesRepo(db);
  const settingsRepo = createSettingsRepo(db);

  const sharesRepo = createSharesRepo(db);
  // Expired links are dead weight and a small liability; clear them at boot.
  sharesRepo.pruneExpired(Date.now());

  const tokens = new TokenService({ settings: settingsRepo, devices: devicesRepo });
  const pins = new PinManager();
  // Off unless landrop.config.json says otherwise; see lib/screen.js.
  const screen = new ScreenShare({ configStore: store, logger: console, auditRepo });
  const realtime = new RealtimeHub({ configStore: store, logger: console, screen });

  const syncRepo = createSyncRepo(db);
  const jobs = new JobEngine({
    jobsRepo,
    auditRepo,
    configStore: store,
    operations: createOperations({ trashRepo, syncRepo }),
  });
  // What lets the transfer bay stop polling.
  jobs.on('progress', (job) => realtime.broadcastJob(job));
  jobs.on('state', (job) => realtime.broadcastJob(job));
  jobs.on('conflict', (job) => realtime.broadcastJob(job));
  jobs.on('finished', (job) => realtime.broadcastJob(job));

  const recovered = jobs.recover();
  if (recovered.requeued || recovered.failed) {
    console.log(
      `jobs recovered: ${recovered.requeued} resumed, ${recovered.failed} marked interrupted`,
    );
  }

  const uploads = new UploadManager({
    uploadsRepo: createUploadsRepo(db),
    configStore: store,
  });
  const swept = await uploads.sweep();
  if (swept.sessions || swept.orphans) {
    console.log(
      `uploads swept: ${swept.sessions} expired, ${swept.orphans} orphaned chunk folders`,
    );
  }
  const sweepTimer = setInterval(() => void uploads.sweep().catch(() => {}), 60 * 60 * 1000);
  sweepTimer.unref();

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
    screen,
    clipboard: createClipboardRepo(db),
    sends: createSendsRepo(db),
    shares: sharesRepo,
    favorites: createFavoritesRepo(db),
    recents: createRecentsRepo(db),
    sync: syncRepo,
    // Normally the built client sits beside the config; LANDROP_WEB_ROOT lets a
    // test (or an unusual deployment) point somewhere else.
    webRoot: process.env.LANDROP_WEB_ROOT ?? path.join(config.configDir, 'apps', 'web', 'dist'),
    logger: { level: process.env.LOG_LEVEL ?? 'warn' },
  });

  store.on('change', (next) => {
    console.log(`config reloaded - ${next.roots.length} root(s)`);
  });
  store.on('invalid', (err) => {
    console.error(`config not reloaded: ${err.message}`);
  });

  try {
    await app.listen({ port: config.port, host: config.bindHost });
  } catch (err) {
    console.error(
      err?.code === 'EADDRINUSE'
        ? `Port ${config.port} is already in use. Change "port" in landrop.config.json.`
        : err,
    );
    process.exit(1);
  }

  const discovery = new Discovery({ logger: console });
  const advertised = discovery.start({
    deviceName: config.deviceName,
    port: config.port,
    protocolVersion: PROTOCOL_VERSION,
  });

  printBanner({ config, thumbs, pins, mdns: advertised });

  // Reprint on rotation, so the terminal always shows a PIN that works.
  pins.start(() => {
    printPairing({
      config,
      pins,
      host: preferredHost(reachableAddresses()),
    });
  });

  const shutdown = async (signal) => {
    console.log(`\n${signal} - shutting down`);
    clearInterval(sweepTimer);
    pins.stop();
    store.close();
    jobs.close();
    screen.close();
    await realtime.close();
    await discovery.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

await main();
