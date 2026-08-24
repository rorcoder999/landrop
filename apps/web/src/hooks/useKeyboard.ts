/**
 * The full shortcut set from §6.
 *
 * One listener, one table. The app must be operable from the keyboard alone,
 * so every entry here is also reachable from the context menu, and the sheet
 * behind `?` is generated from the same descriptions.
 */

import { useEffect } from 'react';
import { actions } from '../lib/actions.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';

/** Typing in a field must never trigger a file operation. */
function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    element.isContentEditable ||
    element.closest('.cm-editor') !== null
  );
}

export interface ShortcutRow {
  keys: string;
  description: string;
}

export const SHORTCUT_GROUPS: Array<{ title: string; rows: ShortcutRow[] }> = [
  {
    title: 'Files',
    rows: [
      { keys: 'Ctrl/Cmd+C', description: 'Copy' },
      { keys: 'Ctrl+X', description: 'Cut' },
      { keys: 'Ctrl+V', description: 'Paste' },
      { keys: 'F2', description: 'Rename' },
      { keys: 'Delete', description: 'Move to trash' },
      { keys: 'Shift+Delete', description: 'Delete permanently' },
      { keys: 'Ctrl+D', description: 'Duplicate' },
      { keys: 'Ctrl+Z', description: 'Undo last operation' },
    ],
  },
  {
    title: 'Selection',
    rows: [
      { keys: 'Ctrl+A', description: 'Select all' },
      { keys: 'Esc', description: 'Clear selection' },
      { keys: 'J / K or ↑ ↓', description: 'Move through entries' },
      { keys: 'Home / End', description: 'First or last entry' },
      { keys: 'Shift+click', description: 'Select a range' },
    ],
  },
  {
    title: 'Navigation',
    rows: [
      { keys: 'Enter', description: 'Open' },
      { keys: 'Backspace / Alt+←', description: 'Up a level' },
      { keys: 'Alt+→', description: 'Forward' },
      { keys: 'Ctrl+F', description: 'Search here' },
      { keys: 'Ctrl+Shift+F', description: 'Search all roots' },
      { keys: '/', description: 'Focus search' },
    ],
  },
  {
    title: 'View',
    rows: [
      { keys: 'Ctrl+1 / 2 / 3', description: 'List, grid, gallery' },
      { keys: 'Ctrl+H', description: 'Toggle hidden files' },
      { keys: 'Space', description: 'Quick look' },
      { keys: 'Ctrl+I', description: 'Properties' },
      { keys: 'Ctrl+N', description: 'New folder' },
      { keys: 'Ctrl+Shift+N', description: 'New file' },
      { keys: 'Ctrl+U', description: 'Upload' },
      { keys: 'Ctrl+K', description: 'Command palette' },
      { keys: 'Ctrl+,', description: 'Settings' },
      { keys: '?', description: 'This sheet' },
    ],
  },
];

