/**
 * One command layer behind the context menu, the keyboard, the toolbar and
 * drag & drop.
 *
 * Every user-visible operation lives here exactly once, so a control and its
 * shortcut cannot drift apart, and §8's copy rule holds automatically: the
 * button says Move, the toast says Moved.
 */

import type { Entry } from '@landrop/shared';
import { ApiError, api, downloadZip, fileUrl } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { useTransfers } from '../store/transfers.ts';

const ui = () => useUi.getState();
const browse = () => useBrowse.getState();

function report(error: unknown): void {
  const message =
    error instanceof ApiError ? error.message : ((error as Error)?.message ?? 'Something failed.');
  ui().toast(message, { tone: 'error' });
}

/** Watch a job, then refresh and report in the past tense. */
async function follow(jobId: string, pastTense: string, options: { undoable?: boolean } = {}) {
  useTransfers.getState().startPolling();

  const deadline = Date.now() + 10 * 60 * 1000;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    let job;
    try {
      job = await api.job(jobId);
    } catch {
      return;
    }

    if (job.state === 'done' || job.state === 'partial') {
      await browse().refresh();
      if (job.state === 'partial') {
        ui().toast(`${pastTense} with ${job.errors.length} problem(s).`, { tone: 'error' });
      } else if (options.undoable && job.undoable) {
        ui().toast(pastTense, { undoJobId: job.id });
      } else {
        ui().toast(pastTense);
      }
      return;
    }
    if (job.state === 'failed') {
      ui().toast(job.errors[0]?.message ?? `${pastTense} failed.`, { tone: 'error' });
      await browse().refresh();
      return;
    }
    if (job.state === 'cancelled') {
      await browse().refresh();
      return;
    }
    if (Date.now() > deadline) return;
  }
}

const refsOf = (entries: Entry[], root: string) =>
  entries.map((entry) => ({ root, path: entry.path }));

