/**
 * Sync pairs (§10).
 *
 * The engine, the delta pass and the job have been on the server since Phase 9
 * with no way to reach them. This is that way.
 *
 * The shape of this panel is dictated by one line of §10: *always offer a
 * dry-run and show the full plan before executing.* So **Run** is never the
 * first thing you can press. You preview, you read what will happen in plain
 * words, and only then does a Run button exist — and it is bound to the plan
 * you just read, not to whatever the disk looks like by then.
 *
 * The second rule §10 sets is that deletions never propagate unless a pair
 * opts in. That is a per-pair switch here, worded as what it does rather than
 * what it is called.
 */

import { useCallback, useEffect, useState } from 'react';
import type { RootInfo, SyncPair, SyncPlanEntry, SyncPlanResult } from '@landrop/shared';
import { formatBytes, formatWhen } from '@landrop/shared';
import { ApiError, api } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';

const MODE_LABELS: Record<SyncPair['mode'], string> = {
  push: 'Push — first side wins, second follows',
  pull: 'Pull — second side wins, first follows',
  'two-way': 'Two-way — newest wins, conflicts kept',
};

/** Only the entries that do something. §10 shows no-ops too, behind a toggle. */
const isActionable = (entry: SyncPlanEntry) =>
  entry.action === 'copy' || entry.action === 'delete' || entry.action === 'conflict';

/** A job that has stopped moving, whichever way it stopped. */
const SETTLED = new Set(['done', 'partial', 'failed', 'cancelled']);

