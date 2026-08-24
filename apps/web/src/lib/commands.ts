/**
 * Every command the palette can run, in one list.
 *
 * The app has grown eight panels and about thirty operations, and until now the
 * only ways to reach them were hunting the sidebar, hunting the context menu,
 * or already knowing the shortcut. §6 requires the app be fully operable from
 * the keyboard; this is what makes that true in practice rather than in
 * principle, because a shortcut you cannot remember is not a shortcut.
 *
 * Pure: it takes a snapshot of the stores and returns descriptions. The palette
 * renders them and calls `run`. Keeping it separate from the component means
 * the matching can be tested without a DOM.
 */

import type { Entry, RootInfo } from '@landrop/shared';

export interface Command {
  id: string;
  /** What the palette shows. Sentence case, active voice, per §8. */
  title: string;
  /** The group heading it appears under. */
  group: 'Go' | 'File' | 'New' | 'View' | 'Panels' | 'Transfer';
  /** Extra words that should match but are not worth showing. */
  keywords?: string;
  /** Shown right-aligned — the shortcut, or where a folder lives. */
  hint?: string;
  /** Absent when the command cannot run right now, with the reason. */
  disabledBecause?: string;
  run(): void;
}

/**
 * Subsequence match, the same rule editors use: every character of the query
 * appears in order, not necessarily adjacent. "dl" finds "Download", "sync"
 * finds "Open sync".
 *
 * Returns a score — lower is better — or null for no match. Earlier and more
 * contiguous matches win, and a hit in the title beats one in the keywords.
 */
export function score(query: string, command: Command): number | null {
  const needle = query.trim().toLowerCase();
  if (needle === '') return 0;

  const title = command.title.toLowerCase();
  const direct = subsequence(needle, title);
  if (direct !== null) return direct;

  // Keywords are a fallback, and always rank below any title match.
  const extra = `${command.keywords ?? ''} ${command.group}`.toLowerCase();
  const indirect = subsequence(needle, extra);
  return indirect === null ? null : indirect + 1000;
}

/**
 * Weights, in the order they matter.
 *
 * Contiguity dominates: "zip" appearing whole at the end of "Download as zip"
 * is a far better match than d-a-i scattered across the front of it, even
 * though the scattered one starts earlier. Getting this backwards is what
 * makes a palette feel like it is arguing with you — the first version scored
 * the scattered match higher and the test caught it.
 */
const GAP_COST = 4;
const MIDWORD_COST = 3;

function subsequence(needle: string, haystack: string): number | null {
  let at = 0;
  let gaps = 0;
  let previous = -1;
  let start = -1;

  for (const character of needle) {
    const found = haystack.indexOf(character, at);
    if (found === -1) return null;
    if (start === -1) start = found;
    // A gap since the last matched character costs; adjacency is free.
    if (previous !== -1) gaps += found - previous - 1;
    previous = found;
    at = found + 1;
  }

  // Starting mid-word is worse than starting a word: "as" in "as zip" should
  // beat "as" buried inside "Download".
  const midWord = start > 0 && haystack[start - 1] !== ' ' ? MIDWORD_COST : 0;
  // Position breaks ties only — it is the smallest term by design.
  return gaps * GAP_COST + midWord + start;
}

export interface CommandContext {
  roots: RootInfo[];
  /** Folders visited recently, newest first. */
  recent: Array<{ root: string; path: string; name: string }>;
  selected: Entry[];
  /** The clipboard has something to paste. */
  canPaste: boolean;
  /** The current root accepts writes. */
  writable: boolean;
}

/** How the palette reaches the rest of the app. */
export interface CommandHandlers {
  go(root: string, path: string): void;
  panel(name: 'trash' | 'sync' | 'activity' | 'settings' | 'screen' | 'shares' | 'shortcuts'): void;
  view(mode: 'list' | 'grid' | 'gallery'): void;
  action(name: string): void;
  screenAvailable: boolean;
}

