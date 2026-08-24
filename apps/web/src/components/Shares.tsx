/**
 * Public links (§4, §3.8).
 *
 * Two things in one file: the dialog that creates a link for the selected
 * entry, and the list of links that already exist. The token is the credential,
 * so the copy button is prominent and the expiry is stated in plain words
 * rather than an ISO timestamp.
 */

import { useEffect, useState } from 'react';
import type { Entry, ShareInfo } from '@landrop/shared';
import { formatWhen } from '@landrop/shared';
import { ApiError, api } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';

const EXPIRY_CHOICES: Array<[string, number | null]> = [
  ['1 hour', 1],
  ['24 hours', 24],
  ['7 days', 24 * 7],
  ['30 days', 24 * 30],
  ['Never', null],
];

function absoluteUrl(share: ShareInfo): string {
  return `${window.location.origin}${share.url}`;
}

export function ShareDialog({ entry, onClose }: { entry: Entry; onClose(): void }) {
  const location = useBrowse((state) => state.location);
  const toast = useUi((state) => state.toast);

  const [expiresInHours, setExpiresInHours] = useState<number | null>(24);
  const [password, setPassword] = useState('');
  const [allowDownload, setAllowDownload] = useState(true);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ShareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      setCreated(
        await api.createShare({
          root: location.root,
          path: entry.path,
          expiresInHours,
          ...(password.trim() ? { password: password.trim() } : {}),
          allowDownload,
        }),
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Could not create the link.');
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(share: ShareInfo) {
    try {
      await navigator.clipboard.writeText(absoluteUrl(share));
      toast('Link copied.');
    } catch {
      toast('Could not reach the system clipboard.', { tone: 'error' });
    }
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Share ${entry.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Share {entry.name}</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {created ? (
            <div style={{ display: 'grid', gap: 'var(--s3)' }}>
              <span className="eyebrow">Anyone with this link</span>
              <div className="share-url mono">{absoluteUrl(created)}</div>
              <div style={{ display: 'flex', gap: 'var(--s2)' }}>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void copyLink(created)}
                >
                  Copy link
                </button>
                <a className="btn" href={created.url} target="_blank" rel="noreferrer">
                  Open
                </a>
              </div>
              <p style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-sm)', margin: 0 }}>
                {created.expiresAt
                  ? `Expires ${formatWhen(created.expiresAt)}.`
                  : 'Does not expire.'}{' '}
                {created.hasPassword ? 'Password required.' : 'No password.'}{' '}
                {created.allowDownload ? '' : 'Downloading is off.'}
              </p>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 'var(--s3)' }}>
              <label style={{ display: 'grid', gap: 'var(--s1)' }}>
                <span className="eyebrow">Expires</span>
                <select
                  className="field"
                  value={String(expiresInHours)}
                  onChange={(event) =>
                    setExpiresInHours(
                      event.target.value === 'null' ? null : Number(event.target.value),
                    )
                  }
                >
                  {EXPIRY_CHOICES.map(([label, value]) => (
                    <option key={label} value={String(value)}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'grid', gap: 'var(--s1)' }}>
                <span className="eyebrow">Password (optional)</span>
                <input
                  className="field"
                  type="password"
                  value={password}
                  autoComplete="new-password"
                  placeholder="Leave empty for no password"
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>

              <label style={{ display: 'flex', gap: 'var(--s2)', alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={allowDownload}
                  onChange={(event) => setAllowDownload(event.target.checked)}
                />
                <span>Allow downloading</span>
              </label>

              {error && <p style={{ color: 'var(--signal)', margin: 0 }}>{error}</p>}
            </div>
          )}
        </div>

        {!created && (
          <div className="overlay-foot">
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void create()}
            >
              {busy ? 'Creating…' : 'Create link'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function SharesList({ onClose }: { onClose(): void }) {
  const [shares, setShares] = useState<ShareInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useUi((state) => state.toast);

  const load = () =>
    api
      .shares()
      .then(setShares)
      .catch((cause: Error) => setError(cause.message));

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Public links"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Public links</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!shares && !error && <p className="mono">Reading…</p>}
          {shares?.length === 0 && <p>No links yet.</p>}

          {shares?.map((share) => (
            <div key={share.token} className="device-row">
              <div style={{ minWidth: 0 }}>
                <div>{share.name}</div>
                <div className="mono device-meta">
                  {share.hits} hit{share.hits === 1 ? '' : 's'} ·{' '}
                  {share.expiresAt ? `expires ${formatWhen(share.expiresAt)}` : 'never expires'}
                  {share.hasPassword ? ' · password' : ''}
                  {share.allowDownload ? '' : ' · view only'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 'var(--s1)' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(absoluteUrl(share))
                      .then(() => toast('Link copied.'))
                      .catch(() => toast('Could not copy.', { tone: 'error' }));
                  }}
                >
                  Copy
                </button>
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => {
                    if (!window.confirm('Revoke this link? It stops working immediately.')) return;
                    void api
                      .revokeShare(share.token)
                      .then(() => {
                        toast('Link revoked.');
                        return load();
                      })
                      .catch((cause: Error) => toast(cause.message, { tone: 'error' }));
                  }}
                >
                  Revoke
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
