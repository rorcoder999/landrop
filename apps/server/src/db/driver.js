/**
 * The only file that knows which SQLite binding LANDROP uses.
 *
 * §1 specifies `better-sqlite3`. It cannot be installed on every machine —
 * recent majors ship no prebuilt binary for current Node on Windows, and
 * building from source needs a full Visual Studio C++ toolchain. `node:sqlite`
 * is built into Node, needs no compiler, and exposes the same synchronous
 * prepare/run/get/all shape, so everything above this file is unchanged either
 * way. Swapping back is an edit to `openDatabase` alone.
 *
 * The cost is the Node floor: `node:sqlite` needs 22.5+, and is only available
 * without a flag from 23.4 onward.
 */

import { DatabaseSync } from 'node:sqlite';

/**
 * `node:sqlite` binds only null, number, bigint, string and Uint8Array.
 * JavaScript booleans throw, which is easy to hit with an `isDir` flag, so
 * every parameter is normalised on the way in.
 */
function bindable(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === undefined) return null;
  return value;
}

/**
 * @param {string} file path to landrop.db, or ':memory:'
 * @returns {{
 *   exec(sql: string): void,
 *   run(sql: string, ...params: unknown[]): { changes: number | bigint },
 *   get(sql: string, ...params: unknown[]): any,
 *   all(sql: string, ...params: unknown[]): any[],
 *   transaction<T>(fn: () => T): T,
 *   close(): void,
 * }}
 */
export function openDatabase(file) {
  const db = new DatabaseSync(file);

  // WAL lets a long-running job write progress while a request reads job state.
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');

  let depth = 0;

  return {
    exec: (sql) => db.exec(sql),
    run: (sql, ...params) => db.prepare(sql).run(...params.map(bindable)),
    get: (sql, ...params) => db.prepare(sql).get(...params.map(bindable)),
    all: (sql, ...params) => db.prepare(sql).all(...params.map(bindable)),

    /** Nestable: inner calls join the outer transaction rather than failing. */
    transaction(fn) {
      if (depth > 0) return fn();
      db.exec('BEGIN');
      depth += 1;
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      } finally {
        depth -= 1;
      }
    },

    close: () => db.close(),
  };
}
