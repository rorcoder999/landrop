/**
 * What the Transfer Bay shows.
 *
 * Two kinds of thing appear on the same rail: server-side jobs (copy, move,
 * delete...) polled from /api/ops, and browser-side uploads which only this tab
 * knows about. They are normalised into one `Strip` shape so §7's rail does not
 * have to care which is which.
 *
 * Polling until Phase 6 brings the WebSocket. The interval backs off to nothing
 * when there is no active work, so an idle tab is not a busy tab.
 */

import { create } from 'zustand';
import type { ConflictPrompt, Job } from '@landrop/shared';
import { api } from '../api/client.ts';
import type { UploadHandle } from '../api/uploads.ts';

export type StripKind =
  | 'copy'
  | 'move'
  | 'rename'
  | 'mkdir'
  | 'newfile'
  | 'delete'
  | 'duplicate'
  | 'compress'
  | 'extract'
  | 'checksum'
  | 'restore'
  | 'trash_empty'
  | 'move_pairs'
  | 'upload';

export type StripState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'awaiting_decision'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface Strip {
  id: string;
  source: 'job' | 'upload';
  kind: StripKind;
  state: StripState;
  /** Left of the arrow on the strip. */
  from: string;
  /** Right of the arrow. Empty when the operation has no destination. */
  to: string;
  movedBytes: number;
  totalBytes: number;
  doneItems: number;
  totalItems: number;
  bytesPerSec: number;
  etaSeconds: number | null;
  errors: Array<{ path: string; message: string }>;
  conflict: ConflictPrompt | null;
  undoable: boolean;
  startedAt: number;
  finishedAt: number | null;
  /** Only uploads carry live controls; jobs are controlled over HTTP. */
  handle?: UploadHandle;
}

const ACTIVE: StripState[] = ['queued', 'running', 'paused', 'awaiting_decision'];
export const isActive = (state: StripState) => ACTIVE.includes(state);

/** §7: completed strips hold for 4 seconds, then slide out. */
const HOLD_MS = 4000;

/** The server already reduces a job's operands to one line; §7 just prints it. */
const describeJob = (job: Job): { from: string; to: string } =>
  job.summary ?? { from: '—', to: '' };

