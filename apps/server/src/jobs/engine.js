/**
 * The job engine.
 *
 * Every operation that touches more than one file runs here rather than inside
 * a request, because §5 requires live progress, pause, resume, cancel, a
 * conflict prompt that blocks mid-flight, and a result that survives a restart.
 *
 * In-process and dependency-free, as §1 requires: no Redis, no BullMQ.
 */

import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  JOB_HISTORY_LIMIT,
  JobState,
  TERMINAL_JOB_STATES,
  UNDOABLE_KINDS,
  UNDO_WINDOW_MS,
} from '@landrop/shared';
import { describePaths } from '../lib/refs.js';
import { LandropError } from '../lib/errors.js';

/** Thrown through an operation to unwind it when a job is cancelled. */
export class JobCancelled extends Error {
  constructor() {
    super('job cancelled');
    this.name = 'JobCancelled';
  }
}

const emptyProgress = () => ({
  totalBytes: 0,
  movedBytes: 0,
  totalItems: 0,
  doneItems: 0,
  currentPath: null,
  bytesPerSec: 0,
  etaSeconds: null,
});

/** Kinds that can safely pick up where they left off after a restart. */
const RESUMABLE_KINDS = new Set(['copy', 'move', 'delete', 'duplicate', 'restore', 'trash_empty']);

/** Throughput is averaged over this window so the number is steady enough to read. */
const RATE_WINDOW_MS = 5000;
const PERSIST_INTERVAL_MS = 500;

export class JobEngine extends EventEmitter {
  #jobsRepo;
  #auditRepo;
  #configStore;
  #operations;
  #concurrency;

  #jobs = new Map();
  #queue = [];
  #running = 0;
  #lastFinishedId = null;
  #idleWaiters = [];
  #closed = false;

  constructor({ jobsRepo, auditRepo, configStore, operations, concurrency = 2 }) {
    super();
    this.#jobsRepo = jobsRepo;
    this.#auditRepo = auditRepo;
    this.#configStore = configStore;
    this.#operations = operations;
    this.#concurrency = concurrency;
  }

  /* ---------------------------------------------------------------- *
   * Submitting and reading
   * ---------------------------------------------------------------- */

  submit({ kind, request, deviceId = null }) {
    if (!this.#operations[kind]) {
      throw new LandropError(ErrorCode.BAD_REQUEST, `unknown operation "${kind}"`);
    }
    const now = Date.now();
    const job = {
      id: randomUUID(),
      kind,
      state: JobState.QUEUED,
      deviceId,
      request,
      progress: emptyProgress(),
      errors: [],
      completed: [],
      result: null,
      undo: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      // runtime only, never persisted
      conflict: null,
      abort: new AbortController(),
      pauseGate: null,
      decisionResolve: null,
      policyOverride: null,
      samples: [],
      lastPersist: 0,
    };

    this.#jobs.set(job.id, job);
    this.#jobsRepo.insert(job);
    this.#queue.push(job.id);
    this.#pump();
    return this.toPublic(job);
  }

  /** @returns {import('@landrop/shared').Job} */
  get(id) {
    const live = this.#jobs.get(id);
    if (live) return this.toPublic(live);
    const stored = this.#jobsRepo.get(id);
    if (!stored) throw new LandropError(ErrorCode.JOB_NOT_FOUND, `no job "${id}"`);
    return this.toPublic(stored);
  }

  /** §4: active jobs plus the last 50 finished. */
  list() {
    const active = [...this.#jobs.values()]
      .filter((job) => !TERMINAL_JOB_STATES.includes(job.state))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((job) => this.toPublic(job));

    const finished = this.#jobsRepo
      .recentFinished(JOB_HISTORY_LIMIT)
      .map((job) => this.toPublic(job));

    return { active, finished };
  }

  toPublic(job) {
    const progress = { ...job.progress, ...this.#rate(job) };
    return {
      id: job.id,
      kind: job.kind,
      state: job.state,
      // The transfer bay prints "source -> destination" (§7), so the job has to
      // carry a compact description of its own operands. The full request is
      // deliberately not exposed: it can hold thousands of refs.
      summary: summarise(job),
      progress,
      errors: job.errors ?? [],
      conflict: job.conflict ?? null,
      result: job.result ?? null,
      undoable: this.isUndoable(job),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      finishedAt: job.finishedAt ?? null,
    };
  }

  #rate(job) {
    const samples = job.samples;
    if (!samples || samples.length < 2) {
      return { bytesPerSec: 0, etaSeconds: null };
    }
    const first = samples[0];
    const last = samples[samples.length - 1];
    const elapsed = last.t - first.t;
    if (elapsed <= 0) return { bytesPerSec: 0, etaSeconds: null };

    const bytesPerSec = Math.round(((last.bytes - first.bytes) * 1000) / elapsed);
    const remaining = job.progress.totalBytes - job.progress.movedBytes;
    const etaSeconds =
      bytesPerSec > 0 && remaining > 0 ? Math.round(remaining / bytesPerSec) : null;
    return { bytesPerSec, etaSeconds };
  }

  /* ---------------------------------------------------------------- *
   * Control
   * ---------------------------------------------------------------- */

  #live(id) {
    const job = this.#jobs.get(id);
    if (!job) {
      // Finished jobs leave memory only on restart, so this is a real 404.
      if (this.#jobsRepo.get(id)) {
        throw new LandropError(ErrorCode.JOB_STATE_INVALID, 'that job has already finished');
      }
      throw new LandropError(ErrorCode.JOB_NOT_FOUND, `no job "${id}"`);
    }
    return job;
  }

