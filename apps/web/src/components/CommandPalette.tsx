/**
 * The command palette (Ctrl+K).
 *
 * §6 requires the app be fully operable from the keyboard. Every shortcut it
 * lists already exists — but there are now eight panels and about thirty
 * operations, and a shortcut you cannot remember is not a shortcut. This is one
 * key that reaches all of them, plus every root and recent folder, by typing
 * what the thing is called rather than where it lives.
 *
 * The matching and ordering live in `lib/commands.ts`, which is pure and
 * tested; this file is the surface.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RecentEntry } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';
import { buildCommands, rank, type Command } from '../lib/commands.ts';

export function CommandPalette({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  const roots = useBrowse((state) => state.roots);
  const listing = useBrowse((state) => state.listing);
  const navigate = useBrowse((state) => state.navigate);
  const setView = useBrowse((state) => state.setView);
  const toggleHidden = useBrowse((state) => state.toggleHidden);
  const selectedEntries = useBrowse((state) => state.selectedEntries);

  const ui = useUi();
  const screenAvailable = useAuth((state) => state.me?.capabilities.screen?.available ?? false);

  useEffect(() => {
    void api
      .recent(12)
      .then((entries) => setRecent(entries.filter((entry) => entry.isDir)))
      .catch(() => setRecent([]));
  }, []);

  const run = useCallback(
    (command: Command) => {
      if (command.disabledBecause) return;
      onClose();
      // After the palette is gone, so a prompt() is not raised behind it.
      requestAnimationFrame(() => command.run());
    },
    [onClose],
  );

  const commands = useMemo(
    () =>
      buildCommands(
        {
          roots,
          recent: recent.map((entry) => ({
            root: entry.root,
            path: entry.path,
            name: entry.name,
          })),
          selected: selectedEntries(),
          canPaste: ui.clipboard !== null,
          writable: listing?.rootWritable ?? false,
        },
        {
          go: (root, path) => void navigate({ root, path }),
          panel: (name) => {
            const open = {
              trash: ui.setTrashOpen,
              sync: ui.setSyncOpen,
              activity: ui.setActivityOpen,
              settings: ui.setSettingsOpen,
              screen: ui.setScreenOpen,
              shares: ui.setSharesOpen,
              shortcuts: ui.setShortcutsOpen,
            }[name];
            open?.(true);
          },
          view: setView,
          screenAvailable,
          action: (name) => {
            switch (name) {
              case 'copy': return actions.copy();
              case 'cut': return actions.cut();
              case 'paste': return void actions.paste();
              case 'duplicate': return void actions.duplicate();
              case 'trash': return void actions.remove(false);
              case 'download': return void actions.download();
              case 'downloadZip': return void actions.downloadZip();
              case 'hidden': return toggleHidden();
              case 'theme': return ui.toggleTheme();
              case 'upload':
                document.querySelector<HTMLInputElement>('#landrop-file-input')?.click();
                return;
              case 'newFolder': {
                const name = window.prompt('New folder name');
                if (name) void actions.newFolder(name);
                return;
              }
              case 'newFile': {
                const name = window.prompt('New file name');
                if (name) void actions.newFile(name);
                return;
              }
              case 'rename': {
                const first = selectedEntries()[0];
                if (first) ui.setRenaming(first.path);
                return;
              }
              case 'batchRename': return ui.setBatchRenameOpen(true);
              case 'properties': {
                const first = selectedEntries()[0];
                if (first) ui.setProperties(first);
                return;
              }
              case 'copyPath': {
                const first = selectedEntries()[0];
                if (first) void actions.copyPath(first);
                return;
              }
              case 'checksum': {
                const first = selectedEntries()[0];
                if (first) void actions.checksum(first);
                return;
              }
              case 'favorite': {
                const first = selectedEntries()[0];
                if (first) void actions.addFavorite(first);
                return;
              }
              case 'share': {
                const first = selectedEntries()[0];
                if (first) ui.setShareFor(first);
                return;
              }
              case 'compress': {
                const name = window.prompt('Archive name', 'archive');
                if (name) void actions.compress(name, 'zip');
                return;
              }
              case 'undo': {
                const undoable = ui.toasts.find((toast) => toast.undoJobId);
                if (undoable?.undoJobId) void actions.undo(undoable.undoJobId);
                else ui.toast('Nothing to undo.');
                return;
              }
              default:
            }
          },
        },
      ),
    // `ui` is a whole store snapshot; the fields actually read are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roots, recent, listing, ui.clipboard, screenAvailable, navigate, setView, toggleHidden],
  );

  const results = useMemo(() => rank(commands, query), [commands, query]);

  // A new query means a new best answer; the cursor belongs on it.
  useEffect(() => setCursor(0), [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursor, results]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
      event.preventDefault();
      setCursor((at) => Math.min(results.length - 1, at + 1));
      return;
    }
    if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
      event.preventDefault();
      setCursor((at) => Math.max(0, at - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const command = results[cursor];
      if (command) run(command);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel palette"
        role="dialog"
        aria-modal="true"
        aria-label="Commands"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <input
          className="palette-input"
          autoFocus
          value={query}
          placeholder="Type a command, a folder, or what you want to do"
          aria-label="Search commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="landrop-palette-list"
          aria-activedescendant={results[cursor] ? `cmd-${results[cursor].id}` : undefined}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />

        <div className="palette-list" id="landrop-palette-list" role="listbox" ref={listRef}>
          {results.length === 0 && <div className="palette-empty">Nothing matches.</div>}

          {results.map((command, index) => {
            const heading = query.trim() === '' && command.group !== lastGroup ? command.group : null;
            lastGroup = command.group;
            return (
              <div key={command.id}>
                {heading && <div className="palette-group eyebrow">{heading}</div>}
                <div
                  id={`cmd-${command.id}`}
                  data-index={index}
                  className="palette-row"
                  role="option"
                  aria-selected={index === cursor}
                  aria-disabled={Boolean(command.disabledBecause)}
                  data-disabled={Boolean(command.disabledBecause)}
                  title={command.disabledBecause}
                  onMouseMove={() => setCursor(index)}
                  onClick={() => run(command)}
                >
                  <span className="palette-title">{command.title}</span>
                  <span className="mono palette-hint">
                    {command.disabledBecause ?? command.hint ?? ''}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="palette-foot mono">
          <span>↑↓ move</span>
          <span>↵ run</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