/**
 * Builds the command list for the current state.
 *
 * Commands that cannot run are *included and disabled*, with the reason —
 * §6's rule for the context menu, and it holds here for the same reason: a
 * list whose shape changes with selection teaches nothing.
 */
export function buildCommands(context: CommandContext, on: CommandHandlers): Command[] {
  const { selected } = context;
  const one = selected.length === 1;
  const any = selected.length > 0;

  const needsSelection = any ? undefined : 'Select something first';
  const needsOne = one ? undefined : 'Select exactly one item';
  const needsWritable = context.writable ? undefined : 'This root is read-only';

  const commands: Command[] = [];

  // --- Go ----------------------------------------------------------------
  for (const root of context.roots) {
    commands.push({
      id: `go:${root.id}`,
      title: `Go to ${root.label}`,
      group: 'Go',
      keywords: `root ${root.id} open navigate`,
      hint: root.writable ? undefined : 'read-only',
      run: () => on.go(root.id, ''),
    });
  }

  for (const entry of context.recent.slice(0, 8)) {
    commands.push({
      id: `recent:${entry.root}:${entry.path}`,
      title: entry.name,
      group: 'Go',
      keywords: `recent ${entry.root} ${entry.path}`,
      hint: `${entry.root}:/${entry.path}`,
      run: () => on.go(entry.root, entry.path),
    });
  }

  // --- Panels ------------------------------------------------------------
  const panels: Array<[CommandHandlers extends never ? never : Parameters<CommandHandlers['panel']>[0], string, string]> = [
    ['trash', 'Open trash', 'deleted restore bin'],
    ['sync', 'Open sync', 'pairs folders mirror'],
    ['activity', 'Open activity', 'audit log history'],
    ['shares', 'Open public links', 'share url token'],
    ['screen', 'Open screen', 'remote desktop control view'],
    ['settings', 'Open settings', 'theme preferences options'],
    ['shortcuts', 'Show keyboard shortcuts', 'keys help'],
  ];
  for (const [name, title, keywords] of panels) {
    commands.push({
      id: `panel:${name}`,
      title,
      group: 'Panels',
      keywords,
      hint: name === 'settings' ? 'Ctrl+,' : name === 'shortcuts' ? '?' : undefined,
      disabledBecause:
        name === 'screen' && !on.screenAvailable
          ? 'Screen sharing is off on the server'
          : undefined,
      run: () => on.panel(name),
    });
  }

  // --- View --------------------------------------------------------------
  const views: Array<['list' | 'grid' | 'gallery', string, string]> = [
    ['list', 'Switch to list view', 'Ctrl+1'],
    ['grid', 'Switch to grid view', 'Ctrl+2'],
    ['gallery', 'Switch to gallery view', 'Ctrl+3'],
  ];
  for (const [mode, title, hint] of views) {
    commands.push({ id: `view:${mode}`, title, group: 'View', hint, run: () => on.view(mode) });
  }
  commands.push(
    { id: 'view:hidden', title: 'Toggle hidden files', group: 'View', hint: 'Ctrl+H', run: () => on.action('hidden') },
    { id: 'view:theme', title: 'Next theme', group: 'View', keywords: 'dark light glass appearance', run: () => on.action('theme') },
  );

  // --- New ---------------------------------------------------------------
  commands.push(
    { id: 'new:folder', title: 'New folder', group: 'New', hint: 'Ctrl+N', disabledBecause: needsWritable, run: () => on.action('newFolder') },
    { id: 'new:file', title: 'New file', group: 'New', hint: 'Ctrl+Shift+N', disabledBecause: needsWritable, run: () => on.action('newFile') },
    { id: 'new:upload', title: 'Upload files', group: 'New', hint: 'Ctrl+U', disabledBecause: needsWritable, run: () => on.action('upload') },
  );

  // --- File --------------------------------------------------------------
  commands.push(
    { id: 'file:copy', title: 'Copy', group: 'File', hint: 'Ctrl+C', disabledBecause: needsSelection, run: () => on.action('copy') },
    { id: 'file:cut', title: 'Cut', group: 'File', hint: 'Ctrl+X', disabledBecause: needsSelection, run: () => on.action('cut') },
    {
      id: 'file:paste',
      title: 'Paste',
      group: 'File',
      hint: 'Ctrl+V',
      disabledBecause: context.canPaste ? needsWritable : 'The clipboard is empty',
      run: () => on.action('paste'),
    },
    { id: 'file:rename', title: 'Rename', group: 'File', hint: 'F2', disabledBecause: needsOne, run: () => on.action('rename') },
    { id: 'file:batchRename', title: 'Rename many at once', group: 'File', keywords: 'bulk batch replace number sequence', disabledBecause: any ? needsWritable : needsSelection, run: () => on.action('batchRename') },
    { id: 'file:duplicate', title: 'Duplicate', group: 'File', hint: 'Ctrl+D', disabledBecause: needsSelection, run: () => on.action('duplicate') },
    { id: 'file:trash', title: 'Move to trash', group: 'File', hint: 'Delete', disabledBecause: needsSelection, run: () => on.action('trash') },
    { id: 'file:properties', title: 'Properties', group: 'File', hint: 'Ctrl+I', disabledBecause: needsOne, run: () => on.action('properties') },
    { id: 'file:copyPath', title: 'Copy path', group: 'File', keywords: 'clipboard location', disabledBecause: needsOne, run: () => on.action('copyPath') },
    { id: 'file:checksum', title: 'Checksum', group: 'File', keywords: 'sha256 hash verify', disabledBecause: needsOne, run: () => on.action('checksum') },
    { id: 'file:favorite', title: 'Add to favorites', group: 'File', keywords: 'star bookmark', disabledBecause: needsOne, run: () => on.action('favorite') },
  );

  // --- Transfer ----------------------------------------------------------
  commands.push(
    { id: 'tx:download', title: 'Download', group: 'Transfer', disabledBecause: needsSelection, run: () => on.action('download') },
    { id: 'tx:zip', title: 'Download as zip', group: 'Transfer', keywords: 'archive compress', disabledBecause: needsSelection, run: () => on.action('downloadZip') },
    { id: 'tx:compress', title: 'Compress', group: 'Transfer', keywords: 'zip tar archive', disabledBecause: any ? needsWritable : needsSelection, run: () => on.action('compress') },
    { id: 'tx:share', title: 'Create a public link', group: 'Transfer', keywords: 'url token share', disabledBecause: needsOne, run: () => on.action('share') },
    { id: 'tx:undo', title: 'Undo the last operation', group: 'Transfer', hint: 'Ctrl+Z', run: () => on.action('undo') },
  );

  return commands;
}

