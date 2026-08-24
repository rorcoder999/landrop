/**
 * The WebSocket connection (§4).
 *
 * This is what lets the transfer bay stop polling: job frames arrive as they
 * happen, and `fs.changed` refreshes the listing when something else on the
 * network touches the folder being viewed.
 *
 * Polling is kept as a fallback and starts only if the socket cannot be
 * established — a working app on a flaky network beats a correct-looking one
 * that silently stops updating.
 */

import { useEffect, useRef } from 'react';
import { SCREEN_AUDIO_MAGIC, type ServerMessage } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useBrowse } from '../store/browse.ts';
import { useScreen } from '../store/screen.ts';
import { useTransfers } from '../store/transfers.ts';
import { useUi } from '../store/ui.ts';

/** Back off on repeated failures rather than hammering a server that is down. */
const RETRY_MS = [500, 1000, 2000, 5000, 10_000];

export function useRealtime(): void {
  const token = useAuth((state) => state.token);
  const location = useBrowse((state) => state.location);

  const socketRef = useRef<WebSocket | null>(null);
  const attemptRef = useRef(0);
  const closedByUs = useRef(false);
  // Held in a ref so reconnecting does not need the effect to re-run.
  const watchRef = useRef<{ root: string; path: string } | null>(null);

  useEffect(() => {
    watchRef.current = location ? { root: location.root, path: location.path } : null;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN && watchRef.current) {
      socket.send(JSON.stringify({ type: 'watch.unsubscribe' }));
      socket.send(JSON.stringify({ type: 'watch.subscribe', ...watchRef.current }));
    }
  }, [location]);

  useEffect(() => {
    if (!token) return;

    closedByUs.current = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
      // A browser cannot set headers on a WebSocket, so the token goes in the
      // query string; the server reads it there for this route only.
      const url = `${scheme}://${window.location.host}/ws?token=${encodeURIComponent(token)}`;

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        useTransfers.getState().startPolling();
        return;
      }
      socketRef.current = socket;
      /*
       * Bytes rather than Blobs, because two different streams now share this
       * socket and telling them apart means reading the first four bytes.
       * Reading them out of a Blob is asynchronous, which would put a promise
       * in front of every frame; an ArrayBuffer is already here.
       */
      socket.binaryType = 'arraybuffer';

      socket.onopen = () => {
        attemptRef.current = 0;
        // The screen store talks over this socket but does not own it.
        useScreen.getState().setSender((message) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
        });
        if (useScreen.getState().open) useScreen.getState().start();
        // Live updates make polling redundant.
        useTransfers.getState().stopPolling();
        if (watchRef.current) {
          socket.send(JSON.stringify({ type: 'watch.subscribe', ...watchRef.current }));
        }
      };

      socket.onmessage = (event) => {
        // Screen frames and audio are the only binary traffic on this socket,
        // and they arrive far more often than anything else — so they are
        // checked first and never go near JSON.parse.
        if (event.data instanceof ArrayBuffer) {
          onBinary(event.data);
          return;
        }

        let message: ServerMessage;
        try {
          message = JSON.parse(event.data as string) as ServerMessage;
        } catch {
          return;
        }
        handle(message);
      };

      socket.onclose = (event) => {
        /*
         * A socket that has already been replaced must not tear down the one
         * that replaced it. React's StrictMode mounts the effect twice, so the
         * first socket's `close` lands *after* the second is open and
         * delivering — and this handler used to clear the sender and mark the
         * screen not-running for the live one. The panel then showed frames
         * while Control and Sound stayed disabled forever, which is only
         * visible in `npm run dev:web` but is the same race any reconnect can
         * lose.
         */
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        useScreen.getState().setSender(null);
        useScreen.getState().onState({ running: false });
        if (closedByUs.current) return;

        // 4001/4003: the token is finished. Reconnecting cannot help.
        if (event.code === 4001 || event.code === 4003) {
          useAuth.getState().signOut();
          useUi.getState().toast('This device was unpaired.', { tone: 'error' });
          return;
        }

        // Fall back to polling while the socket is down, so the bay keeps
        // moving even if the WebSocket never comes back.
        useTransfers.getState().startPolling();
        const delay = RETRY_MS[Math.min(attemptRef.current, RETRY_MS.length - 1)] ?? 10_000;
        attemptRef.current += 1;
        retryTimer = setTimeout(connect, delay);
      };

      socket.onerror = () => {
        // `close` always follows; the reconnect is handled there.
      };
    };

    connect();

    return () => {
      closedByUs.current = true;
      if (retryTimer) clearTimeout(retryTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [token]);
}

