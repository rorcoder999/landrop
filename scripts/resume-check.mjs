/**
 * §15 item 3: "a 4 GB upload survives the server being killed and resumes
 * byte-exact."
 *
 * This is a real run, not a test double. It starts the real server over a
 * throwaway sandbox, pairs the way a browser does, pushes chunks until the
 * halfway mark, SIGKILLs the process mid-flight, restarts it, asks which
 * chunks actually landed, sends the rest, and compares the sha256 the server
 * computed during assembly against one computed here from the bytes that were
 * generated. It fails loudly on any mismatch.
 *
 * The number that matters is the size, so it is an argument:
 *
 *   node scripts/resume-check.mjs                # 4 GiB, the §15 figure
 *   node scripts/resume-check.mjs --size 128MiB  # a fast smoke run
 *   node scripts/resume-check.mjs --keep         # leave the sandbox to inspect
 *
 * Bytes are generated rather than read from a file: a deterministic 8 MiB
 * pattern with the chunk index stamped into its first eight bytes. That keeps
 * peak memory at one chunk, makes every chunk distinct — so a mis-ordered
 * assembly cannot pass — and means the resumed half is regenerated rather than
 * remembered, which is what a real client has to do too.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LANDROP_RESUME_PORT ?? 7801);
const BASE = `http://127.0.0.1:${PORT}`;
const CHUNK_SIZE = 8 * 1024 * 1024;

/* ------------------------------------------------------------------ *
 * Arguments
 * ------------------------------------------------------------------ */

const UNITS = { b: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 };

function parseSize(text) {
  const match = /^(\d+(?:\.\d+)?)\s*(b|kib|mib|gib)?$/i.exec(text.trim());
  if (!match) throw new Error(`cannot read a size from "${text}"`);
  return Math.round(Number(match[1]) * UNITS[(match[2] ?? 'b').toLowerCase()]);
}

const argv = process.argv.slice(2);
const sizeArg = argv.includes('--size') ? argv[argv.indexOf('--size') + 1] : '4GiB';
const TOTAL_BYTES = parseSize(sizeArg);
const KEEP = argv.includes('--keep');

/* ------------------------------------------------------------------ *
 * Deterministic bytes
 * ------------------------------------------------------------------ */

const pattern = randomBytes(CHUNK_SIZE);

/** The bytes of chunk `index`, distinct from every other chunk's. */
function chunkBytes(index, length) {
  pattern.writeUInt32BE(index, 0);
  // >>> 0 because XOR in JavaScript yields a signed 32-bit result.
  pattern.writeUInt32BE((index ^ 0xa5a5a5a5) >>> 0, 4);
  return length === CHUNK_SIZE ? pattern : pattern.subarray(0, length);
}

const totalChunks = Math.ceil(TOTAL_BYTES / CHUNK_SIZE);
const chunkLength = (index) =>
  index === totalChunks - 1 ? TOTAL_BYTES - index * CHUNK_SIZE : CHUNK_SIZE;

/* ------------------------------------------------------------------ *
 * The server under test
 * ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mib = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

function say(message) {
  process.stdout.write(`${new Date().toISOString().slice(11, 19)}  ${message}\n`);
}

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error('the server did not come up');
    await sleep(200);
  }
}

/**
 * The spawned server, module-scoped so a failure anywhere can still take it
 * down — an orphaned child holds the event loop open and the script hangs
 * instead of reporting the thing that actually went wrong.
 */
let running = null;

function startServer(dir) {
  const child = spawn(process.execPath, [path.join(REPO, 'apps', 'server', 'src', 'index.js')], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running = child;
  let banner = '';
  child.stdout.on('data', (chunk) => {
    banner += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) process.stderr.write(`[landrop] ${text}\n`);
  });
  return { child, banner: () => banner };
}

async function pair(readBanner) {
  const deadline = Date.now() + 20_000;
  let pin = null;
  for (;;) {
    pin = /\bPIN\s+(\d{6})\b/.exec(readBanner())?.[1] ?? null;
    if (pin) break;
    if (Date.now() > deadline) throw new Error('no pairing PIN appeared');
    await sleep(150);
  }

  const response = await fetch(`${BASE}/api/pair/init`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pin, deviceName: 'resume-check', platform: 'other' }),
  });
  const body = await response.json();
  if (!body.ok) throw new Error(`pairing failed: ${JSON.stringify(body)}`);
  return body.data.token;
}

