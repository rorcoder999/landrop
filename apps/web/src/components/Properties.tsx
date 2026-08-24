import { useEffect, useState } from 'react';
import type { StatResult } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { formatBytes, formatFullWhen } from '@landrop/shared';

/**
 * §12 keeps sha256 out of `stat` unless it is asked for, so the panel opens
 * immediately and the checksum is a deliberate second request.
 */
export function Properties() {
  const entry = useUi((state) => state.propertiesFor);
  const setProperties = useUi((state) => state.setProperties);
  const location = useBrowse((state) => state.location);

  const [stat, setStat] = useState<StatResult | null>(null);
  const [hashing, setHashing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStat(null);
    setError(null);
    if (!entry || !location) return;
    let cancelled = false;
    void api
      .stat(location.root, entry.path)
      .then((result) => !cancelled && setStat(result))
      .catch((cause: Error) => !cancelled && setError(cause.message));
    return () => {
      cancelled = true;
    };
  }, [entry, location]);

  if (!entry || !location) return null;

  const rows: Array<[string, string]> = stat
    ? [
        ['Name', stat.name],
        ['Path', `${location.root}:/${stat.path}`],
        ['Kind', stat.isDir ? 'Folder' : (stat.mime ?? 'unknown')],
        ['Size', stat.isDir ? '—' : `${formatBytes(stat.size)} (${stat.size} bytes)`],
        ...(stat.childCount !== undefined
          ? ([['Items', String(stat.childCount)]] as Array<[string, string]>)
          : []),
        ['Modified', formatFullWhen(stat.mtime)],
        ['Created', formatFullWhen(stat.birthtime)],
        ['Permissions', stat.mode.toString(8).padStart(4, '0')],
        ...(stat.isSymlink
          ? ([['Link target', stat.linkTarget ?? 'unresolved']] as Array<[string, string]>)
          : []),
        ...(stat.sha256 ? ([['sha256', stat.sha256]] as Array<[string, string]>) : []),
      ]
    : [];

  return (
    <div className="overlay" onMouseDown={() => setProperties(null)}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Properties of ${entry.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>{entry.name}</h2>
          <button type="button" className="btn" onClick={() => setProperties(null)}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!stat && !error && <p className="mono">Reading…</p>}
          <dl style={{ margin: 0 }}>
            {rows.map(([label, value]) => (
              <div key={label} className="prop-row">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="overlay-foot">
          <button
            type="button"
            className="btn"
            disabled={!stat || stat.isDir || hashing || Boolean(stat?.sha256)}
            title={stat?.isDir ? 'Folders have no checksum.' : undefined}
            onClick={() => {
              setHashing(true);
              void api
                .stat(location.root, entry.path, true)
                .then(setStat)
                .catch((cause: Error) => setError(cause.message))
                .finally(() => setHashing(false));
            }}
          >
            {hashing ? 'Hashing…' : 'Compute sha256'}
          </button>
        </div>
      </div>
    </div>
  );
}
