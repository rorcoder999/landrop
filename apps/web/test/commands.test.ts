/**
 * The command palette's matching and ordering.
 *
 * Pure, so it is tested here rather than through the DOM. What matters is that
 * the thing you meant is the thing at the top — a palette that needs you to
 * scroll is a menu with extra steps.
 */

import { describe, expect, it } from 'vitest';
import { buildCommands, rank, score, type Command, type CommandHandlers } from '../src/lib/commands.ts';

const noop = () => {};
const handlers: CommandHandlers = {
  go: noop,
  panel: noop,
  view: noop,
  action: noop,
  screenAvailable: true,
};

const context = {
  roots: [
    { id: 'docs', label: 'Documents', writable: true },
    { id: 'media', label: 'Media', writable: false },
  ],
  recent: [{ root: 'docs', path: 'Reports/Q1', name: 'Q1' }],
  selected: [],
  canPaste: false,
  writable: true,
};

const build = (over: Partial<typeof context> = {}) =>
  buildCommands({ ...context, ...over } as typeof context, handlers);

const titles = (commands: Command[]) => commands.map((c) => c.title);
const find = (commands: Command[], id: string) => commands.find((c) => c.id === id) as Command;

describe('score', () => {
  const command: Command = { id: 'x', title: 'Download as zip', group: 'Transfer', run: noop };

  it('matches a prefix', () => {
    expect(score('down', command)).not.toBeNull();
  });

  it('matches a subsequence, the way an editor palette does', () => {
    // Every character in order, not necessarily adjacent.
    expect(score('dlz', command)).not.toBeNull();
    expect(score('daz', command)).not.toBeNull();
  });

  it('refuses characters that are not there, or are out of order', () => {
    expect(score('zipdown', command)).toBeNull();
    expect(score('xyz', command)).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(score('DOWNLOAD', command)).not.toBeNull();
  });

  it('ranks a contiguous match above a scattered one', () => {
    const contiguous = score('zip', command) as number;
    const scattered = score('dai', command) as number;
    expect(contiguous).toBeLessThan(scattered);
  });

  it('ranks a keyword match below any title match', () => {
    const withKeyword: Command = { ...command, keywords: 'archive compress' };
    const byTitle = score('zip', withKeyword) as number;
    const byKeyword = score('archive', withKeyword) as number;
    expect(byTitle).toBeLessThan(byKeyword);
  });

  it('treats an empty query as matching everything equally', () => {
    expect(score('   ', command)).toBe(0);
  });
});

describe('what is offered', () => {
  it('offers every root and the recent folders', () => {
    const commands = build();
    expect(titles(commands)).toContain('Go to Documents');
    expect(titles(commands)).toContain('Go to Media');
    expect(find(commands, 'recent:docs:Reports/Q1').hint).toBe('docs:/Reports/Q1');
  });

  it('offers every panel', () => {
    const ids = build().map((c) => c.id);
    for (const panel of ['trash', 'sync', 'activity', 'shares', 'screen', 'settings', 'shortcuts']) {
      expect(ids).toContain(`panel:${panel}`);
    }
  });

  it('disables rather than hides, with a reason — §6', () => {
    const commands = build({ selected: [] });
    const copy = find(commands, 'file:copy');
    expect(copy).toBeDefined();
    expect(copy.disabledBecause).toBe('Select something first');
  });

  it('enables selection commands once something is selected', () => {
    const commands = build({ selected: [{ name: 'a.txt' }] as never });
    expect(find(commands, 'file:copy').disabledBecause).toBeUndefined();
    // Rename still wants exactly one.
    expect(find(commands, 'file:rename').disabledBecause).toBeUndefined();
  });

  it('wants exactly one item for rename, and says so for two', () => {
    const commands = build({ selected: [{ name: 'a' }, { name: 'b' }] as never });
    expect(find(commands, 'file:rename').disabledBecause).toBe('Select exactly one item');
    // Renaming many at once is the command that *wants* two.
    expect(find(commands, 'file:batchRename').disabledBecause).toBeUndefined();
  });

  it('refuses writes into a read-only root', () => {
    const commands = build({ writable: false });
    expect(find(commands, 'new:folder').disabledBecause).toBe('This root is read-only');
  });

  it('says the clipboard is empty rather than just grey', () => {
    expect(find(build(), 'file:paste').disabledBecause).toBe('The clipboard is empty');
  });

  it('explains a screen panel the server will not provide', () => {
    const commands = buildCommands(context as never, { ...handlers, screenAvailable: false });
    expect(find(commands, 'panel:screen').disabledBecause).toMatch(/off on the server/);
  });
});

describe('rank', () => {
  it('puts what you typed at the top', () => {
    const ranked = rank(build(), 'trash');
    expect(ranked[0]?.id).toBe('panel:trash');
  });

  it('finds a panel by what it does rather than its name', () => {
    expect(rank(build(), 'audit')[0]?.id).toBe('panel:activity');
    expect(rank(build(), 'sha256')[0]?.id).toBe('file:checksum');
  });

  it('drops everything that does not match', () => {
    expect(rank(build(), 'zzzz')).toEqual([]);
  });

  it('ranks a runnable command above an identical disabled one', () => {
    // "Copy" and "Copy path" both match; with nothing selected both are
    // disabled, but with one file selected both become runnable.
    const ranked = rank(build({ selected: [{ name: 'a' }] as never }), 'copy');
    expect(ranked[0]?.disabledBecause).toBeUndefined();
  });

  it('leads with runnable commands when nothing is typed', () => {
    const ranked = rank(build(), '');
    expect(ranked[0]?.disabledBecause).toBeUndefined();
    // And still offers everything — nothing is hidden.
    expect(ranked.length).toBe(build().length);
  });

  it('keeps each group in one block, so no heading is drawn twice', () => {
    // Sorting runnable-first across the whole list interleaved the groups and
    // the palette rendered "Panels" and "Transfer" as headings twice.
    const groups = rank(build({ selected: [{ name: 'a' }] as never }), '').map((c) => c.group);
    const blocks = groups.filter((group, index) => group !== groups[index - 1]);
    expect(blocks).toEqual([...new Set(blocks)]);
  });

  it('still puts runnable commands first inside their own group', () => {
    const ranked = rank(build(), '').filter((c) => c.group === 'File');
    const firstDisabled = ranked.findIndex((c) => c.disabledBecause);
    const lastRunnable = ranked.map((c) => Boolean(c.disabledBecause)).lastIndexOf(false);
    if (firstDisabled !== -1) expect(lastRunnable).toBeLessThan(firstDisabled);
  });
});
