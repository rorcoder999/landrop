/**
 * Chunked, resumable uploads from the phone (§9).
 *
 * React Native's `fetch` has no `File.slice`, and `expo-file-system` cannot
 * stream a byte range into a request body. So each chunk is read as base64,
 * written to a scratch file, and uploaded with `FileSystem.uploadAsync` in
 * binary mode — which is also what allows the transfer to continue in the
 * background on iOS.
 *
 * The extra write per chunk is the price of a real resumable upload on this
 * platform; at 8 MiB chunks it is a rounding error next to the transfer itself.
 */

import * as FileSystem from 'expo-file-system';
import { DEFAULT_CHUNK_SIZE } from '@landrop/shared';
import { api, ApiError, type Connection } from './client.ts';
import { chunkRange, clientIdFor, remainingChunks } from '../lib/chunks.ts';

export interface UploadTarget {
  root: string;
  /** Destination folder, relative to the root. Usually the configured inbox. */
  path: string;
}

export interface UploadSource {
  uri: string;
  name: string;
  size: number;
  /** Used only to keep the client id stable across restarts. */
  modifiedAt?: number;
}

export interface UploadCallbacks {
  onStart?(status: { uploadId: string; alreadyHave: number; totalChunks: number }): void;
  onProgress?(sentBytes: number, totalBytes: number): void;
  onDone?(result: { name: string; path: string; sha256: string }): void;
  onError?(error: Error): void;
}

export interface UploadHandle {
  /** Stop after the chunk in flight; the server session stays resumable. */
  pause(): void;
  cancel(): Promise<void>;
}

const scratchDir = () => `${FileSystem.cacheDirectory}landrop-chunks/`;

async function ensureScratch(): Promise<string> {
  const dir = scratchDir();
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  return dir;
}

/**
 * Upload one file, resuming whatever the server already holds.
 *
 * Chunks go one at a time: on a LAN the bottleneck is disk and wire, not
 * request latency, and a single in-flight chunk makes pause and progress exact.
 */
export async function uploadFile(
  connection: Connection,
  source: UploadSource,
  target: UploadTarget,
  callbacks: UploadCallbacks = {},
  options: { chunkSize?: number; conflictPolicy?: string } = {},
): Promise<UploadHandle> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  let paused = false;
  let cancelled = false;
  let uploadId: string | null = null;

  const handle: UploadHandle = {
    pause() {
      paused = true;
    },
    async cancel() {
      cancelled = true;
      paused = true;
      if (uploadId) await api.uploadAbort(connection, uploadId).catch(() => {});
    },
  };

  void (async () => {
    const dir = await ensureScratch();
    let scratch: string | null = null;

    try {
      const status = await api.uploadInit(connection, {
        root: target.root,
        path: target.path,
        name: source.name,
        size: source.size,
        chunkSize,
        // Stable across app restarts, so a killed upload rejoins its own
        // session instead of starting a second one.
        clientId: clientIdFor({
          root: target.root,
          path: target.path,
          name: source.name,
          size: source.size,
          modifiedAt: source.modifiedAt,
        }),
      });
      uploadId = status.uploadId;

      callbacks.onStart?.({
        uploadId: status.uploadId,
        alreadyHave: status.receivedChunks.length,
        totalChunks: status.totalChunks,
      });

      let sent = status.receivedBytes;
      callbacks.onProgress?.(sent, source.size);

      const missing = remainingChunks(source.size, status.chunkSize, status.receivedChunks);

      for (const plan of missing) {
        if (paused || cancelled) return;

        // Read the slice, stage it, upload it, drop it.
        const base64 = await FileSystem.readAsStringAsync(source.uri, {
          encoding: FileSystem.EncodingType.Base64,
          position: plan.start,
          length: plan.length,
        });

        scratch = `${dir}${status.uploadId}-${plan.index}`;
        await FileSystem.writeAsStringAsync(scratch, base64, {
          encoding: FileSystem.EncodingType.Base64,
        });

        const response = await FileSystem.uploadAsync(
          `${connection.baseUrl}/api/upload/${status.uploadId}/${plan.index}`,
          scratch,
          {
            httpMethod: 'PUT',
            uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
            headers: {
              'content-type': 'application/octet-stream',
              ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {}),
            },
          },
        );

        await FileSystem.deleteAsync(scratch, { idempotent: true });
        scratch = null;

        if (response.status < 200 || response.status >= 300) {
          throw new ApiError(
            'UPLOAD_INVALID',
            `chunk ${plan.index} was rejected (${response.status})`,
            response.status,
          );
        }

        sent += plan.length;
        callbacks.onProgress?.(sent, source.size);
      }

      if (paused || cancelled) return;

      const entry = await api.uploadDone(
        connection,
        status.uploadId,
        options.conflictPolicy ?? 'rename',
      );
      callbacks.onDone?.({ name: entry.name, path: entry.path, sha256: entry.sha256 });
    } catch (error) {
      if (scratch) await FileSystem.deleteAsync(scratch, { idempotent: true }).catch(() => {});
      if (paused || cancelled) return;
      callbacks.onError?.(error as Error);
    }
  })();

  return handle;
}

/** Ask the server what it already holds, without sending anything. */
export async function inspectResumable(
  connection: Connection,
  source: UploadSource,
  target: UploadTarget,
  chunkSize = DEFAULT_CHUNK_SIZE,
) {
  const status = await api.uploadInit(connection, {
    root: target.root,
    path: target.path,
    name: source.name,
    size: source.size,
    chunkSize,
    clientId: clientIdFor({
      root: target.root,
      path: target.path,
      name: source.name,
      size: source.size,
      modifiedAt: source.modifiedAt,
    }),
  });
  return {
    uploadId: status.uploadId,
    have: status.receivedChunks.length,
    total: status.totalChunks,
    remaining: remainingChunks(source.size, status.chunkSize, status.receivedChunks).length,
    firstMissing:
      status.totalChunks > 0 && status.receivedChunks.length < status.totalChunks
        ? chunkRange(
            remainingChunks(source.size, status.chunkSize, status.receivedChunks)[0]?.index ?? 0,
            source.size,
            status.chunkSize,
          )
        : null,
  };
}

/** Clear staged chunks left by a crash. */
export async function clearScratch(): Promise<void> {
  await FileSystem.deleteAsync(scratchDir(), { idempotent: true }).catch(() => {});
}
