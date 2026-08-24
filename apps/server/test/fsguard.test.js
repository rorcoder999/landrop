import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@landrop/shared';
import {
  assertWritable,
  getRoot,
  inspectLink,
  isWithinRoot,
  resolveRef,
  resolveRefForWrite,
  resolveSafe,
  resolveSafeForWrite,
  resolveSafeSync,
  validateRelPath,
} from '../src/lib/fsguard.js';
import {
  codeOf,
  codeOfSync,
  makeSandbox,
  removeSandbox,
  rootFor,
  trySymlink,
  writeFile,
} from './helpers/sandbox.js';

/*
 * Built at module scope rather than in beforeAll so the symlink-capability
 * checks can decide at registration time whether to skip. On a stock Windows
 * box without Developer Mode, file symlinks cannot be created at all; directory
 * junctions can, so the escaping-link case still gets real coverage there.
 *
 *   sandbox/
 *     Documents/            <- root "docs", writable
 *       notes.txt
 *       a/b/c/d/e/deep.txt
 *       ünïcode 📁/文件.txt
 *       good-link           -> Documents/notes.txt        (stays inside)
 *       bad-link            -> sandbox/outside-secret.txt (escapes)
 *       bad-dir             -> sandbox/Documents-private  (escapes, prefix sibling)
 *       loop-a <-> loop-b                                 (cycle, POSIX only)
 *     Documents-private/    <- prefix sibling of the root, must stay unreachable
 *       secret.txt
 *     Media/                <- root "media", read-only
 *     outside-secret.txt
 */
const sandbox = await makeSandbox();

const docsPath = path.join(sandbox, 'Documents');
const privatePath = path.join(sandbox, 'Documents-private');
const mediaPath = path.join(sandbox, 'Media');

await writeFile(path.join(docsPath, 'notes.txt'), 'notes');
await writeFile(path.join(docsPath, 'a/b/c/d/e/deep.txt'), 'deep');
await writeFile(path.join(docsPath, 'ünïcode 📁/文件.txt'), 'unicode');
await writeFile(path.join(privatePath, 'secret.txt'), 'secret');
await writeFile(path.join(sandbox, 'outside-secret.txt'), 'outside');
await fsp.mkdir(mediaPath, { recursive: true });

const hasFileLinks = trySymlink(
  path.join(sandbox, 'outside-secret.txt'),
  path.join(docsPath, 'bad-link'),
  'file',
);
if (hasFileLinks) {
  trySymlink(path.join(docsPath, 'notes.txt'), path.join(docsPath, 'good-link'), 'file');
}
const hasDirLinks = trySymlink(privatePath, path.join(docsPath, 'bad-dir'), 'dir');

// A symlink cycle. Junctions require an existing target, so this is POSIX only.
let hasLoop = false;
if (process.platform !== 'win32') {
  hasLoop =
    trySymlink(path.join(docsPath, 'loop-b'), path.join(docsPath, 'loop-a'), 'file') &&
    trySymlink(path.join(docsPath, 'loop-a'), path.join(docsPath, 'loop-b'), 'file');
}

const docs = rootFor(docsPath, { id: 'docs', label: 'Documents', writable: true });
const media = rootFor(mediaPath, { id: 'media', label: 'Media', writable: false });
const config = { roots: [docs, media] };

const itFileLinks = hasFileLinks ? it : it.skip;
const itDirLinks = hasDirLinks ? it : it.skip;
const itLoop = hasLoop ? it : it.skip;

afterAll(() => removeSandbox(sandbox));

/* ================================================================== *
 * The §3 traversal matrix. Everything here must be blocked except the
 * cases explicitly marked legitimate.
 * ================================================================== */