  cancel(id) {
    const job = this.#live(id);
    if (TERMINAL_JOB_STATES.includes(job.state)) {
      throw new LandropError(ErrorCode.JOB_STATE_INVALID, 'that job has already finished');
    }

    job.abort.abort();

    // A job that never started has no operation to unwind; finish it here.
    if (job.state === JobState.QUEUED) {
      this.#queue = this.#queue.filter((queued) => queued !== id);
      this.#finish(job, JobState.CANCELLED);
      return this.toPublic(job);
    }

    // Release anything the operation is blocked on so it can observe the abort.
    this.#openGate(job);
    if (job.decisionResolve) {
      const resolve = job.decisionResolve;
      job.decisionResolve = null;
      resolve('cancel');
    }
    return this.toPublic(job);
  }

  pause(id) {
    const job = this.#live(id);
    if (job.state !== JobState.RUNNING && job.state !== JobState.QUEUED) {
      throw new LandropError(
        ErrorCode.JOB_STATE_INVALID,
        `a ${job.state} job cannot be paused`,
      );
    }
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    job.pauseGate = { promise, resolve };
    this.#setState(job, JobState.PAUSED);
    return this.toPublic(job);
  }

  resume(id) {
    const job = this.#live(id);
    if (job.state !== JobState.PAUSED) {
      throw new LandropError(ErrorCode.JOB_STATE_INVALID, 'that job is not paused');
    }
    this.#setState(job, JobState.RUNNING);
    this.#openGate(job);
    return this.toPublic(job);
  }