export const actions = {
  /* ---------------------------------------------------------------- *
   * Navigation
   * ---------------------------------------------------------------- */

  open(entry: Entry) {
    const location = browse().location;
    if (!location) return;
    if (entry.isDir) {
      void browse().navigate({ root: location.root, path: entry.path });
      return;
    }
    actions.preview(entry);
  },

  preview(entry: Entry) {
    const { listing, location } = browse();
    if (!listing || !location) return;
    const previewable = listing.entries.filter((candidate) => !candidate.isDir);
    const index = previewable.findIndex((candidate) => candidate.path === entry.path);
    if (index === -1) return;
    ui().openPreview({ location, entries: previewable, index });
  },

  openInNewTab(entry: Entry) {
    const location = browse().location;
    if (!location || entry.isDir) return;
    // Same trap as the download below: built by hand, this carried no token
    // and opened a tab showing a 401 envelope.
    window.open(fileUrl(location.root, entry.path), '_blank');
  },

  /* ---------------------------------------------------------------- *
   * Clipboard — copy, cut, paste (§5)
   * ---------------------------------------------------------------- */

  /**
   * §9: copy on one device, paste on another. The clipboard is pushed to the
   * server so it is the *network's* clipboard, not this tab's — but it is set
   * locally first, because a cut has to grey its rows immediately and must not
   * wait on a round trip.
   */
  copy() {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;

    const paths = entries.map((entry) => entry.path);
    ui().setClipboard({ mode: 'copy', root: location.root, paths });
    void api
      .setClipboard({
        kind: 'files',
        mode: 'copy',
        items: paths.map((path) => ({ root: location.root, path })),
      })
      .catch(() => {});
    ui().toast(`Copied ${entries.length} item${entries.length === 1 ? '' : 's'}.`);
  },

  cut() {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;

    const paths = entries.map((entry) => entry.path);
    ui().setClipboard({ mode: 'cut', root: location.root, paths });
    void api
      .setClipboard({
        kind: 'files',
        mode: 'cut',
        items: paths.map((path) => ({ root: location.root, path })),
      })
      .catch(() => {});
    ui().toast(`Cut ${entries.length} item${entries.length === 1 ? '' : 's'}.`);
  },

  /** Adopt whatever the network clipboard holds, e.g. cut on the phone. */
  async adoptRemoteClipboard() {
    try {
      const remote = await api.clipboard();
      if (!remote || remote.kind !== 'files') return;
      const refs = remote.items as Array<{ root: string; path: string }>;
      if (refs.length === 0) return;
      ui().setClipboard({
        mode: remote.mode,
        root: refs[0]?.root ?? '',
        paths: refs.map((ref) => ref.path),
      });
    } catch {
      /* offline; the local clipboard stands */
    }
  },

  async sendToDevice(deviceId: string, deviceName: string) {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;
    try {
      const result = await api.send({
        toDeviceId: deviceId,
        refs: entries.map((entry) => ({ root: location.root, path: entry.path })),
      });
      ui().toast(
        result.deliveredNow
          ? `Sent to ${deviceName}.`
          : `Queued for ${deviceName} — it will arrive when that device connects.`,
      );
    } catch (error) {
      report(error);
    }
  },

  async addFavorite(entry: Entry) {
    const location = browse().location;
    if (!location) return;
    try {
      await api.addFavorite({ root: location.root, path: entry.path });
      ui().toast(`${entry.name} added to favorites.`);
      window.dispatchEvent(new CustomEvent('landrop:favorites-changed'));
    } catch (error) {
      report(error);
    }
  },

  async paste(into?: { root: string; path: string }) {
    const clipboard = ui().clipboard;
    const location = browse().location;
    if (!clipboard || !location) return;

    const dest = into ?? { root: location.root, path: location.path };
    const body = {
      src: clipboard.paths.map((path) => ({ root: clipboard.root, path })),
      dest,
      conflictPolicy: 'ask',
    };

    try {
      const job =
        clipboard.mode === 'cut' ? await api.move(body) : await api.copy(body);
      if (clipboard.mode === 'cut') ui().setClipboard(null);
      await follow(job.id, clipboard.mode === 'cut' ? 'Moved' : 'Copied', {
        undoable: clipboard.mode === 'cut',
      });
    } catch (error) {
      report(error);
    }
  },

  /* ---------------------------------------------------------------- *
   * Transfers driven by drag & drop
   * ---------------------------------------------------------------- */

  async transfer(
    paths: Array<{ root: string; path: string }>,
    dest: { root: string; path: string },
    mode: 'copy' | 'move',
  ) {
    if (paths.length === 0) return;
    try {
      const body = { src: paths, dest, conflictPolicy: 'ask' };
      const job = mode === 'move' ? await api.move(body) : await api.copy(body);
      await follow(job.id, mode === 'move' ? 'Moved' : 'Copied', { undoable: mode === 'move' });
    } catch (error) {
      report(error);
    }
  },

  /* ---------------------------------------------------------------- *
   * Creating and renaming
   * ---------------------------------------------------------------- */

  async newFolder(name: string) {
    const location = browse().location;
    if (!location) return;
    try {
      const job = await api.mkdir({ dest: location, name });
      await follow(job.id, 'Folder created');
    } catch (error) {
      report(error);
    }
  },

  async newFile(name: string) {
    const location = browse().location;
    if (!location) return;
    try {
      const job = await api.newfile({ dest: location, name });
      await follow(job.id, 'File created');
    } catch (error) {
      report(error);
    }
  },

  async rename(entry: Entry, newName: string) {
    const location = browse().location;
    if (!location || newName === entry.name || newName.trim() === '') return;
    try {
      const job = await api.rename({
        src: { root: location.root, path: entry.path },
        newName,
      });
      await follow(job.id, 'Renamed', { undoable: true });
    } catch (error) {
      report(error);
    }
  },

  async duplicate() {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;
    try {
      const job = await api.duplicate({ src: refsOf(entries, location.root) });
      await follow(job.id, 'Duplicated');
    } catch (error) {
      report(error);
    }
  },

  /* ---------------------------------------------------------------- *
   * Removing (§5: trash by default, typed confirmation for the rest)
   * ---------------------------------------------------------------- */

  async remove(permanent = false) {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;

    try {
      const job = await api.remove({
        src: refsOf(entries, location.root),
        permanent,
      });
      await follow(job.id, permanent ? 'Deleted permanently' : 'Moved to trash', {
        undoable: !permanent,
      });
    } catch (error) {
      report(error);
    }
  },

  /* ---------------------------------------------------------------- *
   * Trash
   * ---------------------------------------------------------------- */

  async restoreFromTrash(ids: string[]) {
    if (ids.length === 0) return;
    try {
      const job = await api.restoreTrash(ids);
      await follow(job.id, ids.length === 1 ? 'Restored' : `Restored ${ids.length} items`);
    } catch (error) {
      report(error);
    }
  },

  async emptyTrash() {
    try {
      const job = await api.emptyTrash();
      await follow(job.id, 'Trash emptied');
    } catch (error) {
      report(error);
    }
  },

  async undo(jobId: string) {
    try {
      const job = await api.undoJob(jobId);
      await follow(job.id, 'Undone');
    } catch (error) {
      report(error);
    }
  },

  /* ---------------------------------------------------------------- *
   * Archives, checksums, downloads
   * ---------------------------------------------------------------- */

  async compress(name: string, format: 'zip' | 'tar.gz') {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;
    try {
      const job = await api.compress({
        src: refsOf(entries, location.root),
        dest: location,
        name,
        format,
        conflictPolicy: 'rename',
      });
      await follow(job.id, 'Compressed');
    } catch (error) {
      report(error);
    }
  },

  async extract(entry: Entry) {
    const location = browse().location;
    if (!location) return;
    try {
      const job = await api.extract({
        src: { root: location.root, path: entry.path },
        dest: location,
        intoSubfolder: true,
        conflictPolicy: 'ask',
      });
      await follow(job.id, 'Extracted');
    } catch (error) {
      report(error);
    }
  },

  async checksum(entry: Entry) {
    const location = browse().location;
    if (!location) return;
    try {
      const job = await api.checksum({
        src: { root: location.root, path: entry.path },
        algo: 'sha256',
      });
      useTransfers.getState().startPolling();
      // Poll for the digest rather than the usual refresh — nothing changed on
      // disk, the answer *is* the result.
      for (let i = 0; i < 400; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        const current = await api.job(job.id);
        if (current.state === 'done') {
          const result = current.result as { hex: string } | null;
          if (result?.hex) {
            await navigator.clipboard?.writeText(result.hex).catch(() => {});
            ui().toast(`sha256 ${result.hex.slice(0, 16)}… copied.`);
          }
          return;
        }
        if (current.state === 'failed') {
          ui().toast(current.errors[0]?.message ?? 'Checksum failed.', { tone: 'error' });
          return;
        }
      }
    } catch (error) {
      report(error);
    }
  },

  async download() {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;

    // One plain file downloads directly; anything else becomes a zip.
    if (entries.length === 1 && entries[0] && !entries[0].isDir) {
      // `fileUrl`, not a hand-built string. The hand-built one left the token
      // off and every single-file download was a 401 the browser saved as a
      // file — which looks like a download right up until you open it.
      const anchor = document.createElement('a');
      anchor.href = fileUrl(location.root, entries[0].path, true);
      anchor.download = entries[0].name;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      return;
    }

    try {
      await downloadZip(
        location.root,
        entries.map((entry) => entry.path),
      );
    } catch (error) {
      report(error);
    }
  },

  async downloadZip() {
    const location = browse().location;
    const entries = browse().selectedEntries();
    if (!location || entries.length === 0) return;
    try {
      await downloadZip(
        location.root,
        entries.map((entry) => entry.path),
      );
    } catch (error) {
      report(error);
    }
  },

  async copyPath(entry: Entry) {
    const location = browse().location;
    if (!location) return;
    const text = `${location.root}:/${entry.path}`;
    try {
      await navigator.clipboard.writeText(text);
      ui().toast('Path copied.');
    } catch {
      ui().toast('Could not reach the system clipboard.', { tone: 'error' });
    }
  },
};

export type Actions = typeof actions;
