/**
 * Quick-look (§6).
 *
 * Images pan, zoom and rotate. Video and audio use the native player, which
 * seeks over HTTP Range — the reason /api/file supports 206. Text and code open
 * in CodeMirror, editable and saveable. Markdown opens rendered, with a toggle
 * back to the editable source. PDFs render with pdf.js. Everything else gets a
 * card naming its size and type with a download.
 *
 * Left and Right step through siblings without closing.
 */

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { Entry } from '@landrop/shared';
import { fileUrl } from '../api/client.ts';
import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';
import { formatBytes, formatWhen } from '@landrop/shared';
import { IconChevron, IconClose, IconDownload } from '../lib/icons.tsx';
import { TextEditor } from './preview/TextEditor.tsx';
import { MarkdownView } from './preview/MarkdownView.tsx';

const PdfView = lazy(() =>
  import('./preview/PdfView.tsx').then((module) => ({ default: module.PdfView })),
);

const TEXTUAL = new Set(['text', 'code']);

/** Which half of the markdown toggle was last used, remembered for the session. */
type MarkdownMode = 'rendered' | 'source';

export function Preview() {
  const preview = useUi((state) => state.preview);
  const close = useUi((state) => state.closePreview);
  const step = useUi((state) => state.stepPreview);

  const [dirty, setDirty] = useState(false);
  // §6 says markdown gets a rendered/source toggle. Rendered is the opening
  // state — a README is far more often read than edited.
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>('rendered');
  const saveRef = useRef<(() => void) | null>(null);
  const registerSave = useCallback((save: (() => void) | null) => {
    saveRef.current = save;
  }, []);

  // Image transform state, reset whenever the entry changes.
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const entry: Entry | undefined = preview?.entries[preview.index];

  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setDirty(false);
  }, [entry?.path]);

  if (!preview || !entry) return null;
  const { root } = preview.location;

  const guardedClose = () => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return;
    close();
  };

  const guardedStep = (delta: number) => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return;
    step(delta);
  };

  const isMarkdown = entry.ext === 'md' || entry.ext === 'markdown';
  const editing = !isMarkdown || markdownMode === 'source';

  const setMode = (mode: MarkdownMode) => {
    if (mode === markdownMode) return;
    // Leaving the editor throws away the buffer, so it asks first — the same
    // guard the close and step buttons use.
    if (mode === 'rendered' && dirty && !window.confirm('Discard unsaved changes?')) return;
    setDirty(false);
    setMarkdownMode(mode);
  };

  return (
    <div className="overlay" onMouseDown={guardedClose}>
      <div
        className="overlay-panel preview-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`Preview of ${entry.name}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          {dirty && <span className="dirty-dot" title="Unsaved changes" />}
          <h2>{entry.name}</h2>
          <span className="mono" style={{ color: 'var(--ink-muted)', fontSize: 'var(--text-xs)' }}>
            {formatBytes(entry.size)} · {formatWhen(entry.mtime)} · {preview.index + 1} of{' '}
            {preview.entries.length}
          </span>

          {entry.kind === 'image' && (
            <div className="toolbar-group">
              <button
                type="button"
                className="btn"
                onClick={() => setZoom((z) => Math.max(0.1, z - 0.25))}
              >
                −
              </button>
              <button type="button" className="btn" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setZoom((z) => Math.min(8, z + 0.25))}
              >
                +
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                aria-label="Rotate"
              >
                ⟳
              </button>
            </div>
          )}

          {isMarkdown && (
            <div className="toolbar-group segmented" role="group" aria-label="Markdown view">
              <button
                type="button"
                className="btn"
                aria-pressed={markdownMode === 'rendered'}
                onClick={() => setMode('rendered')}
              >
                Rendered
              </button>
              <button
                type="button"
                className="btn"
                aria-pressed={markdownMode === 'source'}
                onClick={() => setMode('source')}
              >
                Source
              </button>
            </div>
          )}

          {TEXTUAL.has(entry.kind) && editing && (
            <button
              type="button"
              className="btn btn--primary"
              disabled={!dirty}
              onClick={() => saveRef.current?.()}
              title="Save (Ctrl+S)"
            >
              Save
            </button>
          )}

          <a
            className="btn"
            href={fileUrl(root, entry.path, true)}
            download={entry.name}
            aria-label={`Download ${entry.name}`}
          >
            <IconDownload />
          </a>
          <button type="button" className="btn btn--icon" onClick={guardedClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        <div className="preview-stage">
          {preview.index > 0 && (
            <button
              type="button"
              className="preview-nav"
              data-side="left"
              onClick={() => guardedStep(-1)}
              aria-label="Previous file"
            >
              <span style={{ transform: 'rotate(180deg)', display: 'grid' }}>
                <IconChevron />
              </span>
            </button>
          )}

          {entry.kind === 'image' && (
            <img
              src={fileUrl(root, entry.path)}
              alt={entry.name}
              draggable={false}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
                cursor: zoom > 1 ? 'grab' : 'default',
              }}
              onMouseDown={(event) => {
                if (zoom <= 1) return;
                event.preventDefault();
                const startX = event.clientX - pan.x;
                const startY = event.clientY - pan.y;
                const move = (moveEvent: MouseEvent) =>
                  setPan({ x: moveEvent.clientX - startX, y: moveEvent.clientY - startY });
                const up = () => {
                  window.removeEventListener('mousemove', move);
                  window.removeEventListener('mouseup', up);
                };
                window.addEventListener('mousemove', move);
                window.addEventListener('mouseup', up);
              }}
              onWheel={(event) => {
                if (!event.ctrlKey) return;
                event.preventDefault();
                setZoom((z) => Math.min(8, Math.max(0.1, z - event.deltaY / 500)));
              }}
            />
          )}

          {entry.kind === 'video' && (
            // Seeking works because /api/file answers Range with 206.
            <video src={fileUrl(root, entry.path)} controls autoPlay playsInline />
          )}

          {entry.kind === 'audio' && <audio src={fileUrl(root, entry.path)} controls autoPlay />}

          {entry.kind === 'pdf' && (
            <Suspense fallback={<div className="empty mono">Loading viewer…</div>}>
              <div style={{ width: '100%', height: '100%' }}>
                <PdfView root={root} path={entry.path} />
              </div>
            </Suspense>
          )}

          {(TEXTUAL.has(entry.kind) || isMarkdown) && (
            <div style={{ width: '100%', height: '100%', display: 'grid', minHeight: 0 }}>
              {editing ? (
                <TextEditor
                  root={root}
                  path={entry.path}
                  ext={entry.ext}
                  onDirtyChange={setDirty}
                  registerSave={registerSave}
                />
              ) : (
                <MarkdownView root={root} path={entry.path} />
              )}
            </div>
          )}

          {entry.kind === 'archive' && (
            <div className="empty">
              <p>{entry.name}</p>
              <span className="mono">
                {formatBytes(entry.size)} · archive
              </span>
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    close();
                    void actions.extract(entry);
                  }}
                >
                  Extract here
                </button>
              </div>
            </div>
          )}

          {!TEXTUAL.has(entry.kind) &&
            !isMarkdown &&
            !['image', 'video', 'audio', 'pdf', 'archive'].includes(entry.kind) && (
              <div className="empty">
                <p>{entry.name}</p>
                <span className="mono">
                  {formatBytes(entry.size)} · {entry.mime}
                </span>
                <div className="empty-actions">
                  <a className="btn" href={fileUrl(root, entry.path, true)} download={entry.name}>
                    Download
                  </a>
                </div>
              </div>
            )}

          {preview.index < preview.entries.length - 1 && (
            <button
              type="button"
              className="preview-nav"
              data-side="right"
              onClick={() => guardedStep(1)}
              aria-label="Next file"
            >
              <IconChevron />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
