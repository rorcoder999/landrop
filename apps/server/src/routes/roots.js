import { RATE_LIMIT_LISTING } from '@landrop/shared';

/**
 * The sidebar's source of truth. Deliberately does not expose `realPath` —
 * a client has no use for the server's directory layout, and leaking it tells
 * an attacker exactly what to aim a traversal at.
 */
export default async function rootsRoutes(app) {
  app.get(
    '/api/roots',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async () => ({
      ok: true,
      data: app.landrop.config.roots.map((root) => ({
        id: root.id,
        label: root.label,
        writable: root.writable === true,
      })),
    }),
  );
}
