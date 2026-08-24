/**
 * §7 — the Transfer Bay. The one thing the app is remembered by.
 *
 * A persistent rail along the bottom. Every active operation is a *strip*,
 * modelled on an air-traffic-control paper flight strip: fixed height, the
 * operation glyph hard left, source -> destination in the mono face, the live
 * byte counter and rate right-aligned in tabular figures, and — the detail that
 * makes it — a hairline progress rule that fills along the strip's own bottom
 * border rather than sitting in a separate progress bar.
 *
 * Strips stack newest-on-top, at most four visible, with a `+n more` roll-up.
 * Motion budget: strip entry and exit only, 180ms. Nothing else moves.
 */

import { useState } from 'react';
import { isActive, useTransfers, type Strip } from '../store/transfers.ts';
import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';
import { formatBytes, formatDuration, formatRate, truncateMiddle } from '@landrop/shared';
import { IconChevron, IconClose, IconPause, IconPlay, StripGlyph } from '../lib/icons.tsx';

const MAX_VISIBLE = 4;

const KIND_LABEL: Record<string, string> = {
  copy: 'Copy',
  move: 'Move',
  move_pairs: 'Undo move',
  rename: 'Rename',
  mkdir: 'New folder',
  newfile: 'New file',
  delete: 'Delete',
  duplicate: 'Duplicate',
  compress: 'Compress',
  extract: 'Extract',
  checksum: 'Checksum',
  restore: 'Restore',
  trash_empty: 'Empty trash',
  upload: 'Upload',
};

export function TransferBay() {
  const strips = useTransfers((state) => state.strips);
  const collapsed = useTransfers((state) => state.collapsed);
  const setCollapsed = useTransfers((state) => state.setCollapsed);
  const summary = useTransfers((state) => state.summary)();

  if (strips.length === 0) return null;

  const visible = strips.slice(0, MAX_VISIBLE);
  const overflow = strips.length - visible.length;

  return (
    <section className="bay" aria-label="Transfers">
      <button
        type="button"
        className="bay-head"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        <span className="caret" aria-hidden="true">
          <IconChevron />
        </span>
        <span className="eyebrow">Transfer bay</span>
        {/* The collapsed one-line aggregate, per §7. */}
        <span className="bay-aggregate">
          {summary.count > 0
            ? `${summary.count} operation${summary.count === 1 ? '' : 's'} · ${formatBytes(
                summary.bytes,
              )} · ${formatDuration(summary.etaSeconds)} remaining`
            : 'idle'}
        </span>
      </button>

      {/* aria-live so progress is announced without stealing focus. */}
      <div
        className="bay-strips"
        aria-live="polite"
        aria-atomic="false"
        hidden={collapsed}
      >
        {visible.map((strip) => (
          <StripRow key={strip.id} strip={strip} />
        ))}
        {overflow > 0 && <div className="bay-more">+{overflow} more</div>}
      </div>
    </section>
  );
}

function StripRow({ strip }: { strip: Strip }) {
  const cancel = useTransfers((state) => state.cancel);
  const pause = useTransfers((state) => state.pause);
  const resume = useTransfers((state) => state.resume);
  const decide = useTransfers((state) => state.decide);
  const dismiss = useTransfers((state) => state.dismiss);
  const toast = useUi((state) => state.toast);
  const [showError, setShowError] = useState(false);

  const percent =
    strip.totalBytes > 0
      ? Math.min(100, (strip.movedBytes / strip.totalBytes) * 100)
      : strip.totalItems > 0
        ? Math.min(100, (strip.doneItems / strip.totalItems) * 100)
        : isActive(strip.state)
          ? 0
          : 100;

  const finished = !isActive(strip.state);
  const duration = strip.finishedAt ? (strip.finishedAt - strip.startedAt) / 1000 : 0;

  return (
    <div
      className="strip"
      data-state={strip.state}
      style={{ ['--progress' as string]: `${percent}%` }}
      role="group"
      aria-label={`${KIND_LABEL[strip.kind] ?? strip.kind} ${strip.from}`}
    >
      <span className="strip-glyph" aria-hidden="true">
        <StripGlyph kind={strip.kind} />
      </span>

      <span className="strip-paths">
        <span className="strip-kind">{KIND_LABEL[strip.kind] ?? strip.kind}</span>
        <span className="path" title={strip.from}>
          {truncateMiddle(strip.from, 40)}
        </span>
        {strip.to && (
          <>
            <span className="arrow" aria-hidden="true">
              →
            </span>
            <span className="path" title={strip.to}>
              {truncateMiddle(strip.to, 40)}
            </span>
          </>
        )}
      </span>

      <span className="strip-figures">
        {finished ? (
          <>
            {/* §7: a completed strip holds for four seconds showing its final
                duration and rate. */}
            <div>{strip.state === 'done' ? 'Done' : strip.state}</div>
            <div>
              {formatDuration(duration)} ·{' '}
              {duration > 0 ? formatRate(strip.movedBytes / duration) : '—'}
            </div>
          </>
        ) : (
          <>
            <div>
              {formatBytes(strip.movedBytes)} / {formatBytes(strip.totalBytes)}
            </div>
            <div>
              {formatRate(strip.bytesPerSec)} · {formatDuration(strip.etaSeconds)}
            </div>
          </>
        )}
      </span>

      <span className="strip-actions">
        {strip.state === 'awaiting_decision' && strip.conflict && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => void decide(strip.id, 'rename', false)}
              title={`Keep both as ${strip.conflict.renameTo}`}
            >
              Keep both
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void decide(strip.id, 'overwrite', false)}
            >
              Replace
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void decide(strip.id, 'skip', true)}
            >
              Skip all
            </button>
          </>
        )}

        {strip.state === 'running' && (
          <button
            type="button"
            className="btn btn--icon"
            onClick={() => void pause(strip.id)}
            aria-label="Pause"
            title="Pause"
          >
            <IconPause />
          </button>
        )}

        {strip.state === 'paused' && (
          <button
            type="button"
            className="btn btn--icon"
            onClick={() => void resume(strip.id)}
            aria-label="Resume"
            title="Resume"
          >
            <IconPlay />
          </button>
        )}

        {isActive(strip.state) && (
          <button
            type="button"
            className="btn btn--icon"
            onClick={() => void cancel(strip.id)}
            aria-label="Cancel"
            title="Cancel"
          >
            <IconClose />
          </button>
        )}

        {/* §7: failed strips expose Retry / Skip / Show error. */}
        {(strip.state === 'failed' || strip.state === 'partial') && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setShowError((current) => !current)}
            >
              Show error
            </button>
            <button type="button" className="btn" onClick={() => dismiss(strip.id)}>
              Skip
            </button>
          </>
        )}

        {strip.undoable && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              void actions.undo(strip.id);
              toast('Undoing…');
            }}
          >
            Undo
          </button>
        )}
      </span>

      {showError && strip.errors.length > 0 && (
        <div className="strip-error" style={{ gridColumn: '1 / -1' }}>
          {strip.errors.slice(0, 3).map((error, index) => (
            <div key={index}>
              {error.path}: {error.message}
            </div>
          ))}
          {strip.errors.length > 3 && <div>+{strip.errors.length - 3} more</div>}
        </div>
      )}
    </div>
  );
}
