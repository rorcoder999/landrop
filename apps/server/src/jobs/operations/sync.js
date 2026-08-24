import { ErrorCode } from '@landrop/shared';
import { LandropError } from '../../lib/errors.js';
import { runPair } from '../../sync/engine.js';

/**
 * A sync pass, run as a job (§10) so it reports progress in the transfer bay
 * and can be paused or cancelled like any other operation.
 */
export function makeSync({ syncRepo }) {
  return async function sync(ctx) {
    const pair = syncRepo.getPair(ctx.request.pairId);
    if (!pair) {
      throw new LandropError(ErrorCode.SYNC_PAIR_NOT_FOUND, 'that sync pair no longer exists');
    }
    if (!pair.enabled) {
      throw new LandropError(ErrorCode.BAD_REQUEST, `"${pair.name}" is paused`);
    }

    await runPair({
      ctx,
      config: ctx.config,
      pair,
      syncRepo,
      deviceName: ctx.config.deviceName,
    });
  };
}
