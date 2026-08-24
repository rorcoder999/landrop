import { useBrowse } from '../store/browse.ts';
import { formatBytes, formatSelection } from '@landrop/shared';

/** §6: the selection count and total size live in the status line. */
export function StatusLine() {
  const listing = useBrowse((state) => state.listing);
  const selected = useBrowse((state) => state.selected);
  const selectedEntries = useBrowse((state) => state.selectedEntries)();
  const showHidden = useBrowse((state) => state.showHidden);
  const toggleHidden = useBrowse((state) => state.toggleHidden);

  if (!listing) return <div className="status-line" />;

  const bytes = selectedEntries.reduce((sum, entry) => sum + entry.size, 0);
  const folders = listing.entries.filter((entry) => entry.isDir).length;
  const files = listing.entries.length - folders;
  const totalBytes = listing.entries.reduce((sum, entry) => sum + entry.size, 0);

  return (
    <div className="status-line">
      <span aria-live="polite">
        {selected.size > 0
          ? `${formatSelection(selected.size, bytes)} selected`
          : `${folders} folder${folders === 1 ? '' : 's'} · ${files} file${
              files === 1 ? '' : 's'
            } · ${formatBytes(totalBytes)}`}
      </span>

      <span style={{ display: 'flex', gap: 'var(--s3)', alignItems: 'center' }}>
        {listing.hiddenCount > 0 && !showHidden && (
          <button
            type="button"
            className="btn"
            onClick={toggleHidden}
            title="Toggle hidden files (Ctrl+H)"
          >
            {listing.hiddenCount} hidden
          </button>
        )}
        {!listing.rootWritable && <span>read-only</span>}
      </span>
    </div>
  );
}
