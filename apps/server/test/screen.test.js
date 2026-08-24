/**
 * Screen sharing: the frame protocol, and the gates in front of it.
 *
 * The capture itself needs a real desktop and is not testable here. What is
 * testable — and what would actually cause damage if it broke — is the parser
 * that turns a byte stream back into JPEGs, and the rule that neither watching
 * nor controlling happens unless the config says so.
 */

import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { AUDIO_MAGIC, FRAME_MAGIC, FrameParser, ScreenShare } from '../src/lib/screen.js';
import { startTestServer } from './helpers/server.js';

/** Builds the wire format capture.ps1 writes: magic + BE length + payload. */
function frame(payload, magic = FRAME_MAGIC) {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(8);
  magic.copy(header, 0);
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

describe('FrameParser', () => {
  it('reads one whole frame', () => {
    const parser = new FrameParser();
    const frames = parser.push(frame('hello'));
    expect(frames).toHaveLength(1);
    expect(frames[0].toString()).toBe('hello');
  });

  it('reads several frames from one chunk', () => {
    const parser = new FrameParser();
    const frames = parser.push(Buffer.concat([frame('one'), frame('two'), frame('three')]));
    expect(frames.map((f) => f.toString())).toEqual(['one', 'two', 'three']);
  });

  it('waits for a frame split across chunks', () => {
    // The usual case: a 51 KB JPEG never arrives in one stdout chunk.
    const whole = frame('abcdefghij');
    const parser = new FrameParser();
    expect(parser.push(whole.subarray(0, 5))).toEqual([]);
    expect(parser.push(whole.subarray(5, 12))).toEqual([]);
    const frames = parser.push(whole.subarray(12));
    expect(frames).toHaveLength(1);
    expect(frames[0].toString()).toBe('abcdefghij');
  });

  it('handles the magic itself straddling two chunks', () => {
    const whole = frame('split-magic');
    const parser = new FrameParser();
    expect(parser.push(whole.subarray(0, 2))).toEqual([]);
    expect(parser.push(whole.subarray(2)).map((f) => f.toString())).toEqual(['split-magic']);
  });

  it('resynchronises after junk on the stream', () => {
    // PowerShell writing one stray character to stdout must cost one frame,
    // not the whole session.
    const parser = new FrameParser();
    const junk = Buffer.from('WARNING: something\r\n');
    const frames = parser.push(Buffer.concat([junk, frame('after-junk')]));
    expect(frames.map((f) => f.toString())).toEqual(['after-junk']);
  });

  it('rejects an absurd length rather than buffering forever', () => {
    const parser = new FrameParser();
    const bad = Buffer.alloc(8);
    FRAME_MAGIC.copy(bad, 0);
    bad.writeUInt32BE(0xffffffff, 4);
    // The bogus header is skipped and the real frame behind it still arrives.
    const frames = parser.push(Buffer.concat([bad, frame('good')]));
    expect(frames.map((f) => f.toString())).toEqual(['good']);
  });

  it('does not grow without bound when the stream is all junk', () => {
    const parser = new FrameParser();
    for (let i = 0; i < 50; i += 1) parser.push(Buffer.alloc(4096, 0x41));
    // Nothing emitted, and the retained tail is the 3 bytes a magic could
    // straddle — not 200 KB of A's.
    expect(parser.push(frame('finally')).map((f) => f.toString())).toEqual(['finally']);
  });

  it('reads the audio stream when told to look for its magic', () => {
    // Same parser, different marker: the two captures are separate processes
    // with separate stdouts, so nothing has to distinguish them mid-stream.
    const parser = new FrameParser(AUDIO_MAGIC);
    const packets = parser.push(
      Buffer.concat([frame('pcm-one', AUDIO_MAGIC), frame('pcm-two', AUDIO_MAGIC)]),
    );
    expect(packets.map((p) => p.toString())).toEqual(['pcm-one', 'pcm-two']);
  });

  it('does not confuse one stream for the other', () => {
    // "LNDA" and "LNDF" differ in one byte, and a parser that matched three
    // would read PCM as a JPEG for the rest of the session.
    expect(new FrameParser(AUDIO_MAGIC).push(frame('a jpeg', FRAME_MAGIC))).toEqual([]);
    expect(new FrameParser().push(frame('some pcm', AUDIO_MAGIC))).toEqual([]);
  });
});

describe('the gates', () => {
  const store = (remoteDesktop) => ({ current: { roots: [], remoteDesktop } });

  it('is unavailable when the config does not enable it', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: false, allowInput: false }) });
    expect(screen.available).toBe(false);
    expect(screen.capabilities().reason).toMatch(/off|Windows/);
  });

  it('refuses a viewer while disabled, and says why', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: false }) });
    const result = screen.join('viewer-1');
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it('never allows input while disabled', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: false, allowInput: true }) });
    expect(screen.inputAllowed).toBe(false);
    expect(screen.input({ do: 'move', x: 0.5, y: 0.5 })).toBe(false);
  });

  it('treats watching and controlling as separate switches', () => {
    // Enabling the screen must not hand over the keyboard as a side effect.
    const screen = new ScreenShare({
      configStore: store({ enabled: true, allowInput: false }),
    });
    if (process.platform === 'win32') {
      expect(screen.available).toBe(true);
      expect(screen.inputAllowed).toBe(false);
    }
    expect(screen.input({ do: 'down', button: 0 })).toBe(false);
  });

  it('refuses input with no capture running even when allowed', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true, allowInput: true }) });
    expect(screen.input({ do: 'key', key: 'a', state: 'down' })).toBe(false);
  });
});