/**
 * Which stream a binary message belongs to.
 *
 * Audio carries a four-byte tag and video does not — see SCREEN_AUDIO_MAGIC
 * for why round that way. A JPEG always begins `FF D8 FF`, so there is no
 * picture that can be mistaken for a packet of sound.
 */
function onBinary(data: ArrayBuffer): void {
  const head = new Uint8Array(data, 0, Math.min(4, data.byteLength));
  const isAudio =
    head.length === 4 &&
    head[0] === SCREEN_AUDIO_MAGIC.charCodeAt(0) &&
    head[1] === SCREEN_AUDIO_MAGIC.charCodeAt(1) &&
    head[2] === SCREEN_AUDIO_MAGIC.charCodeAt(2) &&
    head[3] === SCREEN_AUDIO_MAGIC.charCodeAt(3);

  if (isAudio) {
    useScreen.getState().onAudio(data.slice(4));
    return;
  }
  useScreen.getState().onFrame(new Blob([data], { type: 'image/jpeg' }));
}

function handle(message: ServerMessage): void {
  switch (message.type) {
    case 'job.progress':
    case 'job.done':
    case 'job.failed': {
      useTransfers.getState().applyJob(message.job);
      // Something finished: what is on screen may be stale.
      if (message.type !== 'job.progress') void useBrowse.getState().refresh();
      return;
    }

    case 'fs.changed': {
      const location = useBrowse.getState().location;
      // Only refresh for the folder actually on screen; the server scopes its
      // watchers, but a stale frame can still arrive mid-navigation.
      if (location && location.root === message.root && location.path === message.path) {
        void useBrowse.getState().refresh();
      }
      return;
    }

    case 'device.joined':
      useUi.getState().toast(`${message.device.name} paired.`);
      return;

    case 'clipboard.updated': {
      // Another device copied or cut. Adopt it, so pasting here does what the
      // user expects (§9).
      const clipboard = message.clipboard;
      if (!clipboard || clipboard.kind !== 'files') {
        useUi.getState().setClipboard(null);
        return;
      }
      const refs = clipboard.items as Array<{ root: string; path: string }>;
      if (refs.length === 0) return;
      useUi.getState().setClipboard({
        mode: clipboard.mode,
        root: refs[0]?.root ?? '',
        paths: refs.map((ref) => ref.path),
      });
      return;
    }

    case 'send.received': {
      const { send } = message;
      const from = send.fromDeviceName ?? 'another device';
      const count = send.refs.length;
      useUi
        .getState()
        .toast(
          `${from} sent you ${count} item${count === 1 ? '' : 's'}${send.note ? `: ${send.note}` : ''}.`,
        );
      // Acknowledge so it is not re-delivered on the next connect.
      void api.ackSend(send.id).catch(() => {});

      // Jump to what arrived when it is a single, unambiguous item.
      const first = send.refs[0];
      if (first && count === 1) {
        const parent = first.path.includes('/')
          ? first.path.slice(0, first.path.lastIndexOf('/'))
          : '';
        void useBrowse
          .getState()
          .navigate({ root: first.root, path: parent })
          .then(() => useBrowse.getState().setSelection([first.path]));
      }
      return;
    }

    case 'share.hit':
      useUi.getState().toast(`Someone opened the link to ${message.path || 'a shared item'}.`);
      return;

    case 'screen.state': {
      const state = message as Extract<ServerMessage, { type: 'screen.state' }>;
      useScreen.getState().onState(state);
      // The refusal is worth saying out loud once — it is almost always
      // "screen sharing is off in landrop.config.json".
      if (!state.running && state.reason) {
        useUi.getState().toast(state.reason, { tone: 'error' });
      }
      return;
    }

    case 'screen.stats':
      useScreen.getState().onStats(message.stats);
      return;

    // The most frequent message on this socket by a wide margin, and the
    // cheapest — it is here above the rest for both reasons.
    case 'screen.cursor':
      useScreen.getState().onCursor(message);
      return;

    case 'screen.clipboard':
      useScreen.getState().onClipboard(message.text);
      useUi
        .getState()
        .toast(message.text ? 'Clipboard copied from that desktop.' : 'Its clipboard is empty.');
      return;

    case 'screen.audio': {
      useScreen.getState().onAudioState(message);
      if (!message.streaming && message.reason) {
        useUi.getState().toast(message.reason, { tone: 'error' });
      }
      return;
    }

    default:
  }
}
