/**
 * Which of this machine's addresses another device can actually reach.
 *
 * Pure, and separate from index.js, so it can be tested without booting a
 * server — index.js is a bootstrap that runs `main()` on import.
 *
 * The rule that shapes this: an address is only worth printing if typing it
 * into a phone could work. `os.networkInterfaces()` does not make that
 * distinction — a Wi-Fi adapter that never got a DHCP lease still reports an
 * address, and it still shows up as "up".
 */

import os from 'node:os';

/** Tailscale hands out addresses from the 100.64.0.0/10 CGNAT range. */
export function isTailnetAddress(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

/**
 * 169.254.0.0/16 — what Windows assigns itself when DHCP never answered.
 *
 * The interface reports it like any other address, but nothing outside this
 * machine can route to it. Printing one as the pairing URL sends someone off to
 * type an address into a phone that can never connect, and the failure looks
 * like the app being broken rather than the Wi-Fi not being joined.
 */
export function isLinkLocal(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 169 && b === 254;
}

/**
 * Flattens `os.networkInterfaces()` down to the addresses worth offering.
 *
 * @param {ReturnType<typeof os.networkInterfaces>} interfaces
 * @returns {Array<{ name: string, address: string, tailnet: boolean }>}
 */
export function pickAddresses(interfaces) {
  const found = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      if (isLinkLocal(address.address)) continue;
      found.push({ name, address: address.address, tailnet: isTailnetAddress(address.address) });
    }
  }
  return found;
}

export const reachableAddresses = () => pickAddresses(os.networkInterfaces());

/**
 * The address a phone should be pointed at: tailnet if there is one, because it
 * keeps working off this network; otherwise the LAN.
 *
 * Falls back to `localhost`, which is not a cop-out — with nothing routable,
 * this machine really is the only place the URL works, and the banner says so
 * rather than inventing an address.
 */
export function preferredHost(addresses) {
  return addresses.find((entry) => entry.tailnet)?.address ?? addresses[0]?.address ?? 'localhost';
}
