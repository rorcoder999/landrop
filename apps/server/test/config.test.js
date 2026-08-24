import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_HIDDEN_FILE_PATTERNS,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_PORT,
  DEFAULT_TRASH_DIR_NAME,
  ErrorCode,
} from '@landrop/shared';
import {
  CONFIG_FILENAME,
  ConfigStore,
  findConfigPath,
  loadConfig,
} from '../src/lib/config.js';
import { codeOf, makeSandbox, removeSandbox, writeFile } from './helpers/sandbox.js';

let sandbox;
let configPath;

/** A config that is valid against the sandbox laid out in beforeEach. */
function baseConfig(overrides = {}) {
  return {
    deviceName: 'Test-Laptop',
    roots: [
      { id: 'docs', label: 'Documents', path: './Documents', writable: true },
      { id: 'media', label: 'Media', path: './Media', writable: false },
    ],
    ...overrides,
  };
}

async function writeConfig(config, file = configPath) {
  await writeFile(file, JSON.stringify(config, null, 2));
  return file;
}

beforeEach(async () => {
  sandbox = await makeSandbox('landrop-config-');
  configPath = path.join(sandbox, CONFIG_FILENAME);
  await fsp.mkdir(path.join(sandbox, 'Documents'), { recursive: true });
  await fsp.mkdir(path.join(sandbox, 'Media'), { recursive: true });
});

afterEach(async () => {
  await removeSandbox(sandbox);
});

describe('loadConfig', () => {
  it('loads a valid config and applies defaults', async () => {
    await writeConfig(baseConfig());
    const config = await loadConfig(configPath);

    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.bindHost).toBe('0.0.0.0');
    expect(config.trashDirName).toBe(DEFAULT_TRASH_DIR_NAME);
    expect(config.maxUploadBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
    expect(config.thumbnails).toBe(true);
    expect(config.allowSharing).toBe(true);
    expect(config.hiddenFilePatterns).toEqual(DEFAULT_HIDDEN_FILE_PATTERNS);
    expect(config.inboxRef).toBeNull();
    expect(config.configPath).toBe(configPath);
    expect(config.configDir).toBe(sandbox);
  });

  it('resolves root paths relative to the config file and realpaths them', async () => {
    await writeConfig(baseConfig());
    const config = await loadConfig(configPath);

    const docs = config.roots.find((r) => r.id === 'docs');
    expect(docs.configuredPath).toBe('./Documents');
    expect(docs.realPath).toBe(path.join(sandbox, 'Documents'));
    expect(path.isAbsolute(docs.realPath)).toBe(true);
    expect(docs.writable).toBe(true);
    expect(config.roots.find((r) => r.id === 'media').writable).toBe(false);
  });

  it('defaults writable to false when it is omitted', async () => {
    await writeConfig({
      deviceName: 'Test-Laptop',
      roots: [{ id: 'docs', label: 'Documents', path: './Documents' }],
    });
    const config = await loadConfig(configPath);
    expect(config.roots[0].writable).toBe(false);
  });

  it('splits inbox into a Ref', async () => {
    await writeConfig(baseConfig({ inbox: 'docs/_Inbox/from phone' }));
    const config = await loadConfig(configPath);
    expect(config.inboxRef).toEqual({ root: 'docs', path: '_Inbox/from phone' });
  });

  it('reports a missing file', async () => {
    expect(await codeOf(() => loadConfig(path.join(sandbox, 'nope.json')))).toBe(
      ErrorCode.CONFIG_INVALID,
    );
  });

  it('reports malformed JSON', async () => {
    await writeFile(configPath, '{ "deviceName": ');
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });

  it('rejects unknown keys so typos are not silently ignored', async () => {
    await writeConfig(baseConfig({ thumbnail: true }));
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/unrecognized|unknown/i);
  });

  it('rejects duplicate root ids', async () => {
    await writeConfig(
      baseConfig({
        roots: [
          { id: 'docs', label: 'A', path: './Documents', writable: true },
          { id: 'docs', label: 'B', path: './Media', writable: false },
        ],
      }),
    );
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/duplicate root id/);
  });

  it('rejects a root id that is not URL-safe', async () => {
    await writeConfig(
      baseConfig({ roots: [{ id: 'my docs/', label: 'A', path: './Documents' }] }),
    );
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });

  it('rejects nested roots', async () => {
    // A writable root inside a read-only one would defeat the read-only flag.
    await fsp.mkdir(path.join(sandbox, 'Media', 'Clips'), { recursive: true });
    await writeConfig(
      baseConfig({
        roots: [
          { id: 'media', label: 'Media', path: './Media', writable: false },
          { id: 'clips', label: 'Clips', path: './Media/Clips', writable: true },
        ],
      }),
    );
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/overlap/);
  });

  it('allows roots that merely share a name prefix', async () => {
    await fsp.mkdir(path.join(sandbox, 'Documents-private'), { recursive: true });
    await writeConfig(
      baseConfig({
        roots: [
          { id: 'docs', label: 'Documents', path: './Documents', writable: true },
          { id: 'priv', label: 'Private', path: './Documents-private', writable: true },
        ],
      }),
    );
    await expect(loadConfig(configPath)).resolves.toBeDefined();
  });

  it('rejects a root path that does not exist', async () => {
    await writeConfig(baseConfig({ roots: [{ id: 'x', label: 'X', path: './nowhere' }] }));
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/does not exist/);
  });

  it('rejects a root path that is a file', async () => {
    await writeFile(path.join(sandbox, 'a-file.txt'), 'x');
    await writeConfig(baseConfig({ roots: [{ id: 'x', label: 'X', path: './a-file.txt' }] }));
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/not a directory/);
  });

  it('rejects an empty roots array', async () => {
    await writeConfig(baseConfig({ roots: [] }));
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });

  it('rejects an inbox in an unknown root', async () => {
    await writeConfig(baseConfig({ inbox: 'nope/_Inbox' }));
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/unknown root/);
  });

  it('rejects an inbox in a read-only root', async () => {
    await writeConfig(baseConfig({ inbox: 'media/_Inbox' }));
    const error = await loadConfig(configPath).catch((e) => e);
    expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
    expect(error.message).toMatch(/read-only/);
  });

  it('rejects an inbox that tries to traverse', async () => {
    await writeConfig(baseConfig({ inbox: 'docs/../../etc' }));
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });

  it('rejects a trashDirName that is a path', async () => {
    await writeConfig(baseConfig({ trashDirName: '../trash' }));
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });

  it('rejects an out-of-range port', async () => {
    await writeConfig(baseConfig({ port: 70000 }));
    expect(await codeOf(() => loadConfig(configPath))).toBe(ErrorCode.CONFIG_INVALID);
  });
});