describe('traversal matrix', () => {
  it('blocks ../../etc/passwd', async () => {
    expect(await codeOf(() => resolveSafe(docs, '../../etc/passwd'))).toBe(ErrorCode.INVALID_PATH);
  });

  it('blocks ..%2f..%2fetc and its uppercase form', async () => {
    expect(await codeOf(() => resolveSafe(docs, '..%2f..%2fetc'))).toBe(ErrorCode.INVALID_PATH);
    expect(await codeOf(() => resolveSafe(docs, '..%2F..%2Fetc'))).toBe(ErrorCode.INVALID_PATH);
  });

  it('blocks /etc/passwd', async () => {
    expect(await codeOf(() => resolveSafe(docs, '/etc/passwd'))).toBe(ErrorCode.INVALID_PATH);
  });

  it('blocks docs/../../secret', async () => {
    expect(await codeOf(() => resolveSafe(docs, 'docs/../../secret'))).toBe(
      ErrorCode.INVALID_PATH,
    );
  });

  itFileLinks('blocks a symlink pointing outside the root', async () => {
    expect(await codeOf(() => resolveSafe(docs, 'bad-link'))).toBe(ErrorCode.PATH_ESCAPE);
  });

  itDirLinks('blocks a directory link pointing outside the root', async () => {
    expect(await codeOf(() => resolveSafe(docs, 'bad-dir'))).toBe(ErrorCode.PATH_ESCAPE);
    expect(await codeOf(() => resolveSafe(docs, 'bad-dir/secret.txt'))).toBe(
      ErrorCode.PATH_ESCAPE,
    );
  });

  it('blocks a null byte', async () => {
    expect(await codeOf(() => resolveSafe(docs, 'notes.txt\u0000.png'))).toBe(
      ErrorCode.INVALID_PATH,
    );
    expect(await codeOf(() => resolveSafe(docs, '\u0000'))).toBe(ErrorCode.INVALID_PATH);
  });

  it('allows a deeply nested legitimate path', async () => {
    const safe = await resolveSafe(docs, 'a/b/c/d/e/deep.txt');
    expect(safe.rel).toBe('a/b/c/d/e/deep.txt');
    expect(isWithinRoot(docs.realPath, safe.real)).toBe(true);
    await expect(fsp.readFile(safe.real, 'utf8')).resolves.toBe('deep');
  });

  it('allows a unicode filename', async () => {
    const safe = await resolveSafe(docs, 'ünïcode 📁/文件.txt');
    expect(safe.rel).toBe('ünïcode 📁/文件.txt');
    await expect(fsp.readFile(safe.real, 'utf8')).resolves.toBe('unicode');
  });

  it('allows the root itself', async () => {
    for (const input of ['', '.', './', undefined, null]) {
      const safe = await resolveSafe(docs, input);
      expect(safe.rel).toBe('');
      expect(safe.real).toBe(docs.realPath);
    }
  });

  it('blocks a prefix sibling of the root', () => {
    // /home/r/Documents-private shares a string prefix with /home/r/Documents
    // but is not inside it. This is the check a naive startsWith() gets wrong.
    expect(isWithinRoot(docsPath, privatePath)).toBe(false);
    expect(isWithinRoot(docsPath, path.join(privatePath, 'secret.txt'))).toBe(false);
    expect(isWithinRoot(docsPath, docsPath)).toBe(true);
    expect(isWithinRoot(docsPath, path.join(docsPath, 'notes.txt'))).toBe(true);
  });
});

/* ================================================================== *
 * Syntactic rejection
 * ================================================================== */

