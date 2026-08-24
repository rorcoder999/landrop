import { ClientMessageSchema, WS_PATH } from '@landrop/shared';
import { tokenFromRequest } from '../lib/auth.js';

/**
 * WS /ws (§4).
 *
 * A browser cannot set an Authorization header on a WebSocket, so the token
 * arrives as a query parameter. That means it can end up in a server access
 * log, which is acceptable here — the log is on the same machine as the files
 * the token grants access to — but it is the reason the handshake is
 * authenticated explicitly rather than relying on the global auth hook.
 */
export default async function wsRoutes(app) {
  app.get(WS_PATH, { websocket: true, config: { rateLimit: false } }, async (connection, request) => {
    const socket = connection.socket ?? connection;

    let device;
    try {
      device = await app.landrop.tokens.verify(tokenFromRequest(request));
    } catch {
      // 4001 is in the private-use range; the client reads it as "pair again"
      // rather than retrying forever.
      socket.close(4001, 'unauthorized');
      return;
    }

    app.landrop.devices.touch(device.deviceId, Date.now());
    const session = app.landrop.realtime.add(socket, device);

    socket.on('message', (raw) => {
      let parsed;
      try {
        parsed = ClientMessageSchema.safeParse(JSON.parse(raw.toString()));
      } catch {
        return; // not JSON; ignore rather than dropping the connection
      }
      if (!parsed.success) return;
      app.landrop.realtime.handle(session, parsed.data);
    });

    socket.on('close', () => {
      app.landrop.realtime.remove(session);
    });

    socket.on('error', () => {
      app.landrop.realtime.remove(session);
    });
  });
}
