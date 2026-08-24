import { ListQuerySchema, RATE_LIMIT_LISTING } from '@landrop/shared';
import { getRoot, resolveSafe } from '../lib/fsguard.js';
import { listDirectory } from '../lib/entries.js';
import { parse } from '../lib/validate.js';

export default async function listRoutes(app) {
  app.get(
    '/api/list',
    { config: { rateLimit: { max: RATE_LIMIT_LISTING, timeWindow: '1 minute' } } },
    async (request) => {
      const query = parse(ListQuerySchema, request.query);
      const config = app.landrop.config;
      const root = getRoot(config, query.root);
      const safe = await resolveSafe(root, query.path, { mustExist: true });

      const data = await listDirectory({
        root,
        safe,
        config,
        canThumb: (kind) => app.landrop.thumbs.canThumb(kind),
        options: { sort: query.sort, order: query.order, showHidden: query.showHidden },
      });

      return { ok: true, data };
    },
  );
}
