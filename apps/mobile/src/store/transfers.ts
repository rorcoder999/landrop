/**
 * The phone's transfer list — the same idea as the web client's Transfer Bay,
 * rendered as a screen rather than a rail because a phone has no bottom rail
 * to spare.
 */

import { create } from 'zustand';
import type { Job } from '@landrop/shared';
import { api } from '../api/client.ts';
import type { UploadHandle } from '../api/uploads.ts';
import { useServers } from './servers.ts';

export type TransferState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'awaiting_decision'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface Transfer {
  id: string;
  source: 'upload' | 'job';
  kind: string;
  state: TransferState;
  from: string;
  to: string;
  movedBytes: number;
  totalBytes: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  handle?: UploadHandle;
}

const ACTIVE: TransferState[] = ['queued', 'running', 'paused', 'awaiting_decision'];
export const isActive = (state: TransferState) => ACTIVE.includes(state);

interface TransfersState {
  transfers: Transfer[];
  add(transfer: Transfer): void;
  update(id: string, patch: Partial<Transfer>): void;
  remove(id: string): void;
  clearFinished(): void;
  /** Merge server-side jobs in, so a move started on the phone is visible. */
  syncJobs(): Promise<void>;
  activeCount(): number;
}

export const useTransfers = create<TransfersState>((set, get) => ({
  transfers: [],

  add(transfer) {
    set((state) => ({ transfers: [transfer, ...state.transfers] }));
  },

  update(id, patch) {
    set((state) => ({
      transfers: state.transfers.map((transfer) =>
        transfer.id === id ? { ...transfer, ...patch } : transfer,
      ),
    }));
  },

  remove(id) {
    set((state) => ({ transfers: state.transfers.filter((transfer) => transfer.id !== id) }));
  },

  clearFinished() {
    set((state) => ({ transfers: state.transfers.filter((t) => isActive(t.state)) }));
  },

  async syncJobs() {
    const connection = useServers.getState().connection();
    if (!connection) return;

    try {
      const { active, finished } = await api.jobs(connection);
      const jobs: Transfer[] = [...active, ...finished.slice(0, 8)].map((job: Job) => ({
        id: job.id,
        source: 'job' as const,
        kind: job.kind,
        state: job.state as TransferState,
        from: job.summary?.from ?? '',
        to: job.summary?.to ?? '',
        movedBytes: job.progress.movedBytes,
        totalBytes: job.progress.totalBytes,
        error: job.errors[0]?.message ?? null,
        startedAt: job.createdAt,
        finishedAt: job.finishedAt,
      }));

      set((state) => {
        const uploads = state.transfers.filter((transfer) => transfer.source === 'upload');
        return {
          transfers: [...uploads, ...jobs].sort((a, b) => b.startedAt - a.startedAt),
        };
      });
    } catch {
      // Offline: the list simply stops updating rather than emptying.
    }
  },

  activeCount() {
    return get().transfers.filter((transfer) => isActive(transfer.state)).length;
  },
}));
