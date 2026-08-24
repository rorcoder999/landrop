import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import archiver from 'archiver';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { ErrorCode } from '@landrop/shared';
import { safeEntryTarget } from '../src/jobs/operations/archive.js';
import { runOp, startTestServer } from './helpers/server.js';

let server;
const read = (rel) => fsp.readFile(path.join(server.docs, rel), 'utf8');
const there = async (rel) =>
  fsp
    .access(path.join(server.docs, rel))
    .then(() => true)
    .catch(() => false);

beforeEach(async () => {
  server = await startTestServer();
});
afterEach(() => server.close());

/**
 * Build a zip, then rewrite entry names in the raw bytes.
 *
 * archiver refuses to write `../` into an entry name — which is good of it, and
 * useless for testing the extractor. So the archive is written with a harmless
 * placeholder prefix and the bytes are patched afterwards. The replacement is
 * the same length as the placeholder, so every local-header and central-
 * directory offset in the file stays valid and the result is a genuine,
 * readable, hostile zip.
 */
async function writeZip(file, entries, renames = {}) {
  const archive = archiver('zip', { zlib: { level: 0 } });
  const out = createWriteStream(file);
  const closed = once(out, 'close');
  archive.pipe(out);
  for (const [name, content] of Object.entries(entries)) {
    archive.append(content, { name });
  }
  await archive.finalize();
  await closed;

  if (Object.keys(renames).length === 0) return;
  let bytes = await fsp.readFile(file);
  for (const [placeholder, real] of Object.entries(renames)) {
    if (placeholder.length !== real.length) {
      throw new Error(`patch must preserve length: "${placeholder}" vs "${real}"`);
    }
    // Buffer has no global replace; walk every occurrence.
    let at = bytes.indexOf(placeholder, 0, 'latin1');
    while (at !== -1) {
      bytes.write(real, at, 'latin1');
      at = bytes.indexOf(placeholder, at + placeholder.length, 'latin1');
    }
  }
  await fsp.writeFile(file, bytes);
}

describe('compress', () => {
  it('writes a zip and reports it as the job result', async () => {
    const { job } = await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: '' },
      name: 'bundle',
      format: 'zip',
    });
    expect(job.state).toBe('done');
    expect(job.result).toMatchObject({ root: 'docs', path: 'bundle.zip', format: 'zip' });
    expect(job.result.size).toBeGreaterThan(0);
    expect(await there('bundle.zip')).toBe(true);
  });

  it('writes a tar.gz', async () => {
    const { job } = await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      name: 'notes',
      format: 'tar.gz',
    });
    expect(job.state).toBe('done');
    expect(await there('notes.tar.gz')).toBe(true);
  });

  it('does not double the extension when the name already has one', async () => {
    const { job } = await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      name: 'already.zip',
      format: 'zip',
    });
    expect(job.result.name).toBe('already.zip');
    expect(await there('already.zip.zip')).toBe(false);
  });

  it('applies the conflict policy to the archive name', async () => {
    await fsp.writeFile(path.join(server.docs, 'bundle.zip'), 'not really a zip');
    const { job } = await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      name: 'bundle',
      format: 'zip',
      conflictPolicy: 'rename',
    });
    expect(job.result.name).toBe('bundle (2).zip');
    expect(await read('bundle.zip')).toBe('not really a zip');
  });

  it('refuses to write an archive into a read-only root', async () => {
    const { job } = await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'media', path: '' },
      name: 'nope',
      format: 'zip',
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ROOT_READONLY);
  });
});

