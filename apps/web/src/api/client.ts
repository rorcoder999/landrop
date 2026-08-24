/**
 * Typed wrapper over the LANDROP HTTP API.
 *
 * Every response is the `{ ok, data } | { ok, error }` envelope from §4, so the
 * unwrapping happens once, here, and callers deal in data or a thrown
 * `ApiError` carrying the shared error code.
 */

import { getToken } from '../store/auth.ts';
import type {
  ClipboardState,
  DeviceInfo,
  Entry,
  Favorite,
  Job,
  MeResult,
  PairResult,
  RecentEntry,
  Ref,
  SendItem,
  ShareInfo,
  JobListResult,
  ListResult,
  RootInfo,
  SearchEvent,
  StatResult,
  ActivityResult,
  SyncMode,
  SyncPair,
  SyncPlanResult,
  TrashItem,
  UploadStatus,
} from '@landrop/shared';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail: unknown;

  constructor(code: string, message: string, status: number, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; detail?: unknown } };

/** Fires when the server rejects our token, so the app can show pairing again. */
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  onUnauthorized = handler;
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // §3.5: every route but pairing and /healthz needs the device token.
  const token = getToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${token}`);
  }
  init = { ...init, headers };

  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (cause) {
    // A dropped LAN connection is the common case; name it plainly.
    throw new ApiError('OFFLINE', 'Lost connection to the server.', 0, cause);
  }

  if (response.status === 204) return undefined as T;

  let payload: Envelope<T>;
  try {
    payload = (await response.json()) as Envelope<T>;
  } catch {
    throw new ApiError(
      'INTERNAL',
      `The server returned an unreadable response (${response.status}).`,
      response.status,
    );
  }

  if (!payload.ok) {
    // A revoked device is not an error the caller can do anything about; the
    // app has to go back to the pairing screen.
    if (response.status === 401) onUnauthorized?.();
    throw new ApiError(payload.error.code, payload.error.message, response.status, payload.error.detail);
  }
  return payload.data;
}

/**
 * A POST body, carrying the token.
 *
 * The token used to be added by `request()` alone, which was right until
 * something had to bypass `request()`. `downloadZip` does — its response is a
 * zip stream, not an envelope — and so it sent no credential at all and every
 * folder download came back 401. The whole server side of that endpoint had
 * thirteen tests and all of them passed, because none of them went through the
 * client.
 *
 * Attaching it here makes every caller correct by construction rather than by
 * remembering. `request()` still checks before setting, so it is not doubled.
 */
const json = (body: unknown): RequestInit => {
  const token = getToken();
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
};

const query = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  return search.toString();
};

/* ------------------------------------------------------------------ *
 * URLs the browser fetches directly (img src, video src, downloads)
 * ------------------------------------------------------------------ */

/**
 * An `<img src>` or `<video src>` cannot carry an Authorization header, so
 * these URLs carry the token as a query parameter. It is the same credential
 * either way; the difference is only that it appears in the server's access log.
 */
export const fileUrl = (root: string, path: string, download = false) =>
  `/api/file?${query({
    root,
    path,
    download: download ? 1 : undefined,
    token: getToken() ?? undefined,
  })}`;

export const thumbUrl = (root: string, path: string, w: number) =>
  `/api/thumb?${query({ root, path, w, token: getToken() ?? undefined })}`;

/* ------------------------------------------------------------------ *
 * Browsing
 * ------------------------------------------------------------------ */

export const api = {
  health: () => request<{ status: string; deviceName: string }>('/healthz'),

  /* ---------------------------------------------------------------- *
   * Pairing and devices
   * ---------------------------------------------------------------- */

  pair: (body: { pin: string; deviceName: string; platform: string }) =>
    request<PairResult>('/api/pair/init', json(body)),

  me: () => request<MeResult>('/api/me'),
  devices: () => request<DeviceInfo[]>('/api/devices'),
  revokeDevice: (id: string) =>
    request<{ id: string }>(`/api/devices/${id}`, { method: 'DELETE' }),

  roots: () => request<RootInfo[]>('/api/roots'),

  list: (params: {
    root: string;
    path: string;
    sort?: string;
    order?: string;
    showHidden?: boolean;
  }) =>
    request<ListResult>(
      `/api/list?${query({
        root: params.root,
        path: params.path,
        sort: params.sort,
        order: params.order,
        showHidden: params.showHidden ? 1 : 0,
      })}`,
    ),

  stat: (root: string, path: string, hash = false) =>
    request<StatResult>(`/api/stat?${query({ root, path, hash: hash ? 1 : 0 })}`),

  text: (root: string, path: string) =>
    request<{ root: string; path: string; content: string; mtime: number; size: number }>(
      `/api/text?${query({ root, path })}`,
    ),

  saveText: (body: { root: string; path: string; content: string; expectedMtime: number }) =>
    request<{ mtime: number; size: number }>('/api/text', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),

  /* ---------------------------------------------------------------- *
   * Operations — every one returns a job
   * ---------------------------------------------------------------- */

  copy: (body: unknown) => request<Job>('/api/ops/copy', json(body)),
  move: (body: unknown) => request<Job>('/api/ops/move', json(body)),
  rename: (body: unknown) => request<Job>('/api/ops/rename', json(body)),
  mkdir: (body: unknown) => request<Job>('/api/ops/mkdir', json(body)),
  newfile: (body: unknown) => request<Job>('/api/ops/newfile', json(body)),
  remove: (body: unknown) => request<Job>('/api/ops/delete', json(body)),
  duplicate: (body: unknown) => request<Job>('/api/ops/duplicate', json(body)),
  compress: (body: unknown) => request<Job>('/api/ops/compress', json(body)),
  extract: (body: unknown) => request<Job>('/api/ops/extract', json(body)),
  checksum: (body: unknown) => request<Job>('/api/ops/checksum', json(body)),

  jobs: () => request<JobListResult>('/api/ops'),
  job: (id: string) => request<Job>(`/api/ops/${id}`),
  cancelJob: (id: string) => request<Job>(`/api/ops/${id}/cancel`, { method: 'POST' }),
  pauseJob: (id: string) => request<Job>(`/api/ops/${id}/pause`, { method: 'POST' }),
  resumeJob: (id: string) => request<Job>(`/api/ops/${id}/resume`, { method: 'POST' }),
  decideJob: (id: string, decision: string, applyToAll: boolean) =>
    request<Job>(`/api/ops/${id}/decision`, json({ decision, applyToAll })),
  undoJob: (id: string) => request<Job>(`/api/ops/${id}/undo`, { method: 'POST' }),

  /* ---------------------------------------------------------------- *
   * Trash
   * ---------------------------------------------------------------- */

  trash: () => request<TrashItem[]>('/api/trash'),

  /** §3.7's audit trail, read back. Read-only: there is no writer here. */
  activity: (limit = 200) => request<ActivityResult>(`/api/activity?limit=${limit}`),

  /* ---------------------------------------------------------------- *
   * Sync pairs (§10)
   *
   * `plan` is the important one: §10 says nothing runs until a dry-run has
   * been shown, so planning and running are separate calls by design.
   * ---------------------------------------------------------------- */

  syncPairs: () => request<SyncPair[]>('/api/sync'),
  createSyncPair: (body: {
    name: string;
    localRoot: string;
    localPath: string;
    remoteRoot: string;
    remotePath: string;
    mode: SyncMode;
    propagateDeletes: boolean;
  }) => request<SyncPair>('/api/sync', json(body)),
  updateSyncPair: (id: string, patch: { name?: string; mode?: SyncMode; propagateDeletes?: boolean; enabled?: boolean }) =>
    request<SyncPair>(`/api/sync/${id}`, { ...json(patch), method: 'PATCH' }),
  removeSyncPair: (id: string) =>
    request<{ id: string; removed: boolean }>(`/api/sync/${id}`, { method: 'DELETE' }),
  planSync: (id: string) => request<SyncPlanResult>(`/api/sync/${id}/plan`, { method: 'POST' }),
  runSync: (id: string) => request<Job>(`/api/sync/${id}/run`, { method: 'POST' }),

  /* ---------------------------------------------------------------- *
   * Clipboard, sends, shares and the library (§4)
   * ---------------------------------------------------------------- */

  clipboard: () => request<ClipboardState | null>('/api/clipboard'),
  setClipboard: (payload: {
    kind: 'files' | 'text';
    items: unknown[];
    mode: 'copy' | 'cut';
  }) => request<ClipboardState>('/api/clipboard', json(payload)),
  clearClipboard: () => request<unknown>('/api/clipboard', { method: 'DELETE' }),

  send: (payload: { toDeviceId: string; refs: Ref[]; note?: string }) =>
    request<SendItem & { deliveredNow: boolean }>('/api/send', json(payload)),
  sends: () => request<SendItem[]>('/api/sends'),
  ackSend: (id: string) => request<unknown>(`/api/sends/${id}/ack`, { method: 'POST' }),

  createShare: (payload: {
    root: string;
    path: string;
    expiresInHours: number | null;
    password?: string;
    allowDownload: boolean;
  }) => request<ShareInfo>('/api/share', json(payload)),
  shares: () => request<ShareInfo[]>('/api/shares'),
  revokeShare: (token: string) =>
    request<unknown>(`/api/shares/${token}`, { method: 'DELETE' }),

  favorites: () => request<Favorite[]>('/api/favorites'),
  addFavorite: (payload: { root: string; path: string; label?: string }) =>
    request<Favorite>('/api/favorites', json(payload)),
  removeFavorite: (id: string) =>
    request<unknown>(`/api/favorites/${id}`, { method: 'DELETE' }),

  recent: (limit = 50) => request<RecentEntry[]>(`/api/recent?${query({ limit })}`),
  restoreTrash: (ids: string[]) => request<Job>('/api/trash/restore', json({ ids })),
  emptyTrash: () => request<Job>('/api/trash/empty', { method: 'POST' }),

  /* ---------------------------------------------------------------- *
   * Uploads
   * ---------------------------------------------------------------- */

  uploadInit: (body: {
    root: string;
    path: string;
    name: string;
    size: number;
    chunkSize: number;
    clientId?: string;
  }) => request<UploadStatus>('/api/upload/init', json(body)),

  uploadStatus: (id: string) => request<UploadStatus>(`/api/upload/${id}`),

  uploadChunk: (id: string, index: number, chunk: Blob, signal?: AbortSignal) =>
    request<{ index: number; size: number }>(`/api/upload/${id}/${index}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: chunk,
      signal,
    }),

  uploadDone: (id: string, conflictPolicy: string) =>
    request<Entry & { sha256: string }>(`/api/upload/${id}/done`, json({ conflictPolicy })),

  uploadAbort: (id: string) => request<unknown>(`/api/upload/${id}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ *
 * Search — NDJSON, streamed and cancellable (§6)
 * ------------------------------------------------------------------ */

export async function search(
  params: {
    root: string;
    path?: string;
    q: string;
    type?: string;
    minSize?: number;
    maxSize?: number;
    modifiedAfter?: number;
    limit?: number;
    showHidden?: boolean;
  },
  onEvent: (event: SearchEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(
    `/api/search?${query({
      root: params.root,
      path: params.path,
      q: params.q,
      type: params.type,
      minSize: params.minSize,
      maxSize: params.maxSize,
      modifiedAfter: params.modifiedAfter,
      limit: params.limit,
      showHidden: params.showHidden ? 1 : 0,
    })}`,
    { signal },
  );

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as Envelope<unknown> | null;
    const error = payload && !payload.ok ? payload.error : null;
    throw new ApiError(error?.code ?? 'INTERNAL', error?.message ?? 'Search failed.', response.status);
  }
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // Results are rendered as they arrive, which is the whole point of NDJSON —
  // a partial line is held back until its newline shows up.
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onEvent(JSON.parse(line) as SearchEvent);
      newline = buffer.indexOf('\n');
    }
  }
}

/* ------------------------------------------------------------------ *
 * Zip download — a POST that has to become a file the browser saves
 * ------------------------------------------------------------------ */

/**
 * Past this, a selection will not fit in a URL and has to go as a POST.
 *
 * Browsers accept far more than this and proxies do not; 2000 is the figure
 * everything agrees on, and the margin covers the root, the name and the token.
 */
const MAX_DOWNLOAD_URL = 1800;

/**
 * Download a folder or a selection as a zip.
 *
 * Two routes, and the fast one is the default. A GET is a plain navigation, so
 * the browser streams it straight to disk with its own progress and costs the
 * page nothing. The POST below has to read the entire archive into a Blob in
 * the tab before a byte can be saved — which is fine for three text files and
 * a way to run a laptop out of memory on a real folder.
 */
export function downloadZipUrl(root: string, paths: string[], name?: string): string {
  const search = new URLSearchParams();
  search.set('root', root);
  for (const path of paths) search.append('path', path);
  if (name) search.set('name', name);
  // A navigation cannot carry a header, so the token goes in the query, the
  // same way /api/file and /api/thumb already do it.
  const token = getToken();
  if (token) search.set('token', token);
  return `/api/download/zip?${search.toString()}`;
}

export async function downloadZip(root: string, paths: string[], name?: string): Promise<void> {
  const url = downloadZipUrl(root, paths, name);
  if (url.length <= MAX_DOWNLOAD_URL) {
    const anchor = document.createElement('a');
    anchor.href = url;
    // The server names the file; `download` only has to permit the save.
    anchor.download = '';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    return;
  }

  const response = await fetch('/api/download/zip', json({ root, paths, name }));
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as Envelope<unknown> | null;
    const error = payload && !payload.ok ? payload.error : null;
    throw new ApiError(
      error?.code ?? 'INTERNAL',
      error?.message ?? 'Download failed.',
      response.status,
    );
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : 'landrop.zip';

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Revoked a turn later, not immediately. `click()` only *starts* the save;
  // pulling the URL out from under it in the same tick is a race that shows up
  // as a download that silently never happens, and shows up more the larger
  // the archive is.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
