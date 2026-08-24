/**
 * Trash (§4, §5).
 *
 * Deletes go here by default, and restore is exact because the server keeps the
 * original path in a sidecar row — so every entry names where it will go back
 * to rather than making the user remember.
 *
 * Emptying is the one irreversible thing in this panel. §5 wants a typed
 * confirmation past ten items or a gigabyte; below that a plain confirm is
 * enough friction and more would just be theatre.
 */

import { useCallback, useEffect, useState } from 'react';
import type { TrashItem } from '@landrop/shared';
import { formatBytes, formatWhen } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';

/** §5's thresholds for demanding the word rather than a click. */
const TYPED_CONFIRM_ITEMS = 10;
const TYPED_CONFIRM_BYTES = 1024 ** 3;

export function Trash({ onClose }: { onClose(): void }) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toast = useUi((state) => state.toast);

  const load = useCallback(
    () =>
      api
        .trash()
        .then((next) => {
          setItems(next);
          // Anything that left the trash meanwhile cannot stay selected.
          const alive = new Set(next.map((item) => item.id));
          setSelected((current) => new Set([...current].filter((id) => alive.has(id))));
          setError(null);
        })
        .catch((cause: Error) => setError(cause.message)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const totalBytes = (items ?? []).reduce((sum, item) => sum + item.size, 0);
  const chosen = (items ?? []).filter((item) => selected.has(item.id));

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function restore() {
    if (chosen.length === 0) return;
    setBusy(true);
    await actions.restoreFromTrash(chosen.map((item) => item.id));
    setBusy(false);
    await load();
  }

  async function empty() {
    if (!items || items.length === 0) return;

    const heavy = items.length > TYPED_CONFIRM_ITEMS || totalBytes > TYPED_CONFIRM_BYTES;
    if (heavy) {
      const typed = window.prompt(
        `Deleting ${items.length} items (${formatBytes(totalBytes)}) permanently. ` +
          'This cannot be undone.\n\nType DELETE to confirm.',
        '',
      );
      if (typed !== 'DELETE') {
        toast('Nothing was deleted.');
        return;
      }
    } else if (!window.confirm(`Delete ${items.length} item(s) permanently? This cannot be undone.`)) {
      return;
    }

    setBusy(true);
    await actions.emptyTrash();
    setBusy(false);
    await load();
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Trash"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Trash</h2>
          {items && items.length > 0 && (
            <span className="mono" style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-xs)' }}>
              {items.length} item{items.length === 1 ? '' : 's'} · {formatBytes(totalBytes)}
            </span>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!items && !error && <p className="mono">Reading…</p>}
          {items?.length === 0 && <p>Trash is empty.</p>}

          {items?.map((item) => (
            <label key={item.id} className="device-row trash-row" data-selected={selected.has(item.id)}>
              <input
                type="checkbox"
                checked={selected.has(item.id)}
                aria-label={`Select ${item.name}`}
                onChange={() => toggle(item.id)}
              />
              <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                <div className="trash-name">{item.name}</div>
                <div className="mono device-meta">
                  {item.root}:/{item.originalPath} · {item.isDir ? 'folder' : formatBytes(item.size)}{' '}
                  · deleted {formatWhen(item.deletedAt)}
                </div>
              </div>
            </label>
          ))}
        </div>

        <div className="overlay-foot">
          <button
            type="button"
            className="btn btn--danger"
            disabled={busy || !items || items.length === 0}
            onClick={() => void empty()}
          >
            Empty trash
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || chosen.length === 0}
            onClick={() => void restore()}
            title={chosen.length === 0 ? 'Select something to restore' : undefined}
          >
            {chosen.length > 1 ? `Restore ${chosen.length}` : 'Restore'}
          </button>
        </div>
      </div>
    </div>
  );
}