describe('extract', () => {
  it('round-trips a compressed folder', async () => {
    await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: '' },
      name: 'bundle',
      format: 'zip',
    });

    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'bundle.zip' },
      dest: { root: 'docs', path: 'Pictures' },
      intoSubfolder: true,
    });
    expect(job.state).toBe('done');
    expect(await read('Pictures/bundle/Sub/deep.txt')).toBe('deep');
    expect(await read('Pictures/bundle/Sub/nested/leaf.txt')).toBe('leaf');
  });

  it('extracts in place when intoSubfolder is false', async () => {
    await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      name: 'single',
      format: 'zip',
    });

    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'single.zip' },
      dest: { root: 'docs', path: 'Pictures' },
      intoSubfolder: false,
    });
    expect(job.state).toBe('done');
    expect(await read('Pictures/notes.txt')).toBe('hello landrop');
  });

  it('round-trips a tar.gz', async () => {
    await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'Sub' }],
      dest: { root: 'docs', path: '' },
      name: 'tarred',
      format: 'tar.gz',
    });

    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'tarred.tar.gz' },
      dest: { root: 'docs', path: 'Pictures' },
      intoSubfolder: true,
    });
    expect(job.state).toBe('done');
    expect(await read('Pictures/tarred/Sub/deep.txt')).toBe('deep');
  });

  it('rejects an unsupported format', async () => {
    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'notes.txt' },
      dest: { root: 'docs', path: 'Pictures' },
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.UNSUPPORTED_ARCHIVE);
  });

  it('refuses to extract into a read-only root', async () => {
    await runOp(server, 'compress', {
      src: [{ root: 'docs', path: 'notes.txt' }],
      dest: { root: 'docs', path: '' },
      name: 'x',
      format: 'zip',
    });
    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'x.zip' },
      dest: { root: 'media', path: '' },
    });
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ROOT_READONLY);
  });
});

describe('extract — zip slip', () => {
  it('refuses an archive whose entry climbs out of the destination', async () => {
    // The classic attack: an archive whose entry name is a traversal.
    await writeZip(
      path.join(server.docs, 'evil.zip'),
      { 'harmless.txt': 'fine', 'xx/yy/escaped.txt': 'PWNED' },
      { 'xx/yy/': '../../' },
    );

    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'evil.zip' },
      dest: { root: 'docs', path: 'Pictures' },
      intoSubfolder: true,
    });

    // node-stream-zip screens entry names when the archive is opened, so the
    // whole archive is refused rather than the single entry. Either layer is
    // acceptable; what matters is that nothing lands outside.
    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ARCHIVE_ESCAPE);

    await expect(fsp.access(path.join(server.sandbox, 'escaped.txt'))).rejects.toBeTruthy();
    await expect(fsp.access(path.join(server.docs, 'escaped.txt'))).rejects.toBeTruthy();
    expect(await there('Pictures/escaped.txt')).toBe(false);
  });

  it('refuses an archive with a Windows drive prefix in an entry', async () => {
    await writeZip(
      path.join(server.docs, 'abs.zip'),
      { 'ok.txt': 'fine', 'xxxevil.txt': 'PWNED' },
      { xxx: 'C:\\' },
    );

    const { job } = await runOp(server, 'extract', {
      src: { root: 'docs', path: 'abs.zip' },
      dest: { root: 'docs', path: 'Pictures' },
    });

    expect(job.state).toBe('failed');
    expect(job.errors[0].code).toBe(ErrorCode.ARCHIVE_ESCAPE);
    expect(await there('Pictures/abs/evil.txt')).toBe(false);
  });

  it('rejects hostile entry names in our own guard, independent of the library', async () => {
    // The zip reader shadows this check for zips, but tar goes through it
    // directly, so it is tested on its own terms.
    const root = server.store.getRoot('docs');

    for (const hostile of [
      '../../escaped.txt',
      '..\\..\\escaped.txt',
      '/etc/passwd',
      'C:\\Windows\\System32\\evil.dll',
      '\\\\server\\share\\evil',
      'a/../../../b.txt',
      '',
    ]) {
      await expect(
        safeEntryTarget(root, 'Pictures', hostile),
        hostile,
      ).rejects.toMatchObject({ code: ErrorCode.ARCHIVE_ESCAPE });
    }

    // ...and an ordinary nested name resolves inside the destination.
    const ok = await safeEntryTarget(root, 'Pictures', 'sub/dir/file.txt');
    expect(ok.rel).toBe('Pictures/sub/dir/file.txt');
    expect(ok.real.startsWith(path.join(server.docs, 'Pictures'))).toBe(true);
  });
});
