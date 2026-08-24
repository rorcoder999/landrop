/**
 * Everything that is chrome rather than content: theme, overlays, the
 * clipboard, and toasts.
 */

import { create } from 'zustand';
import type { Entry } from '@landrop/shared';
import type { Location } from './browse.ts';

/**
 * §8's two drafting themes, plus the opt-in glass pair. Glass changes the
 * material — frosted, layered surfaces — while keeping the cyanotype accent
 * and the mono numerals, so it reads as the same app in a different light.
 */
export type Theme = 'light' | 'dark' | 'glass' | 'glass-dark';

export const THEMES: Theme[] = ['light', 'dark', 'glass', 'glass-dark'];

export const THEME_LABELS: Record<Theme, string> = {
  light: 'Light',
  dark: 'Dark',
  glass: 'Glass',
  'glass-dark': 'Glass dark',
};

export interface ClipboardState {
  mode: 'copy' | 'cut';
  root: string;
  /** Paths within `root`. */
  paths: string[];
}

export interface ContextMenuState {
  x: number;
  y: number;
  /** The entry under the pointer, or null for the empty-space menu. */
  entry: Entry | null;
}

export interface Toast {
  id: string;
  message: string;
  tone: 'info' | 'error';
  /** Offered for 30 seconds after a reversible operation (§5). */
  undoJobId?: string;
}

export interface PreviewState {
  location: Location;
  /** Siblings, so Left/Right can step through without closing (§6). */
  entries: Entry[];
  index: number;
}

interface UiState {
  theme: Theme;
  sidebarOpen: boolean;
  contextMenu: ContextMenuState | null;
  preview: PreviewState | null;
  shortcutsOpen: boolean;
  propertiesFor: Entry | null;
  /** The entry a share link is being created for, if any. */
  shareFor: Entry | null;
  sharesOpen: boolean;
  trashOpen: boolean;
  syncOpen: boolean;
  activityOpen: boolean;
  screenOpen: boolean;
  settingsOpen: boolean;
  paletteOpen: boolean;
  batchRenameOpen: boolean;
  renaming: string | null;
  clipboard: ClipboardState | null;
  toasts: Toast[];
  connected: boolean;
  retryCount: number;
  searchOpen: boolean;

  setTheme(theme: Theme): void;
  toggleTheme(): void;
  setSidebarOpen(open: boolean): void;

  openContextMenu(state: ContextMenuState): void;
  closeContextMenu(): void;

  openPreview(state: PreviewState): void;
  closePreview(): void;
  stepPreview(delta: number): void;

  setShortcutsOpen(open: boolean): void;
  setProperties(entry: Entry | null): void;
  setShareFor(entry: Entry | null): void;
  setSharesOpen(open: boolean): void;
  setTrashOpen(open: boolean): void;
  setSyncOpen(open: boolean): void;
  setActivityOpen(open: boolean): void;
  setScreenOpen(open: boolean): void;
  setSettingsOpen(open: boolean): void;
  setPaletteOpen(open: boolean): void;
  setBatchRenameOpen(open: boolean): void;
  setRenaming(path: string | null): void;
  setSearchOpen(open: boolean): void;

  setClipboard(clipboard: ClipboardState | null): void;

  toast(message: string, options?: { tone?: 'info' | 'error'; undoJobId?: string }): void;
  dismissToast(id: string): void;

  setConnected(connected: boolean, retryCount?: number): void;
}

const THEME_KEY = 'landrop.theme';

function initialTheme(): Theme {
  // index.html has already screened this and stamped it before first paint;
  // read it back rather than deciding twice and risking a mismatch.
  const attribute = document.documentElement.dataset.theme as Theme | undefined;
  return attribute && THEMES.includes(attribute) ? attribute : 'light';
}

export const useUi = create<UiState>((set, get) => ({
  theme: initialTheme(),
  sidebarOpen: false,
  contextMenu: null,
  preview: null,
  shortcutsOpen: false,
  propertiesFor: null,
  shareFor: null,
  sharesOpen: false,
  trashOpen: false,
  syncOpen: false,
  activityOpen: false,
  screenOpen: false,
  settingsOpen: false,
  paletteOpen: false,
  batchRenameOpen: false,
  renaming: null,
  clipboard: null,
  toasts: [],
  connected: true,
  retryCount: 0,
  searchOpen: false,

  setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
    set({ theme });
  },

  /** The sidebar button steps through all four rather than flipping two. */
  toggleTheme() {
    const at = THEMES.indexOf(get().theme);
    get().setTheme(THEMES[(at + 1) % THEMES.length] as Theme);
  },

  setSidebarOpen(sidebarOpen) {
    set({ sidebarOpen });
  },

  openContextMenu(contextMenu) {
    set({ contextMenu });
  },
  closeContextMenu() {
    set({ contextMenu: null });
  },

  openPreview(preview) {
    set({ preview });
  },
  closePreview() {
    set({ preview: null });
  },
  stepPreview(delta) {
    const preview = get().preview;
    if (!preview) return;
    const next = preview.index + delta;
    if (next < 0 || next >= preview.entries.length) return;
    set({ preview: { ...preview, index: next } });
  },

  setShortcutsOpen(shortcutsOpen) {
    set({ shortcutsOpen });
  },
  setProperties(propertiesFor) {
    set({ propertiesFor });
  },
  setShareFor(shareFor) {
    set({ shareFor });
  },
  setSharesOpen(sharesOpen) {
    set({ sharesOpen });
  },
  setTrashOpen(trashOpen) {
    set({ trashOpen });
  },
  setSyncOpen(syncOpen) {
    set({ syncOpen });
  },
  setActivityOpen(activityOpen) {
    set({ activityOpen });
  },
  setScreenOpen(screenOpen) {
    set({ screenOpen });
  },
  setSettingsOpen(settingsOpen) {
    set({ settingsOpen });
  },
  setPaletteOpen(paletteOpen) {
    set({ paletteOpen });
  },
  setBatchRenameOpen(batchRenameOpen) {
    set({ batchRenameOpen });
  },
  setRenaming(renaming) {
    set({ renaming });
  },
  setSearchOpen(searchOpen) {
    set({ searchOpen });
  },

  setClipboard(clipboard) {
    set({ clipboard });
  },

  toast(message, options = {}) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const toast: Toast = { id, message, tone: options.tone ?? 'info' };
    if (options.undoJobId) toast.undoJobId = options.undoJobId;
    set((state) => ({ toasts: [...state.toasts, toast] }));

    // §5: the undo window is 30 seconds, so the toast offering it lives that
    // long. Everything else is gone in four.
    const life = options.undoJobId ? 30_000 : 4000;
    setTimeout(() => get().dismissToast(id), life);
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },

  setConnected(connected, retryCount = 0) {
    set({ connected, retryCount });
  },
}));
