/**
 * Working out what a batch rename would produce.
 *
 * Pure, and separate from the dialog, because the interesting part is not the
 * form — it is the collisions. Renaming twenty files in a loop where two of
 * them land on the same name is a data-loss bug wearing a convenience feature's
 * clothes, so the plan is computed in full and checked *before* anything runs.
 */

export interface RenameRule {
  /** Literal text to replace in the name. Empty means "leave the name alone". */
  find: string;
  replace: string;
  /** Applied to the stem, before the extension. Empty means no prefix/suffix. */
  prefix: string;
  suffix: string;
  /** When set, appends a sequence number: `name 01`, `name 02`. */
  numbering: boolean;
  numberFrom: number;
  /** Zero-padded to this width. */
  numberPad: number;
  /** Lower-case the extension, which scanners and cameras get wrong. */
  lowercaseExtension: boolean;
}

export const emptyRule: RenameRule = {
  find: '',
  replace: '',
  prefix: '',
  suffix: '',
  numbering: false,
  numberFrom: 1,
  numberPad: 2,
  lowercaseExtension: false,
};

export interface RenamePlanRow {
  path: string;
  from: string;
  to: string;
  /** True when `to` differs from `from` — only these are actually renamed. */
  changed: boolean;
  /** Set when this row cannot be applied, in words. */
  problem?: string;
}

export interface RenamePlan {
  rows: RenamePlanRow[];
  changed: number;
  problems: number;
}

/** Windows forbids these outright, and they break paths everywhere else. */
const ILLEGAL = /[\\/:*?"<>|]/;

/** Splits `report.tar.gz` into `report.tar` + `.gz`; a dotfile has no extension. */
function split(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, extension: '' };
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

/**
 * Builds the full plan for a rule.
 *
 * @param entries the files being renamed, in the order they are displayed
 * @param existing every name already in the folder, so a collision with a file
 *   that is *not* being renamed is caught too
 */
export function planRename(
  entries: Array<{ path: string; name: string }>,
  rule: RenameRule,
  existing: string[] = [],
): RenamePlan {
  /** Stems that were emptied by the rule — see the check below. */
  const emptied = new Set<string>();

  const rows: RenamePlanRow[] = entries.map((entry, index) => {
    const { stem, extension } = split(entry.name);

    let next = stem;
    if (rule.find !== '') next = next.split(rule.find).join(rule.replace);
    next = `${rule.prefix}${next}${rule.suffix}`;
    if (rule.numbering) {
      const number = String(rule.numberFrom + index).padStart(Math.max(1, rule.numberPad), '0');
      next = `${next} ${number}`;
    }

    // A rule that eats the whole stem turns `notes.txt` into `.txt` — a legal
    // name, and a hidden file nobody asked for. Flagged rather than silently
    // produced. A file that was *already* a dotfile is left alone.
    if (stem !== '' && next.trim() === '') emptied.add(entry.path);

    const tail = rule.lowercaseExtension ? extension.toLowerCase() : extension;
    return { path: entry.path, from: entry.name, to: `${next}${tail}`, changed: false };
  });

  // Names that stay put still occupy their name, so they count as taken.
  const untouched = new Set(
    entries.filter((entry, index) => rows[index]?.to === entry.name).map((entry) => entry.name),
  );
  const others = new Set(existing.filter((name) => !entries.some((entry) => entry.name === name)));
  const claimed = new Map<string, number>();

  for (const row of rows) {
    row.changed = row.to !== row.from;

    const trimmed = row.to.trim();
    if (trimmed === '' || trimmed === '.' || trimmed === '..') {
      row.problem = 'That leaves no name';
    } else if (emptied.has(row.path)) {
      row.problem = 'That leaves no name, only an extension';
    } else if (ILLEGAL.test(row.to)) {
      row.problem = 'A name cannot contain \\ / : * ? " < > |';
    } else if (row.to.length > 255) {
      row.problem = 'That name is too long';
    } else if (row.changed && (others.has(row.to) || untouched.has(row.to))) {
      row.problem = 'Something else here is already called that';
    } else {
      // Two rows landing on the same new name is the dangerous case: the
      // second rename would overwrite the first.
      const seen = claimed.get(row.to);
      if (seen !== undefined) row.problem = 'Two of these would end up with the same name';
      else claimed.set(row.to, 1);
    }
  }

  return {
    rows,
    changed: rows.filter((row) => row.changed && !row.problem).length,
    problems: rows.filter((row) => row.problem).length,
  };
}
