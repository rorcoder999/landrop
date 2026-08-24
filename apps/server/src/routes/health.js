/** Unauthenticated by design (§3.5) — it is how a client checks reachability. */
export default async function healthRoutes(app) {
  app.get('/healthz', async () => ({
    ok: true,
    data: {
      status: 'ok',
      deviceName: app.landrop.config.deviceName,
      uptimeSeconds: Math.round(process.uptime()),
    },
  }));
}
