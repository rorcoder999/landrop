/**
 * The WebSocket and the filesystem watcher.
 *
 * These bind a real port: `app.inject` cannot perform a WebSocket handshake,
 * and the point of the test is the handshake, the auth on it, and the frames
 * that follow.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startTestServer } from './helpers/server.js';

let server;
let port;
const sockets = [];

beforeEach(async () => {
  server = await startTestServer();
  await server.app.listen({ port: 0, host: '127.0.0.1' });
  port = server.app.server.address().port;
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    try {
      socket.close();
    } catch {
      /* already gone */
    }
  }
  await server.close();
});

/** Open a socket and resolve once it is either open or closed by the server. */
function connect(token = server.paired.token) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  sockets.push(socket);
  socket.messages = [];
  socket.on('message', (raw) => socket.messages.push(JSON.parse(raw.toString())));
  return socket;
}

const opened = (socket) =>
  new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('close', (code) => reject(new Error(`closed ${code}`)));
    socket.once('error', reject);
  });

const closedWith = (socket) =>
  new Promise((resolve) => socket.once('close', (code) => resolve(code)));

/** Wait for a frame of `type`, or fail. */
async function waitFor(socket, type, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = socket.messages.find((message) => message.type === type);
    if (found) return found;
    if (Date.now() > deadline) {
      throw new Error(
        `no "${type}" frame; saw [${socket.messages.map((m) => m.type).join(', ')}]`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe('WS /ws — handshake', () => {
  it('accepts a paired device and says it is ready', async () => {
    const socket = connect();
    await opened(socket);
    const ready = await waitFor(socket, 'ready');
    expect(ready.deviceId).toBe(server.paired.deviceId);
  });

  it('closes an unauthenticated socket with a code the client can read', async () => {
    const socket = connect('not-a-token');
    // 4001 is private-use: "pair again", not "retry forever".
    expect(await closedWith(socket)).toBe(4001);
  });

  it('closes a socket held by a revoked device', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    await server.app.inject({
      method: 'DELETE',
      url: `/api/devices/${server.paired.deviceId}`,
    });

    expect(await closedWith(socket)).toBe(4003);
  });
});

describe('WS /ws — messages', () => {
  it('answers a ping', async () => {
    const socket = connect();
    await opened(socket);
    socket.send(JSON.stringify({ type: 'ping' }));
    await waitFor(socket, 'pong');
  });

  it('ignores malformed frames instead of dropping the connection', async () => {
    const socket = connect();
    await opened(socket);
    socket.send('not json at all');
    socket.send(JSON.stringify({ type: 'watch.subscribe' })); // missing root
    socket.send(JSON.stringify({ type: 'ping' }));
    await waitFor(socket, 'pong');
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });
});

describe('WS /ws — filesystem watching', () => {
  it('reports a change in a subscribed directory', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    socket.send(JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: 'Sub' }));
    // chokidar needs a moment to attach before a change will be seen.
    await new Promise((resolve) => setTimeout(resolve, 400));

    await fsp.writeFile(path.join(server.docs, 'Sub', 'watched.txt'), 'hello');

    const changed = await waitFor(socket, 'fs.changed');
    expect(changed).toMatchObject({ root: 'docs', path: 'Sub' });
  });

  it('stops watching when the last subscriber leaves', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    socket.send(JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: 'Sub' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys).toContain('docs:Sub');

    socket.send(JSON.stringify({ type: 'watch.unsubscribe', root: 'docs', path: 'Sub' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys).not.toContain('docs:Sub');
  });

  it('reference-counts a directory two clients are both viewing', async () => {
    const first = connect();
    const second = connect();
    await Promise.all([opened(first), opened(second)]);

    first.send(JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: '' }));
    second.send(JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: '' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys).toContain('docs:');

    // One leaving must not blind the other.
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys).toContain('docs:');
  });

  it('refuses to watch outside a root', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    socket.send(
      JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: '../../../etc' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    // The subscription is simply not established.
    expect(server.realtime.watchedKeys).toEqual([]);
  });

  it('drops every watcher when a client disconnects', async () => {
    const socket = connect();
    await opened(socket);
    socket.send(JSON.stringify({ type: 'watch.subscribe', root: 'docs', path: 'Sub' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys.length).toBe(1);

    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.realtime.watchedKeys).toEqual([]);
  });
});