describe('validateRelPath', () => {
  it('rejects Windows drive prefixes', () => {
    for (const input of ['C:\\Windows\\System32', 'c:/Windows', 'D:notes.txt']) {
      expect(codeOfSync(() => validateRelPath(input))).toBe(ErrorCode.INVALID_PATH);
    }
  });

  it('rejects UNC paths', () => {
    for (const input of ['\\\\server\\share\\x', '//server/share/x']) {
      expect(codeOfSync(() => validateRelPath(input))).toBe(ErrorCode.INVALID_PATH);
    }
  });

  it('treats backslash as a separator on every platform', () => {
    expect(codeOfSync(() => validateRelPath('..\\..\\etc'))).toBe(ErrorCode.INVALID_PATH);
    expect(codeOfSync(() => validateRelPath('a\\..\\..\\b'))).toBe(ErrorCode.INVALID_PATH);
    expect(validateRelPath('a\\b\\c.txt')).toBe('a/b/c.txt');
  });

  it('rejects control characters', () => {
    expect(codeOfSync(() => validateRelPath('a\u0001b'))).toBe(ErrorCode.INVALID_PATH);
    expect(codeOfSync(() => validateRelPath('a\u007fb'))).toBe(ErrorCode.INVALID_PATH);
    expect(codeOfSync(() => validateRelPath('a\nb'))).toBe(ErrorCode.INVALID_PATH);
  });

  it('rejects other percent-encoded separators', () => {
    for (const input of ['%2e%2e/x', 'a%5c..%5cb', 'x%00.png', '%c0%afetc']) {
      expect(codeOfSync(() => validateRelPath(input))).toBe(ErrorCode.INVALID_PATH);
    }
  });

  it('keeps a literal percent that is not an encoded separator', () => {
    expect(validateRelPath('50% off.txt')).toBe('50% off.txt');
    expect(validateRelPath('100%.png')).toBe('100%.png');
  });

  it('rejects a non-string path', () => {
    for (const input of [42, {}, [], true]) {
      expect(codeOfSync(() => validateRelPath(input))).toBe(ErrorCode.INVALID_PATH);
    }
  });

  it('rejects over-long paths and segments', () => {
    expect(codeOfSync(() => validateRelPath('a'.repeat(5000)))).toBe(ErrorCode.INVALID_PATH);
    expect(codeOfSync(() => validateRelPath(`ok/${'b'.repeat(300)}`))).toBe(
      ErrorCode.INVALID_PATH,
    );
  });

  it('canonicalises redundant separators and dot segments', () => {
    expect(validateRelPath('a//b/./c/')).toBe('a/b/c');
    expect(validateRelPath('./a/b')).toBe('a/b');
    expect(validateRelPath('.')).toBe('');
  });
});

/* ================================================================== *
 * Resolution behaviour
 * ================================================================== */

describe('resolveSafe', () => {
  it('resolves a path that does not exist yet, for uploads and mkdir', async () => {
    const safe = await resolveSafe(docs, 'new folder/new file.txt');
    expect(safe.real).toBe(path.join(docs.realPath, 'new folder', 'new file.txt'));
    expect(isWithinRoot(docs.realPath, safe.real)).toBe(true);
  });

  it('reports NOT_FOUND only when mustExist is set', async () => {
    await expect(resolveSafe(docs, 'nope.txt')).resolves.toBeDefined();
    expect(await codeOf(() => resolveSafe(docs, 'nope.txt', { mustExist: true }))).toBe(
      ErrorCode.NOT_FOUND,
    );
  });

  itFileLinks('follows a symlink that stays inside the root', async () => {
    const safe = await resolveSafe(docs, 'good-link');
    expect(safe.real).toBe(path.join(docs.realPath, 'notes.txt'));
    await expect(fsp.readFile(safe.real, 'utf8')).resolves.toBe('notes');
  });

  itFileLinks('keeps an escaping symlink addressable with resolveFinal: false', async () => {
    // Deleting or renaming the link itself must stay possible; only reading
    // through it is refused.
    const safe = await resolveSafe(docs, 'bad-link', { resolveFinal: false });
    expect(safe.real).toBe(path.join(docs.realPath, 'bad-link'));
    expect(isWithinRoot(docs.realPath, safe.real)).toBe(true);
  });

  itDirLinks('still blocks traversal through a link even with resolveFinal: false', async () => {
    // The parent is resolved regardless, so the escape is caught one level up.
    expect(
      await codeOf(() => resolveSafe(docs, 'bad-dir/secret.txt', { resolveFinal: false })),
    ).toBe(ErrorCode.PATH_ESCAPE);
  });

  itLoop('reports a symlink cycle as SYMLINK_LOOP', async () => {
    expect(await codeOf(() => resolveSafe(docs, 'loop-a'))).toBe(ErrorCode.SYMLINK_LOOP);
  });

  it('matches its synchronous twin', async () => {
    const asyncSafe = await resolveSafe(docs, 'a/b/c/d/e/deep.txt');
    const syncSafe = resolveSafeSync(docs, 'a/b/c/d/e/deep.txt');
    expect(syncSafe.real).toBe(asyncSafe.real);
    expect(codeOfSync(() => resolveSafeSync(docs, '../../etc/passwd'))).toBe(
      ErrorCode.INVALID_PATH,
    );
  });

  it('refuses a root that has not been resolved', async () => {
    expect(await codeOf(() => resolveSafe({ id: 'x', path: '/tmp' }, 'a.txt'))).toBe(
      ErrorCode.ROOT_NOT_FOUND,
    );
  });
});

