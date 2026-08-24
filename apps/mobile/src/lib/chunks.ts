/**
 * Chunk planning for resumable uploads.
 *
 * Pure arithmetic, kept apart from the code that does the reading and posting,
 * because this is exactly where an off-by-one becomes a corrupt 4 GB file that
 * only shows up hours later.
 */

export interface ChunkPlan {
  index: number;
  /** Inclusive byte offset. */
  start: number;
  /** Exclusive byte offset. */
  end: number;
  length: number;
}

/** How many chunks a file of `size` breaks into. Zero bytes means zero chunks. */
export function chunkCount(size: number, chunkSize: number): number {
  if (!Number.isFinite(size) || size <= 0) return 0;
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
    throw new RangeError('chunkSize must be positive');
  }
  return Math.ceil(size / chunkSize);
}

/** The byte range of one chunk. The last one is short. */
export function chunkRange(index: number, size: number, chunkSize: number): ChunkPlan {
  const total = chunkCount(size, chunkSize);
  if (!Number.isInteger(index) || index < 0 || index >= total) {
    throw new RangeError(`chunk ${index} is outside 0..${total - 1}`);
  }
  const start = index * chunkSize;
  const end = Math.min(start + chunkSize, size);
  return { index, start, end, length: end - start };
}

/**
 * What is still missing, given what the server says it already holds.
 *
 * The server's chunk map is the authority — it reads its own chunk directory —
 * so this never assumes anything about what a previous run believed it sent.
 */
export function remainingChunks(
  size: number,
  chunkSize: number,
  received: readonly number[],
): ChunkPlan[] {
  const have = new Set(received);
  const plans: ChunkPlan[] = [];
  for (let index = 0; index < chunkCount(size, chunkSize); index += 1) {
    if (have.has(index)) continue;
    plans.push(chunkRange(index, size, chunkSize));
  }
  return plans;
}

/** Bytes already on the server, from its chunk map. */
export function receivedBytes(
  size: number,
  chunkSize: number,
  received: readonly number[],
): number {
  const total = chunkCount(size, chunkSize);
  let bytes = 0;
  for (const index of new Set(received)) {
    if (!Number.isInteger(index) || index < 0 || index >= total) continue;
    bytes += chunkRange(index, size, chunkSize).length;
  }
  return bytes;
}

/**
 * A stable id for one file going to one place.
 *
 * Must be identical across app restarts, or a resumed upload starts a second
 * server-side session and re-sends everything. Deliberately not random.
 */
export function clientIdFor(input: {
  root: string;
  path: string;
  name: string;
  size: number;
  modifiedAt?: number;
}): string {
  return [input.root, input.path, input.name, input.size, input.modifiedAt ?? 0].join('|');
}
