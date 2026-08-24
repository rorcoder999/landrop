/**
 * mDNS advertisement (§1), so a phone on the same LAN finds the server without
 * anyone typing an IP address.
 *
 * Advertising is best-effort: a machine with mDNS blocked, or another responder
 * already bound to port 5353, must not stop the server from serving. Discovery
 * is a convenience; the address still works when it fails.
 */

import { Bonjour } from 'bonjour-service';
import { MDNS_SERVICE_TYPE } from '@landrop/shared';

export class Discovery {
  #bonjour = null;
  #service = null;
  #logger;

  constructor({ logger = console } = {}) {
    this.#logger = logger;
  }

  /**
   * @param {object} args
   * @param {string} args.deviceName  shown in a phone's server list
   * @param {number} args.port
   * @returns {boolean} whether advertising started
   */
  start({ deviceName, port, protocolVersion = 1 }) {
    try {
      this.#bonjour = new Bonjour();
      this.#service = this.#bonjour.publish({
        name: deviceName,
        type: MDNS_SERVICE_TYPE,
        protocol: 'tcp',
        port,
        // TXT records let a client show a useful list before connecting.
        txt: { v: String(protocolVersion), name: deviceName },
      });
      return true;
    } catch (err) {
      this.#logger?.warn?.(
        `mDNS advertisement unavailable (${err?.message ?? err}); clients can still connect by address`,
      );
      this.#bonjour = null;
      this.#service = null;
      return false;
    }
  }

  async stop() {
    try {
      this.#service?.stop?.();
      // Sends the goodbye packet, so a phone's list does not keep a dead entry.
      await new Promise((resolve) => {
        if (!this.#bonjour) return resolve(undefined);
        this.#bonjour.unpublishAll(() => resolve(undefined));
        setTimeout(resolve, 500);
      });
      this.#bonjour?.destroy?.();
    } catch {
      /* shutting down anyway */
    }
    this.#bonjour = null;
    this.#service = null;
  }
}
