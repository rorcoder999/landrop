import { duplicate, makeTransfer, movePairs } from './transfer.js';
import {
  checksum,
  makeDelete,
  makeEmptyTrash,
  makeRestore,
  mkdir,
  newfile,
  rename,
} from './basic.js';
import { compress, extract } from './archive.js';
import { makeSync } from './sync.js';

/**
 * The kind -> implementation table the engine dispatches through.
 * @param {object} deps
 * @param {ReturnType<import('../../db/repos.js').createTrashRepo>} deps.trashRepo
 * @param {ReturnType<import('../../db/repos.js').createSyncRepo>} [deps.syncRepo]
 */
export function createOperations({ trashRepo, syncRepo }) {
  return {
    copy: makeTransfer('copy'),
    move: makeTransfer('move'),
    duplicate,
    rename,
    mkdir,
    newfile,
    delete: makeDelete({ trashRepo }),
    compress,
    extract,
    checksum,
    restore: makeRestore({ trashRepo }),
    trash_empty: makeEmptyTrash({ trashRepo }),
    ...(syncRepo ? { sync: makeSync({ syncRepo }) } : {}),
    /** Internal, reachable only through undo. */
    move_pairs: movePairs,
  };
}