describe('findConfigPath', () => {
  it('walks up from a nested directory', async () => {
    await writeConfig(baseConfig());
    const nested = path.join(sandbox, 'Documents', 'a', 'b');
    await fsp.mkdir(nested, { recursive: true });
    expect(findConfigPath(nested)).toBe(configPath);
  });

  it('returns null when there is nothing to find', async () => {
    // No config written in this sandbox, and no ancestor of the OS temp dir
    // is expected to hold one.
    expect(findConfigPath(sandbox)).toBeNull();
  });
});

describe('ConfigStore', () => {
  it('exposes the current config and looks up roots', async () => {
    await writeConfig(baseConfig());
    const store = await ConfigStore.open(configPath);
    try {
      expect(store.current.deviceName).toBe('Test-Laptop');
      expect(store.getRoot('docs').id).toBe('docs');
      expect(() => store.getRoot('nope')).toThrowError(/no root named/);
    } finally {
      store.close();
    }
  });

  it('emits change on a successful reload', async () => {
    await writeConfig(baseConfig());
    const store = await ConfigStore.open(configPath);
    try {
      const changed = new Promise((resolve) => store.once('change', resolve));
      await writeConfig(baseConfig({ deviceName: 'Renamed-Laptop', port: 7500 }));
      await store.reload();

      const next = await changed;
      expect(next.deviceName).toBe('Renamed-Laptop');
      expect(store.current.port).toBe(7500);
    } finally {
      store.close();
    }
  });

  it('keeps the previous config when a reload is invalid', async () => {
    await writeConfig(baseConfig());
    const store = await ConfigStore.open(configPath);
    try {
      const invalid = new Promise((resolve) => store.once('invalid', resolve));
      await writeFile(configPath, '{ not json');

      const result = await store.reload();
      const error = await invalid;

      expect(result).toBeNull();
      expect(error.code).toBe(ErrorCode.CONFIG_INVALID);
      // Still serving the good config.
      expect(store.current.deviceName).toBe('Test-Laptop');
      expect(store.current.roots).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it('does not adopt a config whose root vanished', async () => {
    await writeConfig(baseConfig());
    const store = await ConfigStore.open(configPath);
    try {
      await writeConfig(
        baseConfig({ roots: [{ id: 'gone', label: 'Gone', path: './not-there' }] }),
      );
      expect(await store.reload()).toBeNull();
      expect(store.current.roots.map((r) => r.id)).toEqual(['docs', 'media']);
    } finally {
      store.close();
    }
  });

  it('picks up an edit on its own when watching', async () => {
    await writeConfig(baseConfig());
    const store = await ConfigStore.open(configPath, { watch: true, debounceMs: 50 });
    try {
      const changed = new Promise((resolve, reject) => {
        store.once('change', resolve);
        store.once('invalid', reject);
      });
      // Give the watcher a moment to attach before touching the file.
      await new Promise((r) => setTimeout(r, 100));
      await writeConfig(baseConfig({ deviceName: 'Watched-Laptop' }));

      const next = await changed;
      expect(next.deviceName).toBe('Watched-Laptop');
    } finally {
      store.close();
    }
  });
});