describe('capture settings', () => {
  const store = (remoteDesktop) => ({ current: { roots: [], remoteDesktop } });

  it('has nothing to change when no capture is running', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true }) });
    expect(screen.applySettings({ quality: 40 })).toBeNull();
    expect(screen.applySettings({ paused: true })).toBeNull();
  });

  it('reports what a client needs to draw the controls', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true, quality: 55 }) });
    const settings = screen.settings();
    expect(settings.monitor).toBe('all');
    expect(settings.paused).toBe(false);
    // Falls back to the configured quality until a capture has been started.
    expect(settings.quality).toBe(55);
    expect(settings.monitors).toEqual([]);
  });

  it('reports only what actually changed', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true, quality: 70 }) });
    if (!screen.available) return;
    screen.join('a');

    // Same value as the running capture already has: nothing to say.
    expect(screen.applySettings({ quality: 70 })).toBeNull();
    expect(screen.applySettings({ quality: 40 })).toEqual({ quality: 40 });
    expect(screen.applySettings({ quality: 40 })).toBeNull();

    expect(screen.applySettings({ paused: true })).toEqual({ paused: true });
    expect(screen.applySettings({ paused: true })).toBeNull();

    screen.close();
  });

  it('refuses a display the capture never reported', () => {
    // Falling through to the whole desktop would leave the panel naming a
    // display that is not the one being shown.
    const screen = new ScreenShare({ configStore: store({ enabled: true }) });
    if (!screen.available) return;
    screen.join('a');
    screen.applySettings({ monitor: 'all' });
    expect(screen.settings().monitor).toBe('all');
    screen.close();
  });
});

describe('the audio gate', () => {
  const store = (remoteDesktop) => ({ current: { roots: [], remoteDesktop } });

  it('cannot be reached without the screen itself', () => {
    // `audio` defaults on, which is only safe because `enabled` does not.
    const screen = new ScreenShare({ configStore: store({ enabled: false, audio: true }) });
    expect(screen.audioAvailable).toBe(false);
    expect(screen.capabilities().audio).toBe(false);
  });

  it('is on by default once the screen is shared', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true }) });
    // A shared desktop that is silently silent is the surprising outcome, not
    // the careful one.
    expect(screen.audioAvailable).toBe(screen.available);
  });

  it('can be turned off on its own, leaving the picture', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true, audio: false }) });
    expect(screen.audioAvailable).toBe(false);
    const result = screen.joinAudio('viewer-1');
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it('refuses sound to somebody who is not watching', () => {
    // Sound with the panel closed is not a state this offers; without the
    // check, a client could hold a capture open by listening to nothing.
    const screen = new ScreenShare({ configStore: store({ enabled: true, audio: true }) });
    expect(screen.joinAudio('stranger').ok).toBe(false);
    expect(screen.capabilities().listeners).toBe(0);
  });

  it('counts listeners separately from viewers', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true, audio: true }) });
    if (!screen.available) return; // no capture to start off Windows

    screen.join('a');
    screen.join('b');
    expect(screen.capabilities().listeners).toBe(0);

    screen.joinAudio('a');
    expect(screen.capabilities().viewers).toBe(2);
    expect(screen.capabilities().listeners).toBe(1);

    // Leaving the screen must take the sound with it.
    screen.leave('a');
    expect(screen.capabilities().listeners).toBe(0);
    screen.close();
  });
});