  #openGate(job) {
    if (!job.pauseGate) return;
    const { resolve } = job.pauseGate;
    job.pauseGate = null;
    resolve();
  }

  /** §5: the client answers a conflict with { decision, applyToAll }. */
  decide(id, { decision, applyToAll = false }) {
    const job = this.#live(id);
    if (job.state !== JobState.AWAITING_DECISION || !job.decisionResolve) {
      throw new LandropError(ErrorCode.JOB_STATE_INVALID, 'that job is not waiting on a decision');
    }
    if (applyToAll && decision !== 'cancel') job.policyOverride = decision;

    this.#setState(job, JobState.RUNNING);
    const resolve = job.decisionResolve;
    job.decisionResolve = null;
    resolve(decision);
    return this.toPublic(job);
  }

  isUndoable(job) {
    if (!job?.undo) return false;
    if (job.state !== JobState.DONE && job.state !== JobState.PARTIAL) return false;
    if (!UNDOABLE_KINDS.includes(job.kind)) return false;
    // §5 says "the last completed job", singular.
    if (job.id !== this.#lastFinishedId) return false;
    return Date.now() - (job.finishedAt ?? 0) < UNDO_WINDOW_MS;
  }

  /**
   * Undo runs as a new job of the inverse kind, so it reports progress, can be
   * cancelled, and is audited exactly like the operation it reverses.
   */
  undo(id, { deviceId = null } = {}) {
    const job = this.#jobs.get(id) ?? this.#jobsRepo.get(id);
    if (!job) throw new LandropError(ErrorCode.JOB_NOT_FOUND, `no job "${id}"`);
    if (!this.isUndoable(job)) {
      throw new LandropError(
        ErrorCode.NOT_UNDOABLE,
        'that operation cannot be undone, or the 30-second window has closed',
      );
    }
    return this.submit({ kind: job.undo.kind, request: job.undo.request, deviceId });
  }

  /* ---------------------------------------------------------------- *
   * Running
   * ---------------------------------------------------------------- */

  #pump() {
    while (!this.#closed && this.#running < this.#concurrency && this.#queue.length > 0) {
      const id = this.#queue.shift();
      const job = this.#jobs.get(id);
      if (!job || TERMINAL_JOB_STATES.includes(job.state)) continue;
      this.#running += 1;
      void this.#run(job);
    }
    this.#checkIdle();
  }

  async #run(job) {
    this.#setState(job, JobState.RUNNING);
    const config = this.#configStore.current;

    try {
      await this.#operations[job.kind](this.#context(job, config));
      if (job.abort.signal.aborted) {
        this.#finish(job, JobState.CANCELLED);
      } else {
        this.#finish(job, job.errors.length > 0 ? JobState.PARTIAL : JobState.DONE);
      }
    } catch (err) {
      if (err instanceof JobCancelled || job.abort.signal.aborted) {
        this.#finish(job, JobState.CANCELLED);
      } else {
        job.errors.push({
          root: '',
          path: job.progress.currentPath ?? '',
          code: err?.code ?? ErrorCode.INTERNAL,
          message: err?.message ?? String(err),
        });
        this.#finish(job, JobState.FAILED);
      }
    } finally {
      this.#running -= 1;
      this.#pump();
    }
  }

  #context(job, config) {
    const engine = this;
    return {
      job,
      request: job.request,
      config,
      signal: job.abort.signal,

      /** Cancellation and pause are only observed here, between units of work. */
      async checkpoint() {
        if (job.abort.signal.aborted) throw new JobCancelled();
        while (job.state === JobState.PAUSED && job.pauseGate) {
          await job.pauseGate.promise;
          if (job.abort.signal.aborted) throw new JobCancelled();
        }
      },

      setTotals({ items = 0, bytes = 0 }) {
        job.progress.totalItems = items;
        job.progress.totalBytes = bytes;
        engine.#persist(job, true);
      },
      addTotals({ items = 0, bytes = 0 }) {
        job.progress.totalItems += items;
        job.progress.totalBytes += bytes;
        engine.#persist(job, true);
      },
      addBytes(count) {
        job.progress.movedBytes += count;
        engine.#sample(job);
        engine.#persist(job);
      },
      itemDone(count = 1) {
        job.progress.doneItems += count;
        engine.#persist(job);
      },
      setCurrent(displayPath) {
        job.progress.currentPath = displayPath;
        engine.#persist(job);
      },

      /**
       * §5: per-item failures never silently drop a file. They are collected,
       * the job completes as `partial`, and every one is listed.
       */
      addError({ root = '', path: relPath = '', code = ErrorCode.INTERNAL, message }) {
        job.errors.push({ root, path: relPath, code, message });
        engine.#persist(job, true);
      },

      isCompleted: (key) => job.completed.includes(key),
      markCompleted(key) {
        job.completed.push(key);
        engine.#persist(job);
      },

      /** The effective policy, honouring an earlier "apply to all". */
      policy: (requested) => job.policyOverride ?? requested,

      askConflict: (prompt) => engine.#askConflict(job, prompt),

      setResult(value) {
        job.result = value;
        engine.#persist(job, true);
      },
      setUndo(plan) {
        job.undo = plan;
        engine.#persist(job, true);
      },
    };
  }

  async #askConflict(job, prompt) {
    if (job.policyOverride) return job.policyOverride;
    if (job.abort.signal.aborted) throw new JobCancelled();

    job.conflict = prompt;
    this.#setState(job, JobState.AWAITING_DECISION);
    this.emit('conflict', this.toPublic(job));

    const decision = await new Promise((resolve) => {
      job.decisionResolve = resolve;
    });

    job.conflict = null;
    job.decisionResolve = null;
    if (job.state === JobState.AWAITING_DECISION) this.#setState(job, JobState.RUNNING);
    if (decision === 'cancel') throw new JobCancelled();
    return decision;
  }

  /* ---------------------------------------------------------------- *
   * State and persistence
   * ---------------------------------------------------------------- */

  #setState(job, state) {
    job.state = state;
    job.updatedAt = Date.now();
    this.#persist(job, true);
    this.emit('state', this.toPublic(job));
  }

  #finish(job, state) {
    job.state = state;
    job.finishedAt = Date.now();
    job.updatedAt = job.finishedAt;
    job.conflict = null;
    job.progress.currentPath = null;

    if (state === JobState.DONE || state === JobState.PARTIAL) {
      this.#lastFinishedId = job.id;
    }

    this.#persist(job, true);

    // Shutdown aborts running jobs, and their continuations still land here —
    // after index.js has closed the database. `#persist` already tolerates
    // that; this did not, and threw ERR_INVALID_STATE as an unhandled
    // rejection on the way out. A final audit line for a job that was killed
    // by the process exiting is worth nothing, so skip it and never let a
    // diagnostic write take the shutdown down with it.
    if (!this.#closed) {
      try {
        this.#auditRepo?.append({
          action: `ops.${job.kind}`,
          paths: describePaths(job.request),
          result: state,
          deviceId: job.deviceId,
          detail: job.errors.length ? { errors: job.errors.length } : null,
        });
      } catch {
        /* the log is a record of work, not part of it */
      }
    }
    this.emit('finished', this.toPublic(job));
    this.#checkIdle();
  }

  #sample(job) {
    const now = Date.now();
    job.samples.push({ t: now, bytes: job.progress.movedBytes });
    while (job.samples.length > 2 && now - job.samples[0].t > RATE_WINDOW_MS) {
      job.samples.shift();
    }
  }

  #persist(job, force = false) {
    const now = Date.now();
    if (!force && now - job.lastPersist < PERSIST_INTERVAL_MS) return;
    job.lastPersist = now;
    job.updatedAt = now;
    try {
      this.#jobsRepo.update(job);
    } catch {
      // A progress write failing must not kill a transfer in flight.
    }
    // Throttled by the same window, which is what the transfer bay wants: often
    // enough to look live, rarely enough not to flood a socket.
    this.emit('progress', this.toPublic(job));
  }

  /* ---------------------------------------------------------------- *
   * Restart recovery and shutdown
   * ---------------------------------------------------------------- */

  /**
   * §5: jobs resume across a restart where the operation allows it. Transfers
   * skip the items they already finished; the rest are reported as interrupted
   * rather than silently re-run, because re-running a rename or an extract on a
   * tree that has already half-changed is not the same operation twice.
   */
  recover() {
    const recovered = { requeued: 0, failed: 0 };
    for (const stored of this.#jobsRepo.unfinished()) {
      const job = {
        ...stored,
        conflict: null,
        abort: new AbortController(),
        pauseGate: null,
        decisionResolve: null,
        policyOverride: null,
        samples: [],
        lastPersist: 0,
      };

      if (RESUMABLE_KINDS.has(job.kind)) {
        job.state = JobState.QUEUED;
        this.#jobs.set(job.id, job);
        this.#queue.push(job.id);
        this.#jobsRepo.update(job);
        recovered.requeued += 1;
      } else {
        job.errors = [
          ...(job.errors ?? []),
          {
            root: '',
            path: '',
            code: ErrorCode.INTERNAL,
            message: 'interrupted by a server restart',
          },
        ];
        job.state = JobState.FAILED;
        job.finishedAt = Date.now();
        this.#jobsRepo.update(job);
        recovered.failed += 1;
      }
    }
    this.#pump();
    return recovered;
  }

  get idle() {
    return this.#running === 0 && this.#queue.length === 0;
  }

  /** Resolves once nothing is queued or running. Used by tests and shutdown. */
  whenIdle() {
    if (this.idle) return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  #checkIdle() {
    if (!this.idle) return;
    const waiters = this.#idleWaiters;
    this.#idleWaiters = [];
    for (const resolve of waiters) resolve();
    this.emit('idle');
  }

  close() {
    this.#closed = true;
    for (const job of this.#jobs.values()) {
      if (!TERMINAL_JOB_STATES.includes(job.state)) job.abort.abort();
      this.#openGate(job);
      if (job.decisionResolve) job.decisionResolve('cancel');
    }
    this.removeAllListeners();
  }
}

/**
 * One line describing what a job is acting on, for the transfer bay.
 * Multi-item operations collapse to a count rather than a wall of paths.
 */
function summarise(job) {
  const request = job.request ?? {};
  const src = request.src;

  let from = '';
  if (Array.isArray(src)) {
    from = src.length === 1 ? (src[0]?.path ?? '') : `${src.length} items`;
  } else if (src && typeof src === 'object') {
    from = src.path ?? '';
  } else if (Array.isArray(request.pairs)) {
    from =
      request.pairs.length === 1
        ? (request.pairs[0]?.from?.path ?? '')
        : `${request.pairs.length} items`;
  } else if (Array.isArray(request.ids)) {
    from = `${request.ids.length} item${request.ids.length === 1 ? '' : 's'}`;
  }

  let to = '';
  if (request.dest && typeof request.dest === 'object') to = request.dest.path || '/';
  else if (typeof request.newName === 'string') to = request.newName;
  else if (typeof request.name === 'string') to = request.name;

  return { from: from || '/', to };
}

/** Flatten whatever refs a request carries, for the audit log. */

