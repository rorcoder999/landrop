/**
 * Where we are, what is there, and what is selected.
 */

import { create } from 'zustand';
import type { Entry, ListResult, RootInfo } from '@landrop/shared';
import { ApiError, api } from '../api/client.ts';

export type ViewMode = 'list' | 'grid' | 'gallery';
export type SortKey = 'name' | 'size' | 'mtime' | 'type';
export type SortOrder = 'asc' | 'desc';
/** List-view columns. Sorting and display use the same keys. */
export type ColumnKey = SortKey;

export const ALL_COLUMNS: ColumnKey[] = ['name', 'size', 'mtime', 'type'];

export const COLUMN_LABELS: Record<ColumnKey, string> = {
  name: 'Name',
  size: 'Size',
  mtime: 'Modified',
  type: 'Type',
};

/**
 * The track a column occupies until the user drags its edge. Name is the
 * flexible one, so an untouched list fills the pane; a resized name column
 * becomes an explicit width like the rest.
 */
export const COLUMN_TRACKS: Record<ColumnKey, string> = {
  name: 'minmax(160px, 1fr)',
  size: '96px',
  mtime: '132px',
  type: '96px',
};

/** Narrower than this and the header label has nowhere to go. */
export const MIN_COLUMN_WIDTH = 64;

export interface Location {
  root: string;
  path: string;
}

const PREFS_KEY = 'landrop.prefs';

interface Prefs {
  view: ViewMode;
  sort: SortKey;
  order: SortOrder;
  showHidden: boolean;
  density: 0 | 1 | 2;
  /** Which columns are shown, in the order they are shown. */
  columns: ColumnKey[];
  /** Only the columns the user has actually dragged; the rest use their track. */
  columnWidths: Partial<Record<ColumnKey, number>>;
}

const DEFAULT_PREFS: Prefs = {
  view: 'list',
  sort: 'name',
  order: 'asc',
  showHidden: false,
  density: 1,
  // §6: column choice, order and width are all persisted.
  columns: [...ALL_COLUMNS],
  columnWidths: {},
};

/**
 * Column prefs come back from a previous session, so they are screened rather
 * than trusted: an unknown key, a duplicate, or a name column somebody managed
 * to hide would each break the list quietly.
 */
