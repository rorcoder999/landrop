import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Entry } from '@landrop/shared';
import { fileUrl, thumbUrl } from '../api/client.ts';
import { filesFromDataTransfer } from '../api/uploads.ts';
import {
  ALL_COLUMNS,
  COLUMN_LABELS,
  COLUMN_TRACKS,
  MIN_COLUMN_WIDTH,
  useBrowse,
  type ColumnKey,
} from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { useUpload } from '../hooks/useUpload.ts';
import { useCoarsePointer, useLongPress } from '../hooks/useTouch.ts';
import { actions } from '../lib/actions.ts';
import { formatBytes, formatKind, formatWhen } from '@landrop/shared';
import { EntryGlyph, IconFolder, IconPlus, IconUpload } from '../lib/icons.tsx';

const DRAG_MIME = 'application/landrop-entries';
/** Its own mime, so a column drag and a file drag can never be confused. */
const COLUMN_MIME = 'application/landrop-column';

/** Folder rows auto-expand after 800ms of hover during a drag (§6). */
const HOVER_OPEN_MS = 800;

export function FilePane() {
  const listing = useBrowse((state) => state.listing);
  const location = useBrowse((state) => state.location);
  const loading = useBrowse((state) => state.loading);
  const error = useBrowse((state) => state.error);
  const view = useBrowse((state) => state.view);
  const sort = useBrowse((state) => state.sort);
  const order = useBrowse((state) => state.order);
  const setSort = useBrowse((state) => state.setSort);
  const columns = useBrowse((state) => state.columns);
  const columnWidths = useBrowse((state) => state.columnWidths);
  const density = useBrowse((state) => state.density);
  const selected = useBrowse((state) => state.selected);
  const cursor = useBrowse((state) => state.cursor);
  const select = useBrowse((state) => state.select);
  const clearSelection = useBrowse((state) => state.clearSelection);
  const setSelection = useBrowse((state) => state.setSelection);
  const navigate = useBrowse((state) => state.navigate);

  const clipboard = useUi((state) => state.clipboard);
  const openContextMenu = useUi((state) => state.openContextMenu);
  const renaming = useUi((state) => state.renaming);
  const setRenaming = useUi((state) => state.setRenaming);

  const upload = useUpload();
  const coarse = useCoarsePointer();
  // On touch, having anything selected puts the pane in selection mode: taps
  // toggle rather than open, and clearing the selection leaves it again.
  const selecting = coarse && selected.size > 0;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [osDropping, setOsDropping] = useState(false);
  const [dropRow, setDropRow] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const entries = useMemo(() => listing?.entries ?? [], [listing]);

  /**
   * A column keeps its flexible track until the user drags its edge; from then
   * on it is an explicit width. Header and rows read the same string, which is
   * what keeps them aligned while a drag is in flight.
   */
  const template = useMemo(
    () =>
      columns
        .map((key) => {
          const width = columnWidths[key];
          return width ? `${width}px` : COLUMN_TRACKS[key];
        })
        .join(' '),
    [columns, columnWidths],
  );

  /** Paths currently cut, so they can render at 45% opacity (§5). */
  const cutPaths = useMemo(
    () =>
      clipboard?.mode === 'cut' && clipboard.root === location?.root
        ? new Set(clipboard.paths)
        : new Set<string>(),
    [clipboard, location],
  );

  /* ---------------------------------------------------------------- *
   * Interaction shared by all three views
   * ---------------------------------------------------------------- */

  const onRowPointerDown = useCallback(
    (event: React.MouseEvent, entry: Entry) => {
      /*
       * Selecting on press is a *mouse* behaviour — it exists so a drag can
       * carry the row under the cursor. On touch it actively breaks the tap:
       * the press selected the row, the re-render put the pane into selection
       * mode, and the click that followed toggled the selection back off
       * instead of opening anything. A tap now decides its own meaning in the
       * click handler, where it can see whether selection mode was already on.
       */
      if (coarse) return;

      if (event.button === 2) {
        // Right-click on an unselected row selects it first, so the menu acts
        // on what the user is pointing at.
        if (!selected.has(entry.path)) select(entry.path, 'replace');
        return;
      }
      if (event.shiftKey) select(entry.path, 'range');
      else if (event.ctrlKey || event.metaKey) select(entry.path, 'toggle');
      else if (!selected.has(entry.path)) select(entry.path, 'replace');
    },
    [coarse, select, selected],
  );

  const onRowClick = useCallback(
    (event: React.MouseEvent, entry: Entry) => {
      /*
       * Touch has no double-click worth using — the browser reserves the second
       * tap for zoom, and every file manager on a phone opens on the first one.
       * So on a coarse pointer a tap opens, and selecting is reached the way
       * mobile file managers do it: long-press for the menu, pick Select, and
       * from then on taps toggle until nothing is selected again.
       */
      if (coarse) {
        if (selecting) select(entry.path, 'toggle');
        else actions.open(entry);
        return;
      }

      // A plain click on an already-multi-selected row collapses to just it,
      // but only on mouse *up*, so a drag of the whole selection still works.
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && selected.size > 1) {
        select(entry.path, 'replace');
      }
    },
    [coarse, selecting, select, selected],
  );

  /**
   * §6's other half of "right-click / long-press".
   *
   * One hook for the whole pane, not one per row: a hook cannot be called in a
   * loop, and 50,000 of them would be absurd besides. Each row records itself
   * on pointerdown and the shared timer reads that when it fires.
   */
  const pressed = useRef<Entry | null>(null);
  const longPress = useLongPress(
    useCallback(
      (point: { x: number; y: number }) => {
        const entry = pressed.current;
        if (entry && !selected.has(entry.path)) select(entry.path, 'replace');
        if (!entry) clearSelection();
        openContextMenu({ x: point.x, y: point.y, entry });
      },
      [openContextMenu, select, selected, clearSelection],
    ),
  );

  /**
   * Everything a row or tile needs to take part in the long press: just the
   * start. Cancelling is the hook's business, and it watches the window —
   * a scroll takes the finger off this element immediately.
   */
  const pressHandlers = useCallback(
    (entry: Entry | null) => ({
      onPointerDown(event: React.PointerEvent) {
        pressed.current = entry;
        longPress.onPointerDown(event);
      },
    }),
    [longPress],
  );

  const onContextMenu = useCallback(
    (event: React.MouseEvent, entry: Entry | null) => {
      event.preventDefault();
      // Without this, a right-click on a row bubbles to the pane's handler,
      // which clears the selection and swaps in the empty-space menu — so the
      // menu would describe nothing rather than the file under the pointer.
      if (entry) event.stopPropagation();

      if (entry && !selected.has(entry.path)) select(entry.path, 'replace');
      if (!entry) clearSelection();
      openContextMenu({ x: event.clientX, y: event.clientY, entry });
    },
    [openContextMenu, select, selected, clearSelection],
  );

  const startDrag = useCallback(
    (event: React.DragEvent, entry: Entry) => {
      if (!location) return;
      const paths = selected.has(entry.path) ? [...selected] : [entry.path];
      event.dataTransfer.setData(
        DRAG_MIME,
        JSON.stringify(paths.map((path) => ({ root: location.root, path }))),
      );

      /*
       * §6: "drag out of the browser → native download where the platform
       * supports it". `DownloadURL` is that platform support — Chrome and Edge
       * read it when a drag lands on the desktop or a file manager and fetch
       * the URL themselves.
       *
       * Only for a single file: the format carries one entry, and it cannot
       * express a folder at all. Dragging a folder or a multi-selection stays
       * an internal move, which is what the other handlers already do.
       *
       * Firefox and Safari ignore the type entirely, so nothing changes there —
       * hence "where the platform supports it" rather than a promise.
       */
      if (paths.length === 1 && !entry.isDir) {
        const url = new URL(fileUrl(location.root, entry.path, true), window.location.href);
        // mime:filename:absolute-url — the colons are the format's separators,
        // so the name must not contain one. Windows forbids them in filenames
        // anyway; elsewhere a stray colon would only cost the native drag.
        if (!entry.name.includes(':')) {
          event.dataTransfer.setData(
            'DownloadURL',
            `${entry.mime || 'application/octet-stream'}:${entry.name}:${url.href}`,
          );
        }
      }

      event.dataTransfer.effectAllowed = 'copyMove';
    },
    [location, selected],
  );

  const onFolderDragOver = useCallback(
    (event: React.DragEvent, entry: Entry) => {
      if (!entry.isDir) return;
      if (!event.dataTransfer.types.includes(DRAG_MIME)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';

      if (dropRow !== entry.path) {
        setDropRow(entry.path);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => {
          if (location) void navigate({ root: location.root, path: entry.path });
        }, HOVER_OPEN_MS);
      }
    },
    [dropRow, location, navigate],
  );

  const onFolderDrop = useCallback(
    (event: React.DragEvent, entry: Entry) => {
      if (!entry.isDir || !location) return;
      event.preventDefault();
      event.stopPropagation();
      setDropRow(null);
      if (hoverTimer.current) clearTimeout(hoverTimer.current);

      const raw = event.dataTransfer.getData(DRAG_MIME);
      if (!raw) return;
      const refs = (JSON.parse(raw) as Array<{ root: string; path: string }>).filter(
        (ref) => ref.path !== entry.path,
      );
      void actions.transfer(
        refs,
        { root: location.root, path: entry.path },
        event.altKey ? 'copy' : 'move',
      );
    },
    [location],
  );

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  /* ---------------------------------------------------------------- *
   * OS file drop onto the pane -> upload here (§6)
   * ---------------------------------------------------------------- */

  const onPaneDragOver = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setOsDropping(true);
  };

  const onPaneDrop = async (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setOsDropping(false);
    const files = await filesFromDataTransfer(event.dataTransfer);
    void upload(files);
  };

  /* ---------------------------------------------------------------- *
   * Marquee drag-select on empty space
   * ---------------------------------------------------------------- */

  const onPaneMouseDown = (event: React.MouseEvent) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    // The header is chrome, not empty space: sorting or resizing a column has
    // no business clearing the selection or drawing a marquee.
    if (target.closest('[data-entry]') || target.closest('.list-head')) return;

    const host = scrollRef.current;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const startX = event.clientX - rect.left + host.scrollLeft;
    const startY = event.clientY - rect.top + host.scrollTop;
    if (!event.ctrlKey && !event.metaKey) clearSelection();

    const move = (moveEvent: MouseEvent) => {
      const x = moveEvent.clientX - rect.left + host.scrollLeft;
      const y = moveEvent.clientY - rect.top + host.scrollTop;
      const box = {
        x: Math.min(startX, x),
        y: Math.min(startY, y),
        w: Math.abs(x - startX),
        h: Math.abs(y - startY),
      };
      setMarquee(box);

      const hits: string[] = [];
      for (const element of host.querySelectorAll<HTMLElement>('[data-entry]')) {
        const elementRect = element.getBoundingClientRect();
        const top = elementRect.top - rect.top + host.scrollTop;
        const left = elementRect.left - rect.left + host.scrollLeft;
        const intersects =
          left < box.x + box.w &&
          left + elementRect.width > box.x &&
          top < box.y + box.h &&
          top + elementRect.height > box.y;
        if (intersects) hits.push(element.dataset.entry as string);
      }
      setSelection(hits);
    };

    const up = () => {
      setMarquee(null);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /* ---------------------------------------------------------------- *
   * Virtualised list rows — §12 wants 50k entries at 60fps
   * ---------------------------------------------------------------- */

  const rowVirtualizer = useVirtualizer({
    count: view === 'list' ? entries.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 34,
    overscan: 12,
  });

  // Keep the keyboard cursor in view as it moves.
  useEffect(() => {
    if (view !== 'list' || !cursor) return;
    const index = entries.findIndex((entry) => entry.path === cursor);
    if (index >= 0) rowVirtualizer.scrollToIndex(index, { align: 'auto' });
  }, [cursor, entries, rowVirtualizer, view]);

  if (error) {
    return (
      <div className="pane">
        <div className="empty">
          <p>{error.message}</p>
          <div className="empty-actions">
            <button
              type="button"
              className="btn"
              onClick={() => void useBrowse.getState().refresh()}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!listing && loading) {
    return <div className="pane" aria-busy="true" />;
  }

  const rename = (entry: Entry) =>
    renaming === entry.path ? (
      <RenameField entry={entry} onDone={() => setRenaming(null)} />
    ) : (
      <span className="name-text">{entry.name}</span>
    );

  const empty = entries.length === 0;

  return (
    <div
      ref={scrollRef}
      className="pane"
      tabIndex={0}
      data-drop={osDropping}
      data-selecting={selecting}
      onDragOver={onPaneDragOver}
      onDragLeave={() => setOsDropping(false)}
      onDrop={(event) => void onPaneDrop(event)}
      {...pressHandlers(null)}
      onMouseDown={onPaneMouseDown}
      onContextMenu={(event) => onContextMenu(event, null)}
      aria-label="Files"
    >
      {marquee && (
        <div
          className="marquee"
          style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
        />
      )}

      {empty && (
        <div className="empty">
          <p>Nothing here yet.</p>
          <div className="empty-actions">
            <button
              type="button"
              className="btn"
              onClick={() =>
                document.querySelector<HTMLInputElement>('#landrop-file-input')?.click()
              }
            >
              <IconUpload /> Upload files
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const name = window.prompt('New folder name');
                if (name) void actions.newFolder(name);
              }}
            >
              <IconPlus /> New folder
            </button>
          </div>
        </div>
      )}

      {!empty && view === 'list' && (
        <>
          <ListHeader template={template} sort={sort} order={order} onSort={setSort} />

          <div className="rows" style={{ height: rowVirtualizer.getTotalSize() }}>
            {rowVirtualizer.getVirtualItems().map((virtual) => {
              const entry = entries[virtual.index];
              if (!entry) return null;
              return (
                <div
                  key={entry.path}
                  data-entry={entry.path}
                  data-selected={selected.has(entry.path)}
                  data-cursor={cursor === entry.path}
                  data-cut={cutPaths.has(entry.path)}
                  data-dir={entry.isDir}
                  data-drop={dropRow === entry.path}
                  className="row"
                  style={{
                    gridTemplateColumns: template,
                    transform: `translateY(${virtual.start}px)`,
                  }}
                  role="row"
                  aria-selected={selected.has(entry.path)}
                  draggable
                  onDragStart={(event) => startDrag(event, entry)}
                  onDragOver={(event) => onFolderDragOver(event, entry)}
                  onDragLeave={() => setDropRow(null)}
                  onDrop={(event) => onFolderDrop(event, entry)}
                  {...pressHandlers(entry)}
                  onMouseDown={(event) => onRowPointerDown(event, entry)}
                  onClick={(event) => onRowClick(event, entry)}
                  onDoubleClick={() => !coarse && actions.open(entry)}
                  onContextMenu={(event) => onContextMenu(event, entry)}
                >
                  {columns.map((key) => (
                    <Cell key={key} column={key} entry={entry} rename={rename} />
                  ))}
                </div>
              );
            })}
          </div>
        </>
      )}

      {!empty && view !== 'list' && (
        <div
          className={view === 'grid' ? 'grid' : 'gallery'}
          data-density={density}
          role="listbox"
          aria-multiselectable="true"
        >
          {entries.map((entry) => (
            <div
              key={entry.path}
              data-entry={entry.path}
              data-selected={selected.has(entry.path)}
              data-cursor={cursor === entry.path}
              data-cut={cutPaths.has(entry.path)}
              data-drop={dropRow === entry.path}
              className="tile"
              role="option"
              aria-selected={selected.has(entry.path)}
              draggable
              onDragStart={(event) => startDrag(event, entry)}
              onDragOver={(event) => onFolderDragOver(event, entry)}
              onDragLeave={() => setDropRow(null)}
              onDrop={(event) => onFolderDrop(event, entry)}
              {...pressHandlers(entry)}
              onMouseDown={(event) => onRowPointerDown(event, entry)}
              onClick={(event) => onRowClick(event, entry)}
              onDoubleClick={() => !coarse && actions.open(entry)}
              onContextMenu={(event) => onContextMenu(event, entry)}
            >
              <div className="tile-figure">
                {entry.hasThumb && location ? (
                  <img
                    // Lazily loaded so a 50k-entry grid does not request 50k
                    // thumbnails (§12).
                    loading="lazy"
                    decoding="async"
                    src={thumbUrl(location.root, entry.path, view === 'gallery' ? 512 : 256)}
                    alt=""
                    onError={(event) => {
                      (event.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : entry.isDir ? (
                  <IconFolder size={28} />
                ) : (
                  <EntryGlyph kind={entry.kind} isDir={false} />
                )}
              </div>
              <div className="tile-name">{rename(entry)}</div>
              <div className="tile-meta">
                {entry.isDir ? 'Folder' : formatBytes(entry.size)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One list cell, chosen by column so the header and rows cannot drift. */
function Cell({
  column,
  entry,
  rename,
}: {
  column: ColumnKey;
  entry: Entry;
  rename(entry: Entry): React.ReactNode;
}) {
  if (column === 'name') {
    return (
      <div className="cell cell--name">
        <EntryGlyph kind={entry.kind} isDir={entry.isDir} />
        {rename(entry)}
        {entry.isSymlink && entry.readable === false && (
          <span className="unreadable" title="This link points outside its root">
            link
          </span>
        )}
      </div>
    );
  }
  if (column === 'size') {
    return <div className="cell cell--num">{entry.isDir ? '—' : formatBytes(entry.size)}</div>;
  }
  if (column === 'mtime') {
    return <div className="cell cell--when">{formatWhen(entry.mtime)}</div>;
  }
  return <div className="cell cell--type">{formatKind(entry)}</div>;
}

/**
 * The list header: sortable, resizable and re-orderable columns (§6).
 *
 * Resizing is a pointer drag on the grip at a column's trailing edge, measured
 * against the header cell's real width so the first drag does not jump when the
 * column was still on its flexible track. Re-ordering is an ordinary HTML5 drag
 * with its own mime type. Right-click chooses which columns are shown; all
 * three are persisted by the store.
 */
function ListHeader({
  template,
  sort,
  order,
  onSort,
}: {
  template: string;
  sort: ColumnKey;
  order: 'asc' | 'desc';
  onSort(column: ColumnKey): void;
}) {
  const columns = useBrowse((state) => state.columns);
  const moveColumn = useBrowse((state) => state.moveColumn);
  const setColumnWidth = useBrowse((state) => state.setColumnWidth);

  const host = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState<ColumnKey | null>(null);
  const [dropBefore, setDropBefore] = useState<ColumnKey | null>(null);
  const [chooser, setChooser] = useState<{ x: number; y: number } | null>(null);

  const startResize = (event: React.PointerEvent, column: ColumnKey) => {
    event.preventDefault();
    event.stopPropagation();
    const cell = (event.currentTarget as HTMLElement).parentElement;
    if (!cell) return;

    const startX = event.clientX;
    const startWidth = cell.getBoundingClientRect().width;
    setResizing(column);

    const move = (moveEvent: PointerEvent) => {
      setColumnWidth(column, Math.max(MIN_COLUMN_WIDTH, startWidth + moveEvent.clientX - startX));
    };
    const up = () => {
      setResizing(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <>
      <div
        ref={host}
        className="list-head"
        style={{ gridTemplateColumns: template }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setChooser({ x: event.clientX, y: event.clientY });
        }}
      >
        {columns.map((key) => (
          <div
            key={key}
            className="list-head-cell"
            data-dragover={dropBefore === key}
            // A grip drag must not also start a column drag.
            draggable={resizing === null}
            onDragStart={(event) => {
              event.dataTransfer.setData(COLUMN_MIME, key);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(COLUMN_MIME)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropBefore(key);
            }}
            onDragLeave={() => setDropBefore(null)}
            onDrop={(event) => {
              const moved = event.dataTransfer.getData(COLUMN_MIME) as ColumnKey;
              event.preventDefault();
              setDropBefore(null);
              if (moved) moveColumn(moved, key);
            }}
          >
            <button type="button" onClick={() => onSort(key)}>
              {COLUMN_LABELS[key]}
              {sort === key && (
                <span className="sort-arrow" aria-hidden="true">
                  {order === 'asc' ? '▲' : '▼'}
                </span>
              )}
            </button>
            <span
              className="col-grip"
              role="separator"
              aria-orientation="vertical"
              aria-label={`Resize ${COLUMN_LABELS[key]}`}
              data-column={key}
              onPointerDown={(event) => startResize(event, key)}
              onDoubleClick={() => setColumnWidth(key, Number.parseInt(COLUMN_TRACKS[key], 10) || 160)}
            />
          </div>
        ))}
      </div>

      {chooser && <ColumnChooser at={chooser} onClose={() => setChooser(null)} />}
    </>
  );
}

/** Right-click the header: which columns are shown, plus a way back. */
function ColumnChooser({
  at,
  onClose,
}: {
  at: { x: number; y: number };
  onClose(): void;
}) {
  const columns = useBrowse((state) => state.columns);
  const toggleColumn = useBrowse((state) => state.toggleColumn);
  const resetColumns = useBrowse((state) => state.resetColumns);

  useEffect(() => {
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      onClose();
    };
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('keydown', dismiss);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('keydown', dismiss);
    };
  }, [onClose]);

  return (
    <div
      className="menu"
      role="menu"
      aria-label="Columns"
      style={{ left: Math.min(at.x, window.innerWidth - 240), top: at.y }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="menu-label eyebrow">Columns</div>
      {ALL_COLUMNS.map((key) => (
        <button
          key={key}
          type="button"
          role="menuitemcheckbox"
          aria-checked={columns.includes(key)}
          className="menu-item"
          disabled={key === 'name'}
          title={key === 'name' ? 'Name identifies the row, so it always shows' : undefined}
          onClick={() => toggleColumn(key)}
        >
          <span>{COLUMN_LABELS[key]}</span>
          <span className="shortcut">{columns.includes(key) ? '✓' : ''}</span>
        </button>
      ))}
      <div className="menu-sep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="menu-item"
        onClick={() => {
          resetColumns();
          onClose();
        }}
      >
        <span>Reset columns</span>
      </button>
    </div>
  );
}

/**
 * Inline rename, on the row, with the extension pre-deselected (§6) — so
 * typing replaces the stem and the `.txt` survives.
 */
function RenameField({ entry, onDone }: { entry: Entry; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(entry.name);

  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    const dot = entry.name.lastIndexOf('.');
    const stemEnd = dot > 0 ? dot : entry.name.length;
    input.setSelectionRange(0, stemEnd);
  }, [entry.name]);

  return (
    <input
      ref={ref}
      className="rename-input"
      value={value}
      aria-label={`Rename ${entry.name}`}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          void actions.rename(entry, value.trim());
          onDone();
        }
        if (event.key === 'Escape') onDone();
      }}
      onBlur={() => {
        if (value.trim() && value !== entry.name) void actions.rename(entry, value.trim());
        onDone();
      }}
    />
  );
}
