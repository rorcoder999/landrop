/**
 * A real LANDROP server over a throwaway sandbox, started per test file.
 *
 * Two roots, because §13 wants a cut in one root pasted into another — the
 * cross-root case is where copy-verify-unlink and the destination checks
 * actually matter.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PORT = Number(process.env.LANDROP_E2E_PORT ?? 7799);
export const BASE_URL = `http://127.0.0.1:${PORT}`;

export interface Sandbox {
  dir: string;
  archive: string;
  inbox: string;
  /** The pairing PIN, read off the server's own banner. */
  pin: string;
  /** A token for a device paired by the fixture, for tests that skip the UI. */
  token: string;
  deviceId: string;
  stop(): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${BASE_URL}/healthz`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error('LANDROP did not start in time');
    await sleep(250);
  }
}

interface PairPayload {
  token: string;
  deviceId: string;
}

/** Scrape `PIN 123456` out of the boot banner. */
async function waitForPin(read: () => string, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const match = /\bPIN\s+(\d{6})\b/.exec(read());
    if (match?.[1]) return match[1];
    if (Date.now() > deadline) throw new Error('no pairing PIN appeared in the banner');
    await sleep(150);
  }
}

export async function startSandbox(): Promise<Sandbox> {
  const dir = fs.realpathSync.native(
    await fsp.mkdtemp(path.join(os.tmpdir(), 'landrop-e2e-')),
  );

  const archive = path.join(dir, 'Archive');
  const inbox = path.join(dir, 'Inbox');
  await fsp.mkdir(path.join(archive, 'Reports'), { recursive: true });
  await fsp.mkdir(inbox, { recursive: true });

  await fsp.writeFile(path.join(archive, 'alpha.txt'), 'alpha contents');
  await fsp.writeFile(path.join(archive, 'beta.txt'), 'beta contents');
  await fsp.writeFile(path.join(archive, 'gamma.md'), '# gamma');
  await fsp.writeFile(path.join(archive, 'Reports', 'q1.txt'), 'q1');

  await fsp.writeFile(
    path.join(dir, 'landrop.config.json'),
    JSON.stringify({
      port: PORT,
      bindHost: '127.0.0.1',
      deviceName: 'E2E-Laptop',
      roots: [
        { id: 'archive', label: 'Archive', path: './Archive', writable: true },
        { id: 'inbox', label: 'Inbox', path: './Inbox', writable: true },
      ],
      thumbnails: false,
    }),
  );

  // Run the real server binary, pointed at the sandbox by its working
  // directory — findConfigPath walks up from cwd.
  const child: ChildProcess = spawn(
    process.execPath,
    [path.join(REPO, 'apps', 'server', 'src', 'index.js')],
    {
      cwd: dir,
      // The web client is served from the repo's build, not the sandbox.
      env: { ...process.env, LANDROP_WEB_ROOT: path.join(REPO, 'apps', 'web', 'dist') },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  // The PIN is only ever printed, never exposed by an API — so the way to get
  // it in a test is the same way a person does: read the terminal.
  let banner = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    banner += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    if (text.trim()) process.stderr.write(`[landrop] ${text}`);
  });

  await waitForHealth();

  const pin = await waitForPin(() => banner);

  // A device paired up front, so tests that are not about pairing can start
  // in the file browser.
  const paired = await fetch(`${BASE_URL}/api/pair/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin, deviceName: 'E2E Browser', platform: 'web' }),
  }).then((response) => response.json() as Promise<{ ok: boolean; data: PairPayload }>);

  if (!paired.ok) throw new Error(`fixture could not pair: ${JSON.stringify(paired)}`);

  return {
    dir,
    archive,
    inbox,
    pin,
    token: paired.data.token,
    deviceId: paired.data.deviceId,
    async stop() {
      child.kill('SIGKILL');
      await sleep(300);
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
