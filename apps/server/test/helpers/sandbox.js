import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Create a throwaway directory tree for a test.
 *
 * The base is realpath'd with the same resolver fsguard uses, so comparisons in
 * tests are apples to apples on macOS (/var -> /private/var) and on Windows
 * (8.3 short names in %TEMP%).
 */
export async function makeSandbox(prefix = 'landrop-test-') {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  return fs.realpathSync.native(dir);
}

export async function removeSandbox(dir) {
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5 });
}

/** Build a root object of the shape fsguard expects. */
export function rootFor(realPath, { id = 'docs', label = 'Documents', writable = true } = {}) {
  return { id, label, path: realPath, configuredPath: realPath, realPath, writable };
}

export async function writeFile(file, contents = '') {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, contents, 'utf8');
  return file;
}

/**
 * Symlinks need elevation or Developer Mode on Windows, so creation can fail.
 * Directory links use a junction there, which needs no privilege at all and
 * keeps the escaping-link tests running on a stock Windows box.
 */
export function trySymlink(target, linkPath, kind /* 'file' | 'dir' */) {
  const type = process.platform !== 'win32' ? undefined : kind === 'dir' ? 'junction' : 'file';
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch {
    return false;
  }
}

/** Run `fn` and report the LandropError code it threw, or null when it resolved. */
export async function codeOf(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err?.code ?? err?.name ?? 'UNKNOWN_THROW';
  }
}

/** Synchronous twin of {@link codeOf}. */
export function codeOfSync(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err?.code ?? err?.name ?? 'UNKNOWN_THROW';
  }
}
