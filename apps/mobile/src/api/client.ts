/**
 * The API client, pointed at whichever server this app is connected to.
 *
 * Same `{ ok, data }` envelope as the web client, so the unwrapping lives in
 * one place. The difference is that a phone talks to *several* servers over its
 * life, so the base URL and token are parameters rather than ambient.
 */

import type {
  DeviceInfo,
  Entry,
  Job,
  JobListResult,
  ListResult,
  MeResult,
  PairResult,
  StatResult,
  TrashItem,
  UploadStatus,
} from '@landrop/shared';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; detail?: unknown } };

export interface Connection {
  baseUrl: string;
  token: string | null;
}

/** A phone roams; a request that hangs forever looks like a frozen app. */
const TIMEOUT_MS = 15_000;

async function request<T>(
  connection: Connection,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  const headers = new Headers(init.headers);
  if (connection.token && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${connection.token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${connection.baseUrl}${path}`, {
      ...init,
      headers,
      signal: init.signal ?? controller.signal,
    });
  } catch (cause) {
    const aborted = (cause as Error)?.name === 'AbortError';
    throw new ApiError(
      aborted ? 'TIMEOUT' : 'OFFLINE',
      aborted ? 'The server did not answer.' : 'Could not reach the server.',
      0,
    );
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 204) return undefined as T;

  let payload: Envelope<T>;
  try {
    payload = (await response.json()) as Envelope<T>;
  } catch {
    throw new ApiError('INTERNAL', `The server answered oddly (${response.status}).`, response.status);
  }

  if (!payload.ok) {
    throw new ApiError(payload.error.code, payload.error.message, response.status);
  }
  return payload.data;
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const query = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  return search.toString();
};

/** Media URLs the platform fetches itself, so they carry the token in the query. */
export function fileUrl(connection: Connection, root: string, path: string, download = false) {
  return `${connection.baseUrl}/api/file?${query({
    root,
    path,
    download: download ? 1 : undefined,
    token: connection.token ?? undefined,
  })}`;
}

export function thumbUrl(connection: Connection, root: string, path: string, w: number) {
  return `${connection.baseUrl}/api/thumb?${query({
    root,
    path,
    w,
    token: connection.token ?? undefined,
  })}`;
}

export const api = {
  /** Reachability, and the server's name for the discover list. */
  health: (connection: Connection) =>
    request<{ status: string; deviceName: string }>(connection, '/healthz'),

  pair: (connection: Connection, body: { pin: string; deviceName: string; platform: string }) =>
    request<PairResult>(connection, '/api/pair/init', json(body)),

  me: (connection: Connection) => request<MeResult>(connection, '/api/me'),
  devices: (connection: Connection) => request<DeviceInfo[]>(connection, '/api/devices'),

  roots: (connection: Connection) =>
    request<Array<{ id: string; label: string; writable: boolean }>>(connection, '/api/roots'),

  list: (
    connection: Connection,
    params: { root: string; path: string; sort?: string; order?: string; showHidden?: boolean },
  ) =>
    request<ListResult>(
      connection,
      `/api/list?${query({
        root: params.root,
        path: params.path,
        sort: params.sort,
        order: params.order,
        showHidden: params.showHidden ? 1 : 0,
      })}`,
    ),

  stat: (connection: Connection, root: string, path: string) =>
    request<StatResult>(connection, `/api/stat?${query({ root, path })}`),

  text: (connection: Connection, root: string, path: string) =>
    request<{ content: string; mtime: number; size: number }>(
      connection,
      `/api/text?${query({ root, path })}`,
    ),

  /* ---------------------------------------------------------------- *
   * Operations
   * ---------------------------------------------------------------- */

  copy: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/copy', json(body)),
  move: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/move', json(body)),
  rename: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/rename', json(body)),
  mkdir: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/mkdir', json(body)),
  remove: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/delete', json(body)),
  duplicate: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/duplicate', json(body)),
  compress: (connection: Connection, body: unknown) =>
    request<Job>(connection, '/api/ops/compress', json(body)),

  jobs: (connection: Connection) => request<JobListResult>(connection, '/api/ops'),
  job: (connection: Connection, id: string) => request<Job>(connection, `/api/ops/${id}`),
  cancelJob: (connection: Connection, id: string) =>
    request<Job>(connection, `/api/ops/${id}/cancel`, { method: 'POST' }),
  undoJob: (connection: Connection, id: string) =>
    request<Job>(connection, `/api/ops/${id}/undo`, { method: 'POST' }),

  trash: (connection: Connection) => request<TrashItem[]>(connection, '/api/trash'),

  /* ---------------------------------------------------------------- *
   * Uploads
   * ---------------------------------------------------------------- */

  uploadInit: (
    connection: Connection,
    body: {
      root: string;
      path: string;
      name: string;
      size: number;
      chunkSize: number;
      clientId?: string;
    },
  ) => request<UploadStatus>(connection, '/api/upload/init', json(body)),

  uploadStatus: (connection: Connection, id: string) =>
    request<UploadStatus>(connection, `/api/upload/${id}`),

  uploadDone: (connection: Connection, id: string, conflictPolicy: string) =>
    request<Entry & { sha256: string }>(
      connection,
      `/api/upload/${id}/done`,
      json({ conflictPolicy }),
    ),

  uploadAbort: (connection: Connection, id: string) =>
    request<unknown>(connection, `/api/upload/${id}`, { method: 'DELETE' }),
};