/** One shape, whether the job arrived over the socket or from a poll. */
function toStrip(job: Job): Strip {
  const { from, to } = describeJob(job);
  return {
    id: job.id,
    source: 'job',
    kind: job.kind as StripKind,
    state: job.state as StripState,
    from,
    to,
    movedBytes: job.progress.movedBytes,
    totalBytes: job.progress.totalBytes,
    doneItems: job.progress.doneItems,
    totalItems: job.progress.totalItems,
    bytesPerSec: job.progress.bytesPerSec,
    etaSeconds: job.progress.etaSeconds,
    errors: job.errors.map((error) => ({ path: error.path, message: error.message })),
    conflict: job.conflict,
    undoable: job.undoable,
    startedAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

interface TransferState {
  strips: Strip[];
  collapsed: boolean;
  polling: boolean;

  setCollapsed(collapsed: boolean): void;
  startPolling(): void;
  stopPolling(): void;
  pollNow(): Promise<void>;
  /** Apply one job pushed over the WebSocket. */
  applyJob(job: Job): void;

  addUpload(strip: Omit<Strip, 'source'>): void;
  updateUpload(id: string, patch: Partial<Strip>): void;

  cancel(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  decide(id: string, decision: string, applyToAll: boolean): Promise<void>;
  dismiss(id: string): void;

  /** The one-line aggregate the collapsed bay shows. */
  summary(): { count: number; bytes: number; etaSeconds: number | null };
}

let timer: ReturnType<typeof setInterval> | null = null;
const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useTransfers = create<TransferState>((set, get) => ({
  strips: [],
  collapsed: false,
  polling: false,

  setCollapsed(collapsed) {
    set({ collapsed });
  },

  startPolling() {
    if (timer) return;
    set({ polling: true });
    void get().pollNow();
    timer = setInterval(() => void get().pollNow(), 700);
  },

  stopPolling() {
    if (timer) clearInterval(timer);
    timer = null;
    set({ polling: false });
  },

  applyJob(job) {
    const strip = toStrip(job);
    set((state) => {
      const existing = state.strips.findIndex((candidate) => candidate.id === strip.id);
      const strips =
        existing === -1
          ? [strip, ...state.strips]
          : state.strips.map((candidate, index) => (index === existing ? strip : candidate));
      return { strips: strips.sort((a, b) => b.startedAt - a.startedAt) };
    });

    // §7: a completed strip holds for four seconds, then slides out.
    if (!isActive(strip.state) && !holdTimers.has(strip.id)) {
      holdTimers.set(
        strip.id,
        setTimeout(() => {
          holdTimers.delete(strip.id);
          set((state) => ({ strips: state.strips.filter((x) => x.id !== strip.id) }));
        }, HOLD_MS),
      );
    }
  },

  async pollNow() {
    try {
      const { active, finished } = await api.jobs();
      const relevant = [...active, ...finished.slice(0, 12)];

      set((state) => {
        const uploads = state.strips.filter((strip) => strip.source === 'upload');
        const jobs: Strip[] = relevant.map(toStrip);

        // Finished strips hold for four seconds; schedule their exit once.
        for (const strip of jobs) {
          if (!isActive(strip.state) && !holdTimers.has(strip.id)) {
            const age = Date.now() - (strip.finishedAt ?? Date.now());
            holdTimers.set(
              strip.id,
              setTimeout(() => {
                holdTimers.delete(strip.id);
                set((s) => ({ strips: s.strips.filter((x) => x.id !== strip.id) }));
              }, Math.max(0, HOLD_MS - age)),
            );
          }
        }

        const stillShown = new Set(state.strips.map((strip) => strip.id));
        const kept = jobs.filter(
          (strip) => isActive(strip.state) || stillShown.has(strip.id) || holdTimers.has(strip.id),
        );

        return { strips: [...uploads, ...kept].sort((a, b) => b.startedAt - a.startedAt) };
      });
    } catch {
      // Offline. The connection banner says so; the bay just stops updating.
    }
  },

  addUpload(strip) {
    set((state) => ({
      strips: [{ ...strip, source: 'upload' } as Strip, ...state.strips],
    }));
  },

  updateUpload(id, patch) {
    set((state) => ({
      strips: state.strips.map((strip) => (strip.id === id ? { ...strip, ...patch } : strip)),
    }));

    if (patch.state && !isActive(patch.state) && !holdTimers.has(id)) {
      holdTimers.set(
        id,
        setTimeout(() => {
          holdTimers.delete(id);
          set((state) => ({ strips: state.strips.filter((strip) => strip.id !== id) }));
        }, HOLD_MS),
      );
    }
  },

  async cancel(id) {
    const strip = get().strips.find((s) => s.id === id);
    if (!strip) return;
    if (strip.source === 'upload') {
      await strip.handle?.cancel();
      get().updateUpload(id, { state: 'cancelled' });
      return;
    }
    await api.cancelJob(id).catch(() => {});
    void get().pollNow();
  },

  async pause(id) {
    const strip = get().strips.find((s) => s.id === id);
    if (!strip) return;
    if (strip.source === 'upload') {
      strip.handle?.pause();
      get().updateUpload(id, { state: 'paused' });
      return;
    }
    await api.pauseJob(id).catch(() => {});
    void get().pollNow();
  },

  async resume(id) {
    await api.resumeJob(id).catch(() => {});
    void get().pollNow();
  },

  async decide(id, decision, applyToAll) {
    await api.decideJob(id, decision, applyToAll).catch(() => {});
    void get().pollNow();
  },

  dismiss(id) {
    const held = holdTimers.get(id);
    if (held) {
      clearTimeout(held);
      holdTimers.delete(id);
    }
    set((state) => ({ strips: state.strips.filter((strip) => strip.id !== id) }));
  },

  summary() {
    const active = get().strips.filter((strip) => isActive(strip.state));
    const bytes = active.reduce(
      (sum, strip) => sum + Math.max(0, strip.totalBytes - strip.movedBytes),
      0,
    );
    const etas = active
      .map((strip) => strip.etaSeconds)
      .filter((eta): eta is number => eta !== null);
    return {
      count: active.length,
      bytes,
      etaSeconds: etas.length > 0 ? Math.max(...etas) : null,
    };
  },
}));
