import { useCallback } from 'react';
import { uploadFile } from '../api/uploads.ts';
import { useBrowse } from '../store/browse.ts';
import { useTransfers } from '../store/transfers.ts';
import { useUi } from '../store/ui.ts';

/**
 * Starting an upload and wiring it to a strip on the bay.
 *
 * Folder drops arrive with a relative path; each file is uploaded into
 * `<current>/<relative>`, which the server creates on demand as part of
 * resolving the destination.
 */
export function useUpload() {
  const location = useBrowse((state) => state.location);
  const refresh = useBrowse((state) => state.refresh);

  return useCallback(
    async (files: Array<{ file: File; relativePath: string }>) => {
      if (!location || files.length === 0) return;
      const transfers = useTransfers.getState();
      const ui = useUi.getState();

      for (const { file, relativePath } of files) {
        const id = `upload:${crypto.randomUUID()}`;
        const destPath = relativePath
          ? location.path
            ? `${location.path}/${relativePath}`
            : relativePath
          : location.path;

        transfers.addUpload({
          id,
          kind: 'upload',
          state: 'running',
          from: file.name,
          to: destPath || '/',
          movedBytes: 0,
          totalBytes: file.size,
          doneItems: 0,
          totalItems: 1,
          bytesPerSec: 0,
          etaSeconds: null,
          errors: [],
          conflict: null,
          undoable: false,
          startedAt: Date.now(),
          finishedAt: null,
        });

        let lastAt = Date.now();
        let lastBytes = 0;

        const handle = await uploadFile(
          file,
          { root: location.root, path: destPath },
          {
            onProgress(sent, total) {
              const now = Date.now();
              const elapsed = (now - lastAt) / 1000;
              // Smooth enough to read without lying about the instant rate.
              const rate = elapsed > 0.25 ? (sent - lastBytes) / elapsed : undefined;
              if (rate !== undefined) {
                lastAt = now;
                lastBytes = sent;
              }
              transfers.updateUpload(id, {
                movedBytes: sent,
                totalBytes: total,
                ...(rate !== undefined
                  ? {
                      bytesPerSec: Math.round(rate),
                      etaSeconds: rate > 0 ? Math.round((total - sent) / rate) : null,
                    }
                  : {}),
              });
            },
            onDone() {
              transfers.updateUpload(id, {
                state: 'done',
                movedBytes: file.size,
                doneItems: 1,
                finishedAt: Date.now(),
              });
              void refresh();
            },
            onError(error) {
              transfers.updateUpload(id, {
                state: 'failed',
                finishedAt: Date.now(),
                errors: [{ path: file.name, message: error.message }],
              });
              ui.toast(`${file.name}: ${error.message}`, { tone: 'error' });
            },
          },
        );

        transfers.updateUpload(id, { handle });
      }
    },
    [location, refresh],
  );
}
