/**
 * Renaming many files at once.
 *
 * The dialog is mostly a preview, and that is the point: the rule is applied to
 * every selected name and shown before anything runs, with collisions marked.
 * §5's conflict rules do not help here — a rename that lands on a name another
 * rename is about to vacate is not a conflict the server can see, so it has to
 * be refused up front. `lib/rename.ts` does that and is tested.
 *
 * Renames run one at a time rather than in parallel: they are separate jobs on
 * the same directory, and ordering matters when names are being shuffled.
 */

import { useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { emptyRule, planRename, type RenameRule } from '../lib/rename.ts';

export function BatchRename({ onClose }: { onClose(): void }) {
  const listing = useBrowse((state) => state.listing);
  const location = useBrowse((state) => state.location);
  const refresh = useBrowse((state) => state.refresh);
  const selectedEntries = useBrowse((state) => state.selectedEntries);
  const toast = useUi((state) => state.toast);

  const [rule, setRule] = useState<RenameRule>(emptyRule);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);

  // Frozen at open: the listing refreshes as renames land, and a preview that
  // rewrote itself mid-run would be unreadable.
  const [entries] = useState(() => selectedEntries());
  const existing = useMemo(
    () => (listing?.entries ?? []).map((entry) => entry.name),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const plan = useMemo(() => planRename(entries, rule, existing), [entries, rule, existing]);
  const set = (over: Partial<RenameRule>) => setRule((current) => ({ ...current, ...over }));

  const runnable = plan.changed > 0 && plan.problems === 0;

  async function apply() {
    if (!location || !runnable) return;
    setBusy(true);
    setDone(0);

    let failed = 0;
    for (const row of plan.rows) {
      if (!row.changed || row.problem) continue;
      try {
        await api.rename({ src: { root: location.root, path: row.path }, newName: row.to });
        setDone((count) => count + 1);
      } catch {
        failed += 1;
      }
    }

    await refresh();
    setBusy(false);
    onClose();
    toast(
      failed === 0
        ? `Renamed ${plan.changed} item${plan.changed === 1 ? '' : 's'}.`
        : `Renamed ${plan.changed - failed}, ${failed} failed.`,
      failed === 0 ? {} : { tone: 'error' },
    );
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog rename-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Rename many at once"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Rename {entries.length} items</h2>
          <span className="mono" style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-xs)' }}>
            {plan.problems > 0
              ? `${plan.problems} to fix`
              : `${plan.changed} will change`}
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="rename-rule">
          <label>
            <span className="eyebrow">Find</span>
            <input
              className="field"
              autoFocus
              value={rule.find}
              placeholder="text in the name"
              onChange={(event) => set({ find: event.target.value })}
            />
          </label>
          <label>
            <span className="eyebrow">Replace with</span>
            <input
              className="field"
              value={rule.replace}
              onChange={(event) => set({ replace: event.target.value })}
            />
          </label>
          <label>
            <span className="eyebrow">Prefix</span>
            <input
              className="field"
              value={rule.prefix}
              onChange={(event) => set({ prefix: event.target.value })}
            />
          </label>
          <label>
            <span className="eyebrow">Suffix</span>
            <input
              className="field"
              value={rule.suffix}
              onChange={(event) => set({ suffix: event.target.value })}
            />
          </label>

          <label className="rename-check">
            <input
              type="checkbox"
              checked={rule.numbering}
              onChange={(event) => set({ numbering: event.target.checked })}
            />
            <span>Number them</span>
          </label>
          <label>
            <span className="eyebrow">From</span>
            <input
              className="field"
              type="number"
              min={0}
              value={rule.numberFrom}
              disabled={!rule.numbering}
              onChange={(event) => set({ numberFrom: Number(event.target.value) })}
            />
          </label>
          <label>
            <span className="eyebrow">Digits</span>
            <input
              className="field"
              type="number"
              min={1}
              max={6}
              value={rule.numberPad}
              disabled={!rule.numbering}
              onChange={(event) => set({ numberPad: Number(event.target.value) })}
            />
          </label>
          <label className="rename-check">
            <input
              type="checkbox"
              checked={rule.lowercaseExtension}
              onChange={(event) => set({ lowercaseExtension: event.target.checked })}
            />
            <span>Lower-case the extension</span>
          </label>
        </div>

        <div className="overlay-body rename-preview">
          {plan.rows.map((row) => (
            <div
              key={row.path}
              className="rename-row"
              data-changed={row.changed}
              data-problem={Boolean(row.problem)}
            >
              <span className="rename-from mono">{row.from}</span>
              <span className="rename-arrow" aria-hidden="true">→</span>
              <span className="rename-to mono">{row.to}</span>
              {row.problem && <span className="rename-problem">{row.problem}</span>}
            </div>
          ))}
        </div>

        <div className="overlay-foot">
          <span className="mono device-meta">
            {plan.problems > 0
              ? 'Fix the marked rows before anything runs.'
              : plan.changed === 0
                ? 'Nothing would change yet.'
                : `${plan.changed} of ${entries.length} will be renamed.`}
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={!runnable || busy}
            onClick={() => void apply()}
          >
            {busy ? `Renaming ${done}/${plan.changed}…` : 'Rename'}
          </button>
        </div>
      </div>
    </div>
  );
}