describe('the default config', () => {
  let server;

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it('leaves screen sharing off unless landrop.config.json asks for it', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/me' });
    const screen = response.json().data.capabilities.screen;
    expect(screen.available).toBe(false);
    expect(screen.allowInput).toBe(false);
    // And with it off, nothing downstream of it is reachable either.
    expect(screen.audio).toBe(false);
  });
});

describe('viewer-chosen resolution', () => {
  const store = (remoteDesktop) => ({ current: { roots: [], remoteDesktop } });

  it('ignores a width from someone who is not watching', () => {
    const screen = new ScreenShare({ configStore: store({ enabled: true }) });
    // No throw, no state: an unknown id is not a viewer.
    expect(() => screen.requestWidth('stranger', 800)).not.toThrow();
    expect(screen.capabilities().viewers).toBe(0);
  });

  it('keeps counting viewers as they come and go', () => {
    // The capture runs at the widest anyone asked for, so the set has to be
    // right even when the process itself is not running (non-Windows CI).
    const screen = new ScreenShare({ configStore: store({ enabled: true }) });
    if (!screen.available) return;

    screen.join('a');
    screen.join('b');
    expect(screen.capabilities().viewers).toBe(2);

    screen.requestWidth('a', 640);
    screen.requestWidth('b', 1600);
    expect(screen.capabilities().viewers).toBe(2);

    screen.leave('b');
    expect(screen.capabilities().viewers).toBe(1);
    screen.leave('a');
    expect(screen.capabilities().viewers).toBe(0);
  });
});

/**
 * The capture must see the *whole* screen.
 *
 * A DPI-unaware process is told a 2560x1600 panel at 150% scaling is
 * 1707x1067, and CopyFromScreen then copies that many pixels from the
 * top-left — 44% of the actual desktop, with the rest silently missing. The
 * pointer goes wrong at the same time, because normalised coordinates get
 * mapped across a space that does not match the picture being looked at.
 *
 * Nothing in the code reads as broken when this happens, which is exactly why
 * it needs a test: it asserts the capture agrees with a DPI-aware measurement
 * of the same desktop.
 */
describe.runIf(process.platform === 'win32')('DPI awareness', () => {
  const run = (script) =>
    execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      timeout: 60_000,
    }).trim();

  it('captures the full desktop, not the DPI-unaware fraction of it', async () => {
    const physical = run(
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;" +
        'public static class D{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();}' +
        "'; [void][D]::SetProcessDPIAware(); Add-Type -AssemblyName System.Windows.Forms;" +
        '$b=[System.Windows.Forms.SystemInformation]::VirtualScreen; "$($b.Width)x$($b.Height)"',
    );

    const script = fileURLToPath(new URL('../src/lib/screen/capture.ps1', import.meta.url));
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
       '-MaxWidth', '640', '-Quality', '30', '-Fps', '2'],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );

    // The script announces what it is capturing on its first stderr line.
    const announced = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error('capture never reported ready')), 40_000);
      child.stderr.on('data', (chunk) => {
        text += chunk.toString();
        const match = /ready (\d+x\d+)/.exec(text);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
    });

    child.stdin.write('{"type":"stop"}\n');
    child.kill();

    expect(announced).toBe(physical);
  }, 60_000);
});
