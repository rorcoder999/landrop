/**
 * Activity — the §3.7 audit trail, made readable.
 *
 * The log has always been written and never shown. That is fine while a root
 * is one folder; it stops being fine when a root is a whole drive, because
 * then "what has this thing actually touched" is a question with real weight.
 *
 * Two decisions worth stating:
 *
 *  - **Failures and denials are filterable, and coloured.** A refused path
 *    escape or a denied write is the interesting line in a log of a thousand
 *    reads, so it has to be findable without scrolling.
 *  - **Nothing here can edit the log.** There is no delete, no clear, no
 *    endpoint for either. A log that its own clients can rewrite is not one.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ActivityEntry, ActivityResult } from '@landrop/shared';
import { formatWhen } from '@landrop/shared';
import { api } from '../api/client.ts';

/** Results that mean something went wrong, as opposed to something happened. */
const BAD = new Set(['failed', 'denied', 'partial']);

type Filter = 'all' | 'changes' | 'problems';

/** Actions that changed something on disk, as opposed to merely reading it. */
const isChange = (entry: ActivityEntry) =>
  /^(ops|trash|upload|sync|share)\./.test(entry.action) && entry.action !== 'ops.checksum';

export function Activity({ onClose }: { onClose(): void }) {
  const [data, setData] = useState<ActivityResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(
    () =>
      api
        .activity(300)
        .then((next) => {
          setData(next);
          setError(null);
        })
        .catch((cause: Error) => setError(cause.message)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const entries = data?.entries ?? [];
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === 'problems' && !BAD.has(entry.result)) return false;
      if (filter === 'changes' && !isChange(entry)) return false;
      if (!needle) return true;
      const haystack = `${entry.action} ${entry.paths
        .map((ref) => `${ref.root}/${ref.path}`)
        .join(' ')}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [data, filter, query]);

  const problems = (data?.entries ?? []).filter((entry) => BAD.has(entry.result)).length;

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Activity"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Activity</h2>
          <span className="mono" style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-xs)' }}>
            last {data?.entries.length ?? 0}
            {problems > 0 ? ` · ${problems} needing a look` : ''}
          </span>
          <button type="button" className="btn" onClick={() => void load()}>
            Refresh
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="activity-controls">
          <div className="toolbar-group segmented" role="group" aria-label="Filter activity">
            {(
              [
                ['all', 'Everything'],
                ['changes', 'Changes'],
                ['problems', 'Problems'],
              ] as Array<[Filter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="btn"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            className="field"
            value={query}
            placeholder="Filter by action or path"
            aria-label="Filter activity by action or path"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!data && !error && <p className="mono">Reading…</p>}
          {data && shown.length === 0 && <p>Nothing matches.</p>}

          {shown.map((entry) => (
            <div key={entry.id} className="activity-row" data-bad={BAD.has(entry.result)}>
              <span className="mono activity-when">{formatWhen(entry.ts)}</span>
              <span className="mono activity-action">{entry.action}</span>
              <span className="activity-paths" title={entry.paths.map((r) => `${r.root}:/${r.path}`).join('\n')}>
                {entry.paths.length === 0
                  ? '—'
                  : entry.paths
                      .slice(0, 2)
                      .map((ref) => `${ref.root}:/${ref.path}`)
                      .join(', ')}
                {entry.paths.length > 2 && ` +${entry.paths.length - 2}`}
              </span>
              <span className="mono activity-who">
                {entry.deviceId ? (data?.devices[entry.deviceId] ?? 'a removed device') : 'server'}
              </span>
              <span className="mono activity-result">{entry.result}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