export function Sync({ onClose }: { onClose(): void }) {
  const roots = useBrowse((state) => state.roots);
  const toast = useUi((state) => state.toast);

  const [pairs, setPairs] = useState<SyncPair[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [plan, setPlan] = useState<{ pair: SyncPair; result: SyncPlanResult } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The pair whose job is in flight, so its row can say so. */
  const [running, setRunning] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .syncPairs()
        .then((next) => {
          setPairs(next);
          setError(null);
        })
        .catch((cause: Error) => setError(cause.message)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  async function preview(pair: SyncPair) {
    setBusy(pair.id);
    try {
      setPlan({ pair, result: await api.planSync(pair.id) });
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : 'Could not read that pair.', {
        tone: 'error',
      });
    } finally {
      setBusy(null);
    }
  }

  async function run(pair: SyncPair) {
    setBusy(pair.id);
    try {
      const job = await api.runSync(pair.id);
      toast(`Syncing ${pair.name}. Watch the transfer bay.`);
      setPlan(null);
      setRunning(pair.id);
      await load();

      // A run is a job, and `lastRunAt` is only written when it finishes — so
      // wait for that rather than leaving the row insisting it has never run.
      // The transfer bay is showing real progress the whole time.
      const deadline = Date.now() + 10 * 60 * 1000;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const current = await api.job(job.id).catch(() => null);
        if (!current || SETTLED.has(current.state) || Date.now() > deadline) break;
      }
      await load();
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : 'Could not start that sync.', {
        tone: 'error',
      });
    } finally {
      setRunning(null);
      setBusy(null);
    }
  }

  async function patch(pair: SyncPair, body: Parameters<typeof api.updateSyncPair>[1]) {
    try {
      await api.updateSyncPair(pair.id, body);
      await load();
    } catch (cause) {
      toast((cause as Error).message, { tone: 'error' });
    }
  }

  async function remove(pair: SyncPair) {
    // Removing a pair forgets the last-pass snapshot, which is what lets the
    // engine tell a deletion from a file that was never there. Say so.
    if (
      !window.confirm(
        `Remove "${pair.name}"? No files are touched, but the record of the last pass ` +
          'is forgotten, so the next sync of these folders starts from scratch.',
      )
    ) {
      return;
    }
    try {
      await api.removeSyncPair(pair.id);
      toast('Pair removed.');
      await load();
    } catch (cause) {
      toast((cause as Error).message, { tone: 'error' });
    }
  }

  if (plan) {
    return (
      <PlanReview
        pair={plan.pair}
        result={plan.result}
        busy={busy === plan.pair.id}
        onBack={() => setPlan(null)}
        onRun={() => void run(plan.pair)}
      />
    );
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Sync"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Sync</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!pairs && !error && <p className="mono">Reading…</p>}

          {pairs?.length === 0 && !creating && (
            <p>
              No pairs yet. A pair keeps two folders on this server in step — Documents and an
              external drive, say.
            </p>
          )}

          {pairs?.map((pair) => (
            <div key={pair.id} className="sync-row" data-paused={!pair.enabled}>
              <div style={{ minWidth: 0 }}>
                <div>
                  {pair.name}
                  {!pair.enabled && <span className="flag mono">paused</span>}
                </div>
                <div className="mono device-meta">
                  {pair.localRoot}:/{pair.localPath || ''} ↔ {pair.remoteRoot}:/
                  {pair.remotePath || ''}
                </div>
                <div className="mono device-meta">
                  {MODE_LABELS[pair.mode]}
                  {pair.propagateDeletes ? ' · deletions propagate' : ' · deletions stay put'}
                  {running === pair.id
                    ? ' · syncing now'
                    : pair.lastRunAt
                      ? ` · last run ${formatWhen(pair.lastRunAt)}`
                      : ' · never run'}
                </div>
              </div>

              <div className="sync-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy === pair.id}
                  onClick={() => void preview(pair)}
                >
                  {busy === pair.id ? 'Reading…' : 'Preview'}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void patch(pair, { enabled: !pair.enabled })}
                >
                  {pair.enabled ? 'Pause' : 'Resume'}
                </button>
                <button type="button" className="btn btn--danger" onClick={() => void remove(pair)}>
                  Remove
                </button>
              </div>
            </div>
          ))}

          {creating && (
            <NewPair
              roots={roots}
              onCancel={() => setCreating(false)}
              onCreated={() => {
                setCreating(false);
                void load();
              }}
            />
          )}
        </div>

        {!creating && (
          <div className="overlay-foot">
            <button
              type="button"
              className="btn btn--primary"
              disabled={roots.length === 0}
              onClick={() => setCreating(true)}
            >
              New pair
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The dry-run
 * ------------------------------------------------------------------ */

function PlanReview({
  pair,
  result,
  busy,
  onBack,
  onRun,
}: {
  pair: SyncPair;
  result: SyncPlanResult;
  busy: boolean;
  onBack(): void;
  onRun(): void;
}) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const { summary, entries } = result;
  const shown = showUnchanged ? entries : entries.filter(isActionable);
  const nothingToDo = summary.copy + summary.delete + summary.conflict === 0;

  return (
    <div className="overlay" onMouseDown={onBack}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Sync plan for ${pair.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>{pair.name}</h2>
          <span className="mono" style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-xs)' }}>
            dry run · nothing has been touched
          </span>
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
        </div>

        <div className="overlay-body">
          <div className="sync-summary">
            <Tally label="Copy" value={summary.copy} />
            <Tally label="Delete" value={summary.delete} tone={summary.delete > 0 ? 'warn' : undefined} />
            <Tally label="Conflict" value={summary.conflict} tone={summary.conflict > 0 ? 'warn' : undefined} />
            <Tally label="Unchanged" value={summary.unchanged} />
            <Tally label="Bytes" value={formatBytes(summary.bytes)} />
          </div>

          {nothingToDo ? (
            <p>Both sides already match. Running this would do nothing.</p>
          ) : (
            <>
              <label className="sync-toggle">
                <input
                  type="checkbox"
                  checked={showUnchanged}
                  onChange={(event) => setShowUnchanged(event.target.checked)}
                />
                <span>Show files that will not change ({summary.unchanged})</span>
              </label>

              <div className="plan-list">
                {shown.map((entry) => (
                  <div key={`${entry.action}:${entry.path}`} className="plan-row" data-action={entry.action}>
                    <span className="plan-action mono">{entry.action}</span>
                    <span className="plan-path">{entry.path}</span>
                    <span className="mono plan-reason">{entry.reason}</span>
                    {entry.bytes > 0 && <span className="mono plan-bytes">{formatBytes(entry.bytes)}</span>}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="overlay-foot">
          {summary.delete > 0 && (
            <span className="mono" style={{ color: 'var(--signal)', fontSize: 'var(--text-xs)' }}>
              {summary.delete} file{summary.delete === 1 ? '' : 's'} will be deleted
            </span>
          )}
          <button type="button" className="btn" onClick={onBack}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || nothingToDo}
            onClick={onRun}
          >
            {busy ? 'Starting…' : 'Run this plan'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Tally({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | string;
  tone?: 'warn';
}) {
  return (
    <div className="tally" data-tone={tone}>
      <span className="eyebrow">{label}</span>
      <span className="num">{value}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Creating a pair
 * ------------------------------------------------------------------ */

function NewPair({
  roots,
  onCancel,
  onCreated,
}: {
  roots: RootInfo[];
  onCancel(): void;
  onCreated(): void;
}) {
  const [name, setName] = useState('');
  const [localRoot, setLocalRoot] = useState(roots[0]?.id ?? '');
  const [localPath, setLocalPath] = useState('');
  const [remoteRoot, setRemoteRoot] = useState(roots[1]?.id ?? roots[0]?.id ?? '');
  const [remotePath, setRemotePath] = useState('');
  const [mode, setMode] = useState<SyncPair['mode']>('two-way');
  const [propagateDeletes, setPropagateDeletes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await api.createSyncPair({
        name: name.trim(),
        localRoot,
        localPath: localPath.replace(/^\/+|\/+$/g, ''),
        remoteRoot,
        remotePath: remotePath.replace(/^\/+|\/+$/g, ''),
        mode,
        propagateDeletes,
      });
      onCreated();
    } catch (cause) {
      // The server refuses overlapping or unwritable sides before a pair
      // exists at all, so its message is the useful one.
      setError(cause instanceof ApiError ? cause.message : 'Could not create that pair.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sync-form">
      <span className="eyebrow">New pair</span>

      <label>
        <span className="eyebrow">Name</span>
        <input
          className="field"
          value={name}
          placeholder="Documents to the external drive"
          onChange={(event) => setName(event.target.value)}
        />
      </label>

      <div className="sync-sides">
        <Side
          title="First side"
          roots={roots}
          root={localRoot}
          path={localPath}
          onRoot={setLocalRoot}
          onPath={setLocalPath}
        />
        <Side
          title="Second side"
          roots={roots}
          root={remoteRoot}
          path={remotePath}
          onRoot={setRemoteRoot}
          onPath={setRemotePath}
        />
      </div>

      <label>
        <span className="eyebrow">Direction</span>
        <select
          className="field"
          value={mode}
          onChange={(event) => setMode(event.target.value as SyncPair['mode'])}
        >
          {(Object.keys(MODE_LABELS) as Array<SyncPair['mode']>).map((key) => (
            <option key={key} value={key}>
              {MODE_LABELS[key]}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: 'flex', gap: 'var(--s2)', alignItems: 'flex-start' }}>
        <input
          type="checkbox"
          checked={propagateDeletes}
          onChange={(event) => setPropagateDeletes(event.target.checked)}
        />
        <span>
          Delete on one side when it is deleted on the other.
          <br />
          <span className="mono device-meta">
            Off by default. With this off, a removed file simply comes back on the next pass.
          </span>
        </span>
      </label>

      {error && <p style={{ color: 'var(--signal)', margin: 0 }}>{error}</p>}

      <div style={{ display: 'flex', gap: 'var(--s2)', justifyContent: 'flex-end' }}>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy || name.trim() === '' || !localRoot || !remoteRoot}
          onClick={() => void create()}
        >
          {busy ? 'Creating…' : 'Create pair'}
        </button>
      </div>
    </div>
  );
}

function Side({
  title,
  roots,
  root,
  path,
  onRoot,
  onPath,
}: {
  title: string;
  roots: RootInfo[];
  root: string;
  path: string;
  onRoot(value: string): void;
  onPath(value: string): void;
}) {
  return (
    <div className="sync-side">
      <span className="eyebrow">{title}</span>
      <select className="field" value={root} onChange={(event) => onRoot(event.target.value)}>
        {roots.map((candidate) => (
          <option key={candidate.id} value={candidate.id} disabled={!candidate.writable}>
            {candidate.label}
            {candidate.writable ? '' : ' (read-only)'}
          </option>
        ))}
      </select>
      <input
        className="field"
        value={path}
        placeholder="folder/inside/the/root"
        aria-label={`${title} path`}
        onChange={(event) => onPath(event.target.value)}
      />
    </div>
  );
}