async function api(token, url, options = {}) {
  const response = await fetch(`${BASE}${url}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  });
  const body = await response.json();
  if (!body.ok) throw new Error(`${url} → ${JSON.stringify(body.error)}`);
  return body.data;
}

async function putChunk(token, uploadId, index) {
  const response = await fetch(`${BASE}/api/upload/${uploadId}/${index}`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/octet-stream',
    },
    body: chunkBytes(index, chunkLength(index)),
  });
  if (!response.ok) throw new Error(`chunk ${index} → HTTP ${response.status}`);
  await response.json();
}

/* ------------------------------------------------------------------ *
 * The run
 * ------------------------------------------------------------------ */

async function main() {
  const dir = fs.realpathSync.native(await fsp.mkdtemp(path.join(os.tmpdir(), 'landrop-resume-')));
  const inbox = path.join(dir, 'Inbox');
  await fsp.mkdir(inbox, { recursive: true });
  await fsp.writeFile(
    path.join(dir, 'landrop.config.json'),
    JSON.stringify({
      port: PORT,
      bindHost: '127.0.0.1',
      deviceName: 'resume-check',
      roots: [{ id: 'inbox', label: 'Inbox', path: './Inbox', writable: true }],
      thumbnails: false,
    }),
  );

  say(`sandbox ${dir}`);
  say(`target ${mib(TOTAL_BYTES)} in ${totalChunks} chunks of ${mib(CHUNK_SIZE)}`);

  // The digest to beat, computed from the same generator the uploader uses.
  const expected = createHash('sha256');
  for (let index = 0; index < totalChunks; index += 1) {
    expected.update(chunkBytes(index, chunkLength(index)));
  }
  const expectedHex = expected.digest('hex');
  say(`expected sha256 ${expectedHex}`);

  let server = startServer(dir);
  await waitForHealth();
  const token = await pair(server.banner);

  const name = `resume-${TOTAL_BYTES}.bin`;
  const clientId = `resume-check-${TOTAL_BYTES}`;
  const init = await api(token, '/api/upload/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      root: 'inbox',
      path: '',
      name,
      size: TOTAL_BYTES,
      chunkSize: CHUNK_SIZE,
      clientId,
    }),
  });

  // --- First half, then the kill.
  const killAt = Math.floor(totalChunks / 2);
  const startedAt = Date.now();
  for (let index = 0; index < killAt; index += 1) {
    await putChunk(token, init.uploadId, index);
    if (index % 32 === 31) say(`sent ${index + 1}/${totalChunks}`);
  }
  say(`sent ${killAt}/${totalChunks} — killing the server`);
  server.child.kill('SIGKILL');
  await sleep(500);

  // --- Restart. The token is in the database, so it survives; the upload is
  // found again by clientId, the way a client that lost its uploadId does it.
  server = startServer(dir);
  await waitForHealth();
  say('server back up');

  const rejoined = await api(token, '/api/upload/init', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      root: 'inbox',
      path: '',
      name,
      size: TOTAL_BYTES,
      chunkSize: CHUNK_SIZE,
      clientId,
    }),
  });
  if (rejoined.uploadId !== init.uploadId) {
    throw new Error('rejoining by clientId produced a different upload');
  }

  const status = await api(token, `/api/upload/${rejoined.uploadId}`);
  const have = new Set(status.receivedChunks);
  say(`server kept ${have.size} of the ${killAt} chunks sent (${mib(status.receivedBytes)})`);
  if (have.size > killAt) {
    throw new Error('the server claims chunks that were never sent');
  }

  // --- Everything that is missing, in order.
  let sent = 0;
  for (let index = 0; index < totalChunks; index += 1) {
    if (have.has(index)) continue;
    await putChunk(token, rejoined.uploadId, index);
    sent += 1;
    if (sent % 32 === 0) say(`resent ${sent} of ${totalChunks - have.size}`);
  }

  const result = await api(token, `/api/upload/${rejoined.uploadId}/done`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conflictPolicy: 'overwrite' }),
  });

  const elapsed = (Date.now() - startedAt) / 1000;
  say(`assembled in ${elapsed.toFixed(1)}s → ${result.path}`);

  // --- Verify: the server's digest, and the file actually on disk.
  const onDisk = path.join(inbox, result.path);
  const stats = await fsp.stat(onDisk);

  const problems = [];
  if (result.sha256 !== expectedHex) {
    problems.push(`server digest ${result.sha256} != expected ${expectedHex}`);
  }
  if (stats.size !== TOTAL_BYTES) {
    problems.push(`file is ${stats.size} bytes, expected ${TOTAL_BYTES}`);
  }

  // Re-hash the file itself, so the check does not rest on the server's own
  // arithmetic about what it wrote.
  const disk = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(onDisk, { highWaterMark: 4 * 1024 * 1024 });
    stream.on('data', (chunk) => disk.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const diskHex = disk.digest('hex');
  if (diskHex !== expectedHex) problems.push(`on-disk digest ${diskHex} != expected ${expectedHex}`);

  server.child.kill('SIGKILL');
  await sleep(300);
  if (!KEEP) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  else say(`sandbox kept at ${dir}`);

  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`FAIL  ${problem}\n`);
    process.exitCode = 1;
    return;
  }

  say(`OK — ${mib(TOTAL_BYTES)} resumed across a SIGKILL, byte-exact`);
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  running?.kill('SIGKILL');
  process.exitCode = 1;
});
