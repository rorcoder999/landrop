/**
 * Bounded-concurrency helpers.
 *
 * Listing a 50k-entry directory means 50k `lstat` calls. Firing them all at
 * once exhausts the libuv threadpool and starves every other request on the
 * server, including in-flight transfers; running them serially takes seconds.
 * A fixed window is the middle path.
 */

import os from 'node:os';

/** §12 sizes the thumbnail pool at cpus-1. One core stays free for the server. */
export const workerCount = () => Math.max(1, (os.cpus()?.length ?? 2) - 1);

/**
 * Map over `items` with at most `limit` promises in flight, preserving order.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, limit, fn) {
  if (items.length === 0) return [];
  const width = Math.max(1, Math.min(limit, items.length));
  const results = new Array(items.length);
  let next = 0;

  const workers = Array.from({ length: width }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });

  await Promise.all(workers);
  return results;
}

/**
 * A counting semaphore. Used to cap thumbnail generation, where the work is
 * native (sharp/ffmpeg) and the point is to bound CPU rather than to keep the
 * event loop free.
 */
export class Semaphore {
  #free;
  #queue = [];

  constructor(slots) {
    this.#free = Math.max(1, slots);
  }

  async acquire() {
    if (this.#free > 0) {
      this.#free -= 1;
      return;
    }
    await new Promise((resolve) => this.#queue.push(resolve));
  }

  release() {
    const next = this.#queue.shift();
    if (next) next();
    else this.#free += 1;
  }

  /** Run `fn` holding a slot, releasing it even if `fn` throws. */
  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}
