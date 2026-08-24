/**
 * Browser side of the chunked upload protocol.
 *
 * §6 requires uploads to survive a page refresh. A `File` handle cannot survive
 * one, so what is persisted is the *session*: uploadId, destination, name, size.
 * After a refresh the transfer bay shows the interrupted upload and asks for the
 * file again; re-picking it resumes from the server's chunk map instead of
 * starting over. Anything that claimed to auto-resume without the file would be
 * lying.
 */

import { DEFAULT_CHUNK_SIZE } from '@landrop/shared';
import { ApiError, api } from './client.ts';

const STORAGE_KEY = 'landrop.uploads';

export interface PersistedUpload {
  uploadId: string;
  root: string;
  path: string;
  name: string;
  size: number;
  chunkSize: number;
  startedAt: number;
}

export function loadPersisted(): PersistedUpload[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PersistedUpload[]) : [];
  } catch {
    return [];
  }
}

function writePersisted(sessions: PersistedUpload[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(-50)));
  } catch {
    // Private mode or a full quota. Losing resume state is not worth a crash.
  }
}

export function rememberUpload(session: PersistedUpload): void {
  const sessions = loadPersisted().filter((s) => s.uploadId !== session.uploadId);
  sessions.push(session);
  writePersisted(sessions);
}

export function forgetUpload(uploadId: string): void {
  writePersisted(loadPersisted().filter((s) => s.uploadId !== uploadId));
}

/**
 * A stable id for one file going to one place, so a resumed upload finds its
 * own server-side session. Deliberately not random: the same file picked again
 * after a refresh must produce the same id.
 */
export function clientIdFor(file: File, root: string, path: string): string {
  return [root, path, file.name, file.size, file.lastModified].join('|');
}

export interface UploadHandle {
  /** Stop after the chunk in flight. The session stays resumable. */
  pause(): void;
  /** Abandon the upload and delete what arrived. */
  cancel(): Promise<void>;
}

export interface UploadCallbacks {
  onStart?(status: { uploadId: string; totalChunks: number; alreadyHave: number }): void;
  onProgress?(sentBytes: number, totalBytes: number): void;
  onDone?(entry: { name: string; path: string; sha256: string }): void;
  onError?(error: Error): void;
}

/**
 * Upload one file, resuming whatever the server already has.
 *
 * Chunks go one at a time on purpose. On a LAN the bottleneck is the disk and
 * the wire, not request latency, and a single in-flight chunk makes pause,
 * resume and progress exact rather than approximate.
 */
export async function uploadFile(
  file: File,
  target: { root: string; path: string },
  callbacks: UploadCallbacks = {},
  options: { chunkSize?: number; conflictPolicy?: string } = {},
): Promise<UploadHandle> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const controller = new AbortController();
  let paused = false;
  let uploadId: string | null = null;

  const handle: UploadHandle = {
    pause() {
      paused = true;
      controller.abort();
    },
    async cancel() {
      paused = true;
      controller.abort();
      if (uploadId) {
        await api.uploadAbort(uploadId).catch(() => {});
        forgetUpload(uploadId);
      }
    },
  };

  void (async () => {
    try {
      const status = await api.uploadInit({
        root: target.root,
        path: target.path,
        name: file.name,
        size: file.size,
        chunkSize,
        clientId: clientIdFor(file, target.root, target.path),
      });

      uploadId = status.uploadId;
      rememberUpload({
        uploadId: status.uploadId,
        root: target.root,
        path: target.path,
        name: file.name,
        size: file.size,
        chunkSize: status.chunkSize,
        startedAt: Date.now(),
      });

      callbacks.onStart?.({
        uploadId: status.uploadId,
        totalChunks: status.totalChunks,
        alreadyHave: status.receivedChunks.length,
      });

      const have = new Set(status.receivedChunks);
      let sent = status.receivedBytes;
      callbacks.onProgress?.(sent, file.size);

      for (let index = 0; index < status.totalChunks; index += 1) {
        if (paused) return;
        if (have.has(index)) continue;

        const start = index * status.chunkSize;
        const end = Math.min(start + status.chunkSize, file.size);
        await api.uploadChunk(status.uploadId, index, file.slice(start, end), controller.signal);

        sent += end - start;
        callbacks.onProgress?.(sent, file.size);
      }

      const entry = await api.uploadDone(status.uploadId, options.conflictPolicy ?? 'rename');
      forgetUpload(status.uploadId);
      callbacks.onDone?.({ name: entry.name, path: entry.path, sha256: entry.sha256 });
    } catch (error) {
      // A pause aborts the in-flight request; that is not a failure to report.
      if (paused && (error as Error)?.name === 'AbortError') return;
      if (error instanceof ApiError && error.code === 'OFFLINE' && paused) return;
      callbacks.onError?.(error as Error);
    }
  })();

  return handle;
}

/**
 * Walk a `DataTransfer` from a drop, including whole folders.
 * Returns files paired with the relative folder each came from.
 */
export async function filesFromDataTransfer(
  transfer: DataTransfer,
): Promise<Array<{ file: File; relativePath: string }>> {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file');
  const entries = items
    .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    return Array.from(transfer.files).map((file) => ({ file, relativePath: '' }));
  }

  const found: Array<{ file: File; relativePath: string }> = [];

  const readDirectory = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
    new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));

  async function walk(entry: FileSystemEntry, prefix: string): Promise<void> {
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) =>
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
      );
      if (file) found.push({ file, relativePath: prefix });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const next = prefix ? `${prefix}/${entry.name}` : entry.name;
    // readEntries returns at most 100 at a time and must be called until empty.
    for (;;) {
      const batch = await readDirectory(reader);
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, next);
    }
  }

  for (const entry of entries) await walk(entry, '');
  return found;
}