describe('WS /ws — job events', () => {
  it('pushes job progress and completion, so the bay need not poll', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    await server.app.inject({
      method: 'POST',
      url: '/api/ops/duplicate',
      payload: { src: [{ root: 'docs', path: 'notes.txt' }] },
    });

    const done = await waitFor(socket, 'job.done');
    expect(done.job.kind).toBe('duplicate');
    expect(done.job.state).toBe('done');
    // §7 prints "source -> destination" from this.
    expect(done.job.summary.from).toBe('notes.txt');
  });

  /**
   * The frame-drop rule has to mean the same thing at every frame size.
   *
   * It did not, and the failure was invisible from every angle that mattered:
   * the limit was a flat 256 KB, written when a frame was 51 KB, and at 2560
   * wide a frame is 334 KB — so one frame in flight already exceeded the limit
   * and the next was dropped unconditionally, whatever the link was doing. A
   * capture producing 20 fps delivered under 10, and turning quality *up* made
   * it worse, because bigger frames dropped more often.
   *
   * Tested against the hub directly rather than over a real socket: the whole
   * question is what the rule does at a given `bufferedAmount`, and a real
   * socket on loopback will never sit at one.
   */
  it('sizes the frame-drop threshold from the frame, not from a constant', async () => {
    const hub = server.app.landrop.realtime;

    /** A socket that reports a fixed backlog and records what it accepted. */
    const socketWithBacklog = (bufferedAmount) => ({
      readyState: 1,
      bufferedAmount,
      accepted: [],
      send(data) {
        if (typeof data !== 'string') this.accepted.push(data.length);
      },
      close() {},
    });

    const bigFrame = Buffer.alloc(334 * 1024, 1);
    const smallFrame = Buffer.alloc(51 * 1024, 1);

    // One big frame in flight is not a backlog: it is one frame.
    const oneBigInFlight = socketWithBacklog(bigFrame.length);
    const a = hub.add(oneBigInFlight, { deviceId: 'a', name: 'a' });
    a.screen = true;
    expect(a.sendFrame(bigFrame, Math.max(256 * 1024, bigFrame.length * 2))).toBe(true);
    hub.remove(a);

    // Three of them is, and the frame is dropped rather than queued — a
    // viewer on a slow link wants the current screen, not a replay.
    const threeBigInFlight = socketWithBacklog(bigFrame.length * 3);
    const b = hub.add(threeBigInFlight, { deviceId: 'b', name: 'b' });
    b.screen = true;
    expect(b.sendFrame(bigFrame, Math.max(256 * 1024, bigFrame.length * 2))).toBe(false);
    hub.remove(b);

    // And the floor still protects the small-frame case it was written for.
    const smallBacklog = socketWithBacklog(200 * 1024);
    const c = hub.add(smallBacklog, { deviceId: 'c', name: 'c' });
    c.screen = true;
    expect(c.sendFrame(smallFrame, Math.max(256 * 1024, smallFrame.length * 2))).toBe(true);
    hub.remove(c);
  });

  it('announces a newly paired device to everyone already connected', async () => {
    const socket = connect();
    await opened(socket);
    await waitFor(socket, 'ready');

    await server.injectRaw({
      method: 'POST',
      url: '/api/pair/init',
      payload: { pin: server.pins.pin, deviceName: 'Second Phone', platform: 'android' },
    });

    const joined = await waitFor(socket, 'device.joined');
    expect(joined.device.name).toBe('Second Phone');
  });
});