/* ================================================================== *
 * Root lookup and write permission
 * ================================================================== */

describe('roots', () => {
  it('finds a configured root and rejects unknown ones', () => {
    expect(getRoot(config, 'docs').id).toBe('docs');
    expect(codeOfSync(() => getRoot(config, 'nope'))).toBe(ErrorCode.ROOT_NOT_FOUND);
    expect(codeOfSync(() => getRoot(config, ''))).toBe(ErrorCode.ROOT_NOT_FOUND);
    expect(codeOfSync(() => getRoot(config, undefined))).toBe(ErrorCode.ROOT_NOT_FOUND);
  });

  it('resolves a Ref', async () => {
    const safe = await resolveRef(config, { root: 'docs', path: 'notes.txt' });
    expect(safe.rootId).toBe('docs');
    await expect(fsp.readFile(safe.real, 'utf8')).resolves.toBe('notes');
  });

  it('applies the traversal rules to a Ref', async () => {
    expect(await codeOf(() => resolveRef(config, { root: 'docs', path: '../secret' }))).toBe(
      ErrorCode.INVALID_PATH,
    );
  });

  it('refuses writes to a read-only root', async () => {
    expect(codeOfSync(() => assertWritable(media))).toBe(ErrorCode.ROOT_READONLY);
    expect(await codeOf(() => resolveSafeForWrite(media, 'x.txt'))).toBe(
      ErrorCode.ROOT_READONLY,
    );
    expect(await codeOf(() => resolveRefForWrite(config, { root: 'media', path: 'x.txt' }))).toBe(
      ErrorCode.ROOT_READONLY,
    );
  });

  it('allows writes to a writable root', async () => {
    await expect(resolveSafeForWrite(docs, 'x.txt')).resolves.toBeDefined();
  });

  it('names the file and the reason when refusing a write', () => {
    try {
      assertWritable(media);
      expect.unreachable();
    } catch (err) {
      expect(err.message).toBe(
        'Media is read-only. Change it in landrop.config.json to allow writes.',
      );
      expect(err.status).toBe(403);
    }
  });
});

/* ================================================================== *
 * Listing an escaping symlink without reading it
 * ================================================================== */

describe('inspectLink', () => {
  it('reports a plain file as not a link', async () => {
    const info = await inspectLink(docs, 'notes.txt');
    expect(info).toMatchObject({ isSymlink: false, escapes: false, readable: true });
  });

  itFileLinks('lists an escaping link but marks it unreadable', async () => {
    const info = await inspectLink(docs, 'bad-link');
    expect(info.isSymlink).toBe(true);
    expect(info.escapes).toBe(true);
    expect(info.readable).toBe(false);
    // ...and reading through it is genuinely refused.
    expect(await codeOf(() => resolveSafe(docs, 'bad-link'))).toBe(ErrorCode.PATH_ESCAPE);
  });

  itFileLinks('marks a link that stays inside the root as readable', async () => {
    const info = await inspectLink(docs, 'good-link');
    expect(info).toMatchObject({ isSymlink: true, escapes: false, readable: true });
  });

  it('reports NOT_FOUND for a missing entry', async () => {
    expect(await codeOf(() => inspectLink(docs, 'missing.txt'))).toBe(ErrorCode.NOT_FOUND);
  });
});

/* ================================================================== *
 * Error shape
 * ================================================================== */

describe('errors', () => {
  it('carries an HTTP status and serialises to the API envelope', async () => {
    try {
      await resolveSafe(docs, '../../etc/passwd');
      expect.unreachable();
    } catch (err) {
      expect(err.status).toBe(400);
      expect(err.toResponse()).toMatchObject({
        ok: false,
        error: { code: ErrorCode.INVALID_PATH },
      });
    }
  });

  itDirLinks('never leaks the host path in an escape message', async () => {
    try {
      await resolveSafe(docs, 'bad-dir/secret.txt');
      expect.unreachable();
    } catch (err) {
      expect(err.status).toBe(403);
      expect(err.message).not.toContain(sandbox);
      expect(err.detail).toEqual({ root: 'docs', path: 'bad-dir/secret.txt' });
    }
  });
});