/** The order groups appear in when nothing has been typed. */
const GROUP_ORDER: Command['group'][] = ['Go', 'Panels', 'File', 'New', 'Transfer', 'View'];

/** Filters and orders the list for a query. */
export function rank(commands: Command[], query: string): Command[] {
  if (query.trim() === '') {
    /*
     * Grouped first, runnable first *within* each group.
     *
     * Hoisting every runnable command to the top globally was the first
     * attempt, and it shuffled the groups into each other — the rendered list
     * showed "Panels" and "Transfer" as headings twice, because the heading is
     * drawn whenever the group changes from the previous row. Sorting by group
     * first keeps each heading to one block.
     */
    return [...commands].sort((a, b) => {
      const byGroup = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group);
      if (byGroup !== 0) return byGroup;
      return Number(Boolean(a.disabledBecause)) - Number(Boolean(b.disabledBecause));
    });
  }
  return commands
    .map((command) => ({ command, value: score(query, command) }))
    .filter((entry): entry is { command: Command; value: number } => entry.value !== null)
    .sort((a, b) => {
      // A runnable command outranks a disabled one at the same score.
      const usable = Number(Boolean(a.command.disabledBecause)) - Number(Boolean(b.command.disabledBecause));
      return usable !== 0 ? usable : a.value - b.value;
    })
    .map((entry) => entry.command);
}
