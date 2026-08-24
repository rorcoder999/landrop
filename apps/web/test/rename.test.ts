/**
 * Batch rename planning.
 *
 * The collision cases are the point. Renaming in a loop where two files land on
 * the same name silently destroys one of them, so the plan has to refuse before
 * anything runs — these tests are the guard on that.
 */

import { describe, expect, it } from 'vitest';
import { emptyRule, planRename, type RenameRule } from '../src/lib/rename.ts';

const files = (...names: string[]) => names.map((name) => ({ path: name, name }));
const rule = (over: Partial<RenameRule> = {}): RenameRule => ({ ...emptyRule, ...over });
const names = (plan: ReturnType<typeof planRename>) => plan.rows.map((row) => row.to);

describe('what it produces', () => {
  it('leaves everything alone with an empty rule', () => {
    const plan = planRename(files('a.txt', 'b.txt'), rule());
    expect(names(plan)).toEqual(['a.txt', 'b.txt']);
    expect(plan.changed).toBe(0);
  });

  it('replaces text in the stem only, never the extension', () => {
    const plan = planRename(files('draft-one.txt', 'draft-two.txt'), rule({ find: 'draft', replace: 'final' }));
    expect(names(plan)).toEqual(['final-one.txt', 'final-two.txt']);
  });

  it('does not let a replacement eat the extension', () => {
    // "txt" appears in the extension too; only the stem is rewritten.
    const plan = planRename(files('txt-notes.txt'), rule({ find: 'txt', replace: 'doc' }));
    expect(names(plan)).toEqual(['doc-notes.txt']);
  });

  it('adds a prefix and a suffix around the stem', () => {
    const plan = planRename(files('photo.jpg'), rule({ prefix: '2026-', suffix: '-final' }));
    expect(names(plan)).toEqual(['2026-photo-final.jpg']);
  });

  it('numbers in display order, padded', () => {
    const plan = planRename(
      files('a.jpg', 'b.jpg', 'c.jpg'),
      rule({ prefix: 'Trip', find: 'a', replace: 'a', numbering: true, numberFrom: 9, numberPad: 3 }),
    );
    expect(names(plan)).toEqual(['Tripa 009.jpg', 'Tripb 010.jpg', 'Tripc 011.jpg']);
  });

  it('lower-cases a shouting extension when asked', () => {
    const plan = planRename(files('IMG_1.JPG'), rule({ lowercaseExtension: true }));
    expect(names(plan)).toEqual(['IMG_1.jpg']);
  });

  it('treats a dotfile as all name and no extension', () => {
    const plan = planRename(files('.gitignore'), rule({ prefix: 'x' }));
    expect(names(plan)).toEqual(['x.gitignore']);
  });

  it('keeps only the last extension of a double one', () => {
    const plan = planRename(files('backup.tar.gz'), rule({ prefix: 'old-' }));
    expect(names(plan)).toEqual(['old-backup.tar.gz']);
  });
});

describe('what it refuses', () => {
  it('catches two files landing on the same name', () => {
    // Both stems collapse to "b", so the second rename would overwrite the
    // first. This is the case that loses data if it is not caught.
    const clash = planRename(files('aab.txt', 'ab.txt'), rule({ find: 'a', replace: '' }));
    expect(clash.rows.map((row) => row.to)).toEqual(['b.txt', 'b.txt']);
    expect(clash.rows.some((row) => row.problem?.includes('same name'))).toBe(true);
  });

  it('leaves a rule with no collisions alone', () => {
    const plan = planRename(files('a-1.txt', 'a-2.txt'), rule({ find: '-1', replace: '' }));
    expect(plan.problems).toBe(0);
  });

  it('catches a rename onto a file that keeps its own name', () => {
    // "a1.txt" becomes "b1.txt", which "b1.txt" is still using.
    const clash = planRename(files('a1.txt', 'b1.txt'), rule({ find: 'a1', replace: 'b1' }));
    expect(clash.rows[0]?.problem).toMatch(/already called that/);
  });

  it('catches a collision with a file that is not being renamed', () => {
    const plan = planRename(files('draft.txt'), rule({ find: 'draft', replace: 'final' }), [
      'draft.txt',
      'final.txt',
    ]);
    expect(plan.rows[0]?.problem).toMatch(/already called that/);
  });

  it('allows a file to keep its own name', () => {
    // Its name is "taken" by itself, which is not a collision.
    const plan = planRename(files('a.txt', 'b.txt'), rule({ find: 'b', replace: 'b' }), ['a.txt', 'b.txt']);
    expect(plan.problems).toBe(0);
  });

  it('refuses a rule that empties the name entirely', () => {
    const plan = planRename(files('a'), rule({ find: 'a', replace: '' }));
    expect(plan.rows[0]?.problem).toMatch(/no name/);
  });

  it('refuses a rule that would silently create a hidden dotfile', () => {
    // "notes.txt" -> ".txt" is a legal name and almost never what was meant.
    const plan = planRename(files('notes.txt'), rule({ find: 'notes', replace: '' }));
    expect(plan.rows[0]?.to).toBe('.txt');
    expect(plan.rows[0]?.problem).toMatch(/only an extension/);
  });

  it('leaves a file that was already a dotfile alone', () => {
    const plan = planRename(files('.gitignore'), rule({ prefix: 'x' }));
    expect(plan.rows[0]?.problem).toBeUndefined();
  });

  it('refuses path separators and the other reserved characters', () => {
    for (const bad of ['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
      const plan = planRename(files('a.txt'), rule({ prefix: bad }));
      expect(plan.rows[0]?.problem, `expected ${bad} to be refused`).toMatch(/cannot contain/);
    }
  });

  it('refuses a name longer than the filesystem allows', () => {
    const plan = planRename(files('a.txt'), rule({ prefix: 'x'.repeat(300) }));
    expect(plan.rows[0]?.problem).toMatch(/too long/);
  });

  it('counts only real changes as changed', () => {
    const plan = planRename(files('a.txt', 'b.txt'), rule({ find: 'a', replace: 'z' }));
    expect(plan.changed).toBe(1);
    expect(plan.rows[1]?.changed).toBe(false);
  });
});