export function useKeyboard(): void {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const ui = useUi.getState();
      const browse = useBrowse.getState();
      const mod = event.ctrlKey || event.metaKey;

      // Escape closes the topmost thing, in the order a user expects.
      if (event.key === 'Escape') {
        // The palette is always on top, so it closes first.
        if (ui.paletteOpen) return ui.setPaletteOpen(false);
        if (ui.batchRenameOpen) return ui.setBatchRenameOpen(false);
        if (ui.contextMenu) return ui.closeContextMenu();
        if (ui.shortcutsOpen) return ui.setShortcutsOpen(false);
        if (ui.propertiesFor) return ui.setProperties(null);
        if (ui.settingsOpen) return ui.setSettingsOpen(false);
        if (ui.trashOpen) return ui.setTrashOpen(false);
        if (ui.syncOpen) return ui.setSyncOpen(false);
        if (ui.screenOpen) return ui.setScreenOpen(false);
        if (ui.activityOpen) return ui.setActivityOpen(false);
        if (ui.sharesOpen) return ui.setSharesOpen(false);
        if (ui.preview) return ui.closePreview();
        if (ui.renaming) return ui.setRenaming(null);
        if (!isTypingTarget(event.target)) browse.clearSelection();
        return;
      }

      // While a preview is open, arrows step through siblings (§6).
      if (ui.preview && !isTypingTarget(event.target)) {
        if (event.key === 'ArrowLeft') return ui.stepPreview(-1);
        if (event.key === 'ArrowRight') return ui.stepPreview(1);
      }

      /*
       * The palette toggle is handled before the typing guard below, because
       * the palette's own search field *is* a typing target — leaving it in
       * the modifier switch meant Ctrl+K opened the palette and then could
       * never close it again.
       */
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        ui.setPaletteOpen(!ui.paletteOpen);
        return;
      }

      if (isTypingTarget(event.target)) return;

      const selected = browse.selectedEntries();
      const first = selected[0];

      // `?` is Shift+/ on most layouts.
      if (event.key === '?') {
        event.preventDefault();
        ui.setShortcutsOpen(!ui.shortcutsOpen);
        return;
      }

      if (event.key === '/' && !mod) {
        event.preventDefault();
        ui.setSearchOpen(true);
        document.querySelector<HTMLInputElement>('#landrop-search')?.focus();
        return;
      }

      if (mod) {
        switch (event.key.toLowerCase()) {
          // §6's Ctrl+, — a comma is not a letter, so it is matched before the
          // rest and toggles rather than only opening.
          case ',':
            event.preventDefault();
            ui.setSettingsOpen(!ui.settingsOpen);
            return;
          case 'c':
            event.preventDefault();
            return actions.copy();
          case 'x':
            event.preventDefault();
            return actions.cut();
          case 'v':
            event.preventDefault();
            return void actions.paste();
          case 'a':
            event.preventDefault();
            return browse.selectAll();
          case 'd':
            event.preventDefault();
            return void actions.duplicate();
          case 'z': {
            event.preventDefault();
            const undoable = ui.toasts.find((toast) => toast.undoJobId);
            if (undoable?.undoJobId) void actions.undo(undoable.undoJobId);
            else ui.toast('Nothing to undo.');
            return;
          }
          case 'f':
            event.preventDefault();
            ui.setSearchOpen(true);
            document.querySelector<HTMLInputElement>('#landrop-search')?.focus();
            return;
          case 'h':
            event.preventDefault();
            return browse.toggleHidden();
          case 'i':
            event.preventDefault();
            if (first) ui.setProperties(first);
            return;
          case 'n':
            event.preventDefault();
            if (event.shiftKey) {
              const fileName = window.prompt('New file name');
              if (fileName) void actions.newFile(fileName);
            } else {
              const folderName = window.prompt('New folder name');
              if (folderName) void actions.newFolder(folderName);
            }
            return;
          case 'u':
            event.preventDefault();
            document.querySelector<HTMLInputElement>('#landrop-file-input')?.click();
            return;
          case '1':
            event.preventDefault();
            return browse.setView('list');
          case '2':
            event.preventDefault();
            return browse.setView('grid');
          case '3':
            event.preventDefault();
            return browse.setView('gallery');
          default:
            return;
        }
      }

      if (event.altKey) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          return browse.goBack();
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          return browse.goForward();
        }
      }

      switch (event.key) {
        case 'ArrowDown':
        case 'j':
          event.preventDefault();
          return browse.moveCursor(1);
        case 'ArrowUp':
        case 'k':
          event.preventDefault();
          return browse.moveCursor(-1);
        case 'Home':
          event.preventDefault();
          return browse.moveCursor(-1e6);
        case 'End':
          event.preventDefault();
          return browse.moveCursor(1e6);
        case 'Enter': {
          event.preventDefault();
          const cursor = browse.cursor;
          const entry = browse.listing?.entries.find((candidate) => candidate.path === cursor);
          if (entry) actions.open(entry);
          return;
        }
        case ' ': {
          event.preventDefault();
          const cursor = browse.cursor;
          const entry = browse.listing?.entries.find((candidate) => candidate.path === cursor);
          if (entry && !entry.isDir) actions.preview(entry);
          return;
        }
        case 'Backspace':
          event.preventDefault();
          return browse.goUp();
        case 'F2':
          event.preventDefault();
          if (first) ui.setRenaming(first.path);
          return;
        case 'Delete':
          event.preventDefault();
          return void actions.remove(event.shiftKey);
        default:
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
