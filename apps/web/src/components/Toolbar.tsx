import { useEffect, useRef, useState } from 'react';
import type { Entry, SearchEvent } from '@landrop/shared';
import { search } from '../api/client.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { useUpload } from '../hooks/useUpload.ts';
import { actions } from '../lib/actions.ts';
import { formatBytes } from '@landrop/shared';
import {
  EntryGlyph,
  IconBack,
  IconForward,
  IconGallery,
  IconGrid,
  IconList,
  IconMenu,
  IconSearch,
  IconUp,
  IconUpload,
} from '../lib/icons.tsx';

const TYPE_CHIPS = [
  ['any', 'Any'],
  ['dir', 'Folders'],
  ['image', 'Images'],
  ['video', 'Video'],
  ['audio', 'Audio'],
  ['text', 'Text'],
  ['archive', 'Archives'],
] as const;

export function Toolbar() {
  const listing = useBrowse((state) => state.listing);
  const location = useBrowse((state) => state.location);
  const navigate = useBrowse((state) => state.navigate);
  const goBack = useBrowse((state) => state.goBack);
  const goForward = useBrowse((state) => state.goForward);
  const goUp = useBrowse((state) => state.goUp);
  const back = useBrowse((state) => state.back);
  const forward = useBrowse((state) => state.forward);
  const view = useBrowse((state) => state.view);
  const setView = useBrowse((state) => state.setView);
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const searchOpen = useUi((state) => state.searchOpen);
  const setSearchOpen = useUi((state) => state.setSearchOpen);
  const upload = useUpload();

  const [query, setQuery] = useState('');
  const [type, setType] = useState<string>('any');
  const [everywhere, setEverywhere] = useState(false);
  const [results, setResults] = useState<Entry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [matched, setMatched] = useState(0);
  const abort = useRef<AbortController | null>(null);

  // §6: debounced 200ms, streaming, with a live count and a cancel button.
  useEffect(() => {
    abort.current?.abort();
    if (!searchOpen || query.trim().length === 0 || !location) {
      setResults([]);
      setScanning(false);
      setMatched(0);
      return;
    }

    const timer = setTimeout(() => {
      const controller = new AbortController();
      abort.current = controller;
      setResults([]);
      setMatched(0);
      setScanning(true);

      const roots = everywhere
        ? useBrowse.getState().roots.map((root) => root.id)
        : [location.root];

      void (async () => {
        try {
          for (const root of roots) {
            await search(
              {
                root,
                path: everywhere ? '' : location.path,
                q: query.trim(),
                type,
                limit: 500,
              },
              (event: SearchEvent) => {
                if (event.type === 'result') {
                  setResults((current) => [...current, event.entry]);
                  setMatched((count) => count + 1);
                }
              },
              controller.signal,
            );
          }
        } catch {
          /* aborted or offline; the count simply stops */
        } finally {
          if (!controller.signal.aborted) setScanning(false);
        }
      })();
    }, 200);

    return () => clearTimeout(timer);
  }, [query, type, everywhere, searchOpen, location]);

  const crumbs = listing?.breadcrumbs ?? [];

  return (
    <>
      <div className="toolbar" data-search={searchOpen}>
        {/* The sidebar is a slide-over below 860px, so it needs a way in. */}
        <button
          type="button"
          className="btn btn--icon narrow-only"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open the sidebar"
        >
          <IconMenu />
        </button>

        <div className="toolbar-group">
          <button
            type="button"
            className="btn btn--icon"
            onClick={goBack}
            disabled={back.length === 0}
            aria-label="Back"
            title="Back (Alt+←)"
          >
            <IconBack />
          </button>
          <button
            type="button"
            className="btn btn--icon"
            onClick={goForward}
            disabled={forward.length === 0}
            aria-label="Forward"
            title="Forward (Alt+→)"
          >
            <IconForward />
          </button>
          <button
            type="button"
            className="btn btn--icon"
            onClick={goUp}
            disabled={!listing || listing.parent === null}
            aria-label="Up a level"
            title="Up a level (Backspace)"
          >
            <IconUp />
          </button>
        </div>

        {/*
          * At phone widths the always-open search field costs an entire row of
          * a 375px screen. Here it is a button, and the field appears when it
          * is actually wanted.
          */}
        <button
          type="button"
          className="btn btn--icon search-toggle"
          aria-label="Search this folder"
          aria-expanded={searchOpen}
          onClick={() => {
            const next = !searchOpen;
            setSearchOpen(next);
            if (next) {
              requestAnimationFrame(() =>
                document.querySelector<HTMLInputElement>('#landrop-search')?.focus(),
              );
            }
          }}
        >
          <IconSearch />
        </button>

        <nav className="crumbs" aria-label="Breadcrumb">
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} style={{ display: 'contents' }}>
              {index > 0 && <span className="crumb-sep">/</span>}
              <button
                type="button"
                className="crumb"
                onClick={() =>
                  location && void navigate({ root: location.root, path: crumb.path })
                }
                aria-current={index === crumbs.length - 1 ? 'page' : undefined}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </nav>

        <label className="field search-box">
          <IconSearch />
          <input
            id="landrop-search"
            type="search"
            placeholder="Search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            aria-label="Search this folder"
          />
        </label>

        <div className="toolbar-group">
          <button
            type="button"
            className="btn btn--icon"
            aria-pressed={view === 'list'}
            onClick={() => setView('list')}
            title="List (Ctrl+1)"
            aria-label="List view"
          >
            <IconList />
          </button>
          <button
            type="button"
            className="btn btn--icon"
            aria-pressed={view === 'grid'}
            onClick={() => setView('grid')}
            title="Grid (Ctrl+2)"
            aria-label="Grid view"
          >
            <IconGrid />
          </button>
          <button
            type="button"
            className="btn btn--icon"
            aria-pressed={view === 'gallery'}
            onClick={() => setView('gallery')}
            title="Gallery (Ctrl+3)"
            aria-label="Gallery view"
          >
            <IconGallery />
          </button>
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => document.querySelector<HTMLInputElement>('#landrop-file-input')?.click()}
          title="Upload (Ctrl+U)"
        >
          <IconUpload /> Upload
        </button>

        <button
          type="button"
          className="btn"
          onClick={() => document.querySelector<HTMLInputElement>('#landrop-folder-input')?.click()}
          title="Upload a whole folder"
        >
          Folder
        </button>

        <input
          id="landrop-file-input"
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []).map((file) => ({
              file,
              relativePath: '',
            }));
            void upload(files);
            event.target.value = '';
          }}
        />

        {/* §6: folder picker. `webkitDirectory` is the only way to get one, and
            it hands back each file's path inside the chosen folder. */}
        <input
          id="landrop-folder-input"
          type="file"
          multiple
          hidden
          // @ts-expect-error - non-standard, but universally supported
          webkitdirectory=""
          directory=""
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []).map((file) => {
              const relative = (file as File & { webkitRelativePath?: string })
                .webkitRelativePath;
              // Strip the filename: what we want is the folder it sits in.
              const folder =
                relative && relative.includes('/')
                  ? relative.slice(0, relative.lastIndexOf('/'))
                  : '';
              return { file, relativePath: folder };
            });
            void upload(files);
            event.target.value = '';
          }}
        />
      </div>

      {searchOpen && query.trim().length > 0 && (
        <div className="search-results" role="region" aria-label="Search results">
          <div className="search-meta">
            <span aria-live="polite">
              {matched} match{matched === 1 ? '' : 'es'}
              {scanning ? ' · searching…' : ''}
            </span>
            {TYPE_CHIPS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="chip"
                aria-pressed={type === value}
                onClick={() => setType(value)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className="chip"
              aria-pressed={everywhere}
              onClick={() => setEverywhere((current) => !current)}
            >
              All roots
            </button>
            {scanning && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  abort.current?.abort();
                  setScanning(false);
                }}
              >
                Cancel
              </button>
            )}
            <button type="button" className="btn" onClick={() => setSearchOpen(false)}>
              Close
            </button>
          </div>

          {!scanning && results.length === 0 && (
            <div style={{ padding: '16px', color: 'var(--ink-muted)' }}>
              No matches for &ldquo;{query.trim()}&rdquo; in{' '}
              {everywhere ? 'any root' : (listing?.breadcrumbs[0]?.name ?? 'this folder')}.
              {!everywhere && (
                <>
                  {' '}
                  <button type="button" className="btn" onClick={() => setEverywhere(true)}>
                    Search all roots
                  </button>
                </>
              )}
            </div>
          )}

          {results.map((entry) => (
            <button
              key={`${entry.path}`}
              type="button"
              className="search-row"
              onClick={() => {
                if (!location) return;
                if (entry.isDir) {
                  void navigate({ root: location.root, path: entry.path });
                } else {
                  const parent = entry.path.includes('/')
                    ? entry.path.slice(0, entry.path.lastIndexOf('/'))
                    : '';
                  void navigate({ root: location.root, path: parent }).then(() => {
                    useBrowse.getState().setSelection([entry.path]);
                    actions.preview(entry);
                  });
                }
                setSearchOpen(false);
              }}
            >
              <EntryGlyph kind={entry.kind} isDir={entry.isDir} />
              <span>{entry.name}</span>
              {!entry.isDir && <span className="mono">{formatBytes(entry.size)}</span>}
              <span className="where">{entry.path}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