function sanitiseColumns(columns: unknown): ColumnKey[] {
  if (!Array.isArray(columns)) return [...ALL_COLUMNS];
  const kept = new Set<ColumnKey>();
  for (const key of columns) {
    if (ALL_COLUMNS.includes(key as ColumnKey)) kept.add(key as ColumnKey);
  }
  const ordered = [...kept];
  if (!kept.has('name')) ordered.unshift('name');
  return ordered;
}

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const stored = JSON.parse(raw) as Partial<Prefs>;
    return {
      ...DEFAULT_PREFS,
      ...stored,
      columns: sanitiseColumns(stored.columns),
      columnWidths: { ...(stored.columnWidths ?? {}) },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * Callers hand this the whole store, so the keys are picked out explicitly —
 * serialising the state wholesale would put the current listing in
 * localStorage, and a 50k-entry folder is not something to write on every
 * click of a column header.
 */
function savePrefs(state: Prefs): void {
  const prefs: Prefs = {
    view: state.view,
    sort: state.sort,
    order: state.order,
    showHidden: state.showHidden,
    density: state.density,
    columns: state.columns,
    columnWidths: state.columnWidths,
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* not worth failing over */
  }
}

interface BrowseState extends Prefs {
  roots: RootInfo[];
  location: Location | null;
  listing: ListResult | null;
  loading: boolean;
  error: ApiError | null;

  /** Navigation history, for Alt+Left and Alt+Right. */
  back: Location[];
  forward: Location[];

  /** Paths of selected entries in the current folder. */
  selected: Set<string>;
  /** Anchor for Shift+click range selection. */
  anchor: string | null;
  /** Keyboard cursor, which is not the same thing as the selection. */
  cursor: string | null;

  loadRoots(): Promise<void>;
  navigate(to: Location, options?: { push?: boolean }): Promise<void>;
  refresh(): Promise<void>;
  goBack(): void;
  goForward(): void;
  goUp(): void;

  setView(view: ViewMode): void;
  setSort(sort: SortKey, order?: SortOrder): void;
  toggleHidden(): void;
  setDensity(density: 0 | 1 | 2): void;
  setColumns(columns: ColumnKey[]): void;
  toggleColumn(column: ColumnKey): void;
  /** Drops `column` in ahead of `before`, or at the end when `before` is null. */
  moveColumn(column: ColumnKey, before: ColumnKey | null): void;
  setColumnWidth(column: ColumnKey, width: number): void;
  resetColumns(): void;

  select(path: string, mode: 'replace' | 'toggle' | 'range'): void;
  selectAll(): void;
  clearSelection(): void;
  setSelection(paths: string[]): void;
  setCursor(path: string | null): void;
  moveCursor(delta: number): void;

  selectedEntries(): Entry[];
}

export const useBrowse = create<BrowseState>((set, get) => ({
  ...loadPrefs(),
  roots: [],
  location: null,
  listing: null,
  loading: false,
  error: null,
  back: [],
  forward: [],
  selected: new Set<string>(),
  anchor: null,
  cursor: null,

  async loadRoots() {
    try {
      const roots = await api.roots();
      set({ roots, error: null });
      if (!get().location && roots[0]) {
        await get().navigate({ root: roots[0].id, path: '' }, { push: false });
      }
    } catch (error) {
      set({ error: error as ApiError });
    }
  },

  async navigate(to, options = {}) {
    const { push = true } = options;
    const current = get().location;
    set({ loading: true, error: null });

    try {
      const listing = await api.list({
        root: to.root,
        path: to.path,
        sort: get().sort,
        order: get().order,
        showHidden: get().showHidden,
      });

      set((state) => ({
        location: to,
        listing,
        loading: false,
        // Selection belongs to a folder; moving clears it.
        selected: new Set<string>(),
        anchor: null,
        cursor: listing.entries[0]?.path ?? null,
        back: push && current ? [...state.back, current].slice(-100) : state.back,
        forward: push ? [] : state.forward,
      }));
    } catch (error) {
      set({ loading: false, error: error as ApiError });
    }
  },

  async refresh() {
    const location = get().location;
    if (!location) return;
    const keep = get().selected;
    try {
      const listing = await api.list({
        root: location.root,
        path: location.path,
        sort: get().sort,
        order: get().order,
        showHidden: get().showHidden,
      });
      // Keep whatever is still there; drop what is not.
      const alive = new Set(listing.entries.map((entry) => entry.path));
      set({
        listing,
        error: null,
        selected: new Set([...keep].filter((path) => alive.has(path))),
      });
    } catch (error) {
      set({ error: error as ApiError });
    }
  },

  goBack() {
    const { back, location } = get();
    const previous = back[back.length - 1];
    if (!previous || !location) return;
    set((state) => ({ back: state.back.slice(0, -1), forward: [...state.forward, location] }));
    void get().navigate(previous, { push: false });
  },

  goForward() {
    const { forward, location } = get();
    const next = forward[forward.length - 1];
    if (!next || !location) return;
    set((state) => ({ forward: state.forward.slice(0, -1), back: [...state.back, location] }));
    void get().navigate(next, { push: false });
  },

  goUp() {
    const listing = get().listing;
    const location = get().location;
    if (!listing || !location || listing.parent === null) return;
    void get().navigate({ root: location.root, path: listing.parent });
  },

  setView(view) {
    set({ view });
    savePrefs({ ...get(), view } as Prefs);
  },

  setSort(sort, order) {
    // Clicking the active column flips direction, which is what a file
    // manager's column header is expected to do.
    const nextOrder = order ?? (get().sort === sort && get().order === 'asc' ? 'desc' : 'asc');
    set({ sort, order: nextOrder });
    savePrefs({ ...get(), sort, order: nextOrder } as Prefs);
    void get().refresh();
  },

  toggleHidden() {
    const showHidden = !get().showHidden;
    set({ showHidden });
    savePrefs({ ...get(), showHidden } as Prefs);
    void get().refresh();
  },

  setDensity(density) {
    set({ density });
    savePrefs({ ...get(), density } as Prefs);
  },

  setColumns(columns) {
    const next = sanitiseColumns(columns);
    set({ columns: next });
    savePrefs({ ...get(), columns: next } as Prefs);
  },

  toggleColumn(column) {
    // Name is what identifies the row; hiding it would leave a list of sizes.
    if (column === 'name') return;
    const current = get().columns;
    const next = current.includes(column)
      ? current.filter((key) => key !== column)
      : [...ALL_COLUMNS].filter((key) => key === column || current.includes(key));
    get().setColumns(next);
  },

  moveColumn(column, before) {
    if (column === before) return;
    const rest = get().columns.filter((key) => key !== column);
    const at = before === null ? rest.length : rest.indexOf(before);
    if (at === -1) return;
    rest.splice(at, 0, column);
    get().setColumns(rest);
  },

  setColumnWidth(column, width) {
    const columnWidths = { ...get().columnWidths, [column]: Math.max(MIN_COLUMN_WIDTH, Math.round(width)) };
    set({ columnWidths });
    savePrefs({ ...get(), columnWidths } as Prefs);
  },

  resetColumns() {
    set({ columns: [...ALL_COLUMNS], columnWidths: {} });
    savePrefs({ ...get(), columns: [...ALL_COLUMNS], columnWidths: {} } as Prefs);
  },

  select(path, mode) {
    const { listing, selected, anchor } = get();
    if (!listing) return;

    if (mode === 'replace') {
      set({ selected: new Set([path]), anchor: path, cursor: path });
      return;
    }

    if (mode === 'toggle') {
      const next = new Set(selected);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      set({ selected: next, anchor: path, cursor: path });
      return;
    }

    // Range: from the anchor to here, inclusive, in display order.
    const paths = listing.entries.map((entry) => entry.path);
    const from = anchor ? paths.indexOf(anchor) : 0;
    const to = paths.indexOf(path);
    if (from === -1 || to === -1) {
      set({ selected: new Set([path]), anchor: path, cursor: path });
      return;
    }
    const [start, end] = from < to ? [from, to] : [to, from];
    set({ selected: new Set(paths.slice(start, end + 1)), cursor: path });
  },

  selectAll() {
    const listing = get().listing;
    if (!listing) return;
    set({ selected: new Set(listing.entries.map((entry) => entry.path)) });
  },

  clearSelection() {
    set({ selected: new Set<string>(), anchor: null });
  },

  setSelection(paths) {
    set({ selected: new Set(paths), anchor: paths[0] ?? null });
  },

  setCursor(path) {
    set({ cursor: path });
  },

  moveCursor(delta) {
    const { listing, cursor } = get();
    if (!listing || listing.entries.length === 0) return;
    const paths = listing.entries.map((entry) => entry.path);
    const at = cursor ? paths.indexOf(cursor) : -1;
    const next = Math.max(0, Math.min(paths.length - 1, at + delta));
    const target = paths[next];
    if (target) set({ cursor: target, selected: new Set([target]), anchor: target });
  },

  selectedEntries() {
    const { listing, selected } = get();
    if (!listing) return [];
    return listing.entries.filter((entry) => selected.has(entry.path));
  },
}));
