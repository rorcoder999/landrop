import { useCallback, useEffect, useState } from 'react';
import type { Favorite, RecentEntry } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useBrowse } from '../store/browse.ts';
import { THEMES, THEME_LABELS, useUi, type Theme } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';
import {
  IconClock,
  IconDevice,
  IconFolder,
  IconLink,
  IconScreen,
  IconSettings,
  IconStar,
  IconSync,
  IconTheme,
  IconTrash,
} from '../lib/icons.tsx';

/**
 * Roots, favourites, recents, trash, devices.
 *
 * Roots are also drop targets: §6 says dragging onto a sidebar root moves or
 * copies there, with Alt for copy — the same modifier the pane uses.
 */
export function Sidebar({ onOpenDevices }: { onOpenDevices(): void }) {
  const roots = useBrowse((state) => state.roots);
  const location = useBrowse((state) => state.location);
  const navigate = useBrowse((state) => state.navigate);
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const toggleTheme = useUi((state) => state.toggleTheme);
  const theme = useUi((state) => state.theme);
  const nextTheme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] as Theme;
  const setSharesOpen = useUi((state) => state.setSharesOpen);
  const setTrashOpen = useUi((state) => state.setTrashOpen);
  const setSyncOpen = useUi((state) => state.setSyncOpen);
  const setActivityOpen = useUi((state) => state.setActivityOpen);
  const setScreenOpen = useUi((state) => state.setScreenOpen);
  const screenCaps = useAuth((state) => state.me?.capabilities.screen);
  const setSettingsOpen = useUi((state) => state.setSettingsOpen);
  const listing = useBrowse((state) => state.listing);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [recent, setRecent] = useState<RecentEntry[]>([]);

  const loadFavorites = useCallback(
    () =>
      api
        .favorites()
        .then(setFavorites)
        .catch(() => setFavorites([])),
    [],
  );

  useEffect(() => {
    void loadFavorites();
    const onChanged = () => void loadFavorites();
    window.addEventListener('landrop:favorites-changed', onChanged);
    return () => window.removeEventListener('landrop:favorites-changed', onChanged);
  }, [loadFavorites]);

  // Recents change whenever a file is opened, so refresh with the listing.
  useEffect(() => {
    void api
      .recent(12)
      .then(setRecent)
      .catch(() => setRecent([]));
  }, [listing]);

  return (
    <aside className="sidebar" data-open={sidebarOpen} aria-label="Places">
      <div className="brand">
        <h1>LANDROP</h1>
        <button
          type="button"
          className="btn btn--icon"
          onClick={toggleTheme}
          // Four themes now, so the button names the one it moves to rather
          // than claiming to be a two-state switch.
          aria-label={`Switch to the ${THEME_LABELS[nextTheme].toLowerCase()} theme`}
          title={`${THEME_LABELS[nextTheme]} theme`}
        >
          <IconTheme />
        </button>
      </div>

      <nav className="nav-group">
        <span className="eyebrow">Roots</span>
        {roots.map((root) => (
          <button
            key={root.id}
            type="button"
            className="nav-item"
            aria-current={location?.root === root.id && location.path === ''}
            data-drop={dropTarget === root.id}
            onClick={() => {
              void navigate({ root: root.id, path: '' });
              setSidebarOpen(false);
            }}
            onDragOver={(event) => {
              if (!root.writable) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
              setDropTarget(root.id);
            }}
            onDragLeave={() => setDropTarget(null)}
            onDrop={(event) => {
              event.preventDefault();
              setDropTarget(null);
              const raw = event.dataTransfer.getData('application/landrop-entries');
              if (!raw) return;
              const refs = JSON.parse(raw) as Array<{ root: string; path: string }>;
              void actions.transfer(
                refs,
                { root: root.id, path: '' },
                event.altKey ? 'copy' : 'move',
              );
            }}
          >
            <IconFolder />
            <span className="label">{root.label}</span>
            {/* §8: a read-only root says so, quietly. */}
            {!root.writable && (
              <span className="flag mono" title="Read-only">
                ro
              </span>
            )}
          </button>
        ))}
      </nav>

      <nav className="nav-group">
        <span className="eyebrow">Favorites</span>
        {favorites.length === 0 && (
          <span className="nav-empty">Right-click anything to add it.</span>
        )}
        {favorites.map((favorite) => (
          <button
            key={favorite.id}
            type="button"
            className="nav-item"
            aria-current={location?.root === favorite.root && location.path === favorite.path}
            data-drop={dropTarget === `fav:${favorite.id}`}
            onClick={() => {
              void navigate({ root: favorite.root, path: favorite.path });
              setSidebarOpen(false);
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('application/landrop-entries')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
              setDropTarget(`fav:${favorite.id}`);
            }}
            onDragLeave={() => setDropTarget(null)}
            onDrop={(event) => {
              event.preventDefault();
              setDropTarget(null);
              const raw = event.dataTransfer.getData('application/landrop-entries');
              if (!raw) return;
              void actions.transfer(
                JSON.parse(raw) as Array<{ root: string; path: string }>,
                { root: favorite.root, path: favorite.path },
                event.altKey ? 'copy' : 'move',
              );
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!window.confirm(`Remove ${favorite.label} from favorites?`)) return;
              void api.removeFavorite(favorite.id).then(loadFavorites);
            }}
            title="Right-click to remove"
          >
            <IconStar />
            <span className="label">{favorite.label}</span>
          </button>
        ))}
      </nav>

      <nav className="nav-group">
        <span className="eyebrow">Recent</span>
        {recent.length === 0 && <span className="nav-empty">Nothing opened yet.</span>}
        {recent.slice(0, 8).map((entry) => (
          <button
            key={`${entry.root}:${entry.path}`}
            type="button"
            className="nav-item"
            onClick={() => {
              // Jump to the folder that holds it, so it can be acted on.
              const parent = entry.isDir
                ? entry.path
                : entry.path.includes('/')
                  ? entry.path.slice(0, entry.path.lastIndexOf('/'))
                  : '';
              void navigate({ root: entry.root, path: parent }).then(() => {
                if (!entry.isDir) useBrowse.getState().setSelection([entry.path]);
              });
              setSidebarOpen(false);
            }}
            title={`${entry.root}:/${entry.path}`}
          >
            <IconClock />
            <span className="label">{entry.name}</span>
          </button>
        ))}
      </nav>

      <nav className="nav-group">
        <span className="eyebrow">Library</span>
        <button type="button" className="nav-item" onClick={() => setSharesOpen(true)}>
          <IconLink />
          <span className="label">Public links</span>
        </button>
        <button type="button" className="nav-item" onClick={() => setTrashOpen(true)}>
          <IconTrash />
          <span className="label">Trash</span>
        </button>
        <button type="button" className="nav-item" onClick={() => setSyncOpen(true)}>
          <IconSync />
          <span className="label">Sync</span>
        </button>
        <button type="button" className="nav-item" onClick={() => setActivityOpen(true)}>
          <IconClock />
          <span className="label">Activity</span>
        </button>
      </nav>

      <nav className="nav-group">
        <span className="eyebrow">Devices</span>
        {/* Only offered when the server actually allows it: the panel would
            otherwise be a button whose entire job is to explain a refusal. */}
        {screenCaps?.available && (
          <button type="button" className="nav-item" onClick={() => setScreenOpen(true)}>
            <IconScreen />
            <span className="label">Screen</span>
            {screenCaps.allowInput && (
              <span className="flag mono" title="This device may control the desktop">
                control
              </span>
            )}
          </button>
        )}
        <button type="button" className="nav-item" onClick={onOpenDevices}>
          <IconDevice />
          <span className="label">Paired devices</span>
        </button>
        <button type="button" className="nav-item" onClick={() => setSettingsOpen(true)}>
          <IconSettings />
          <span className="label">Settings</span>
          <span className="flag mono">Ctrl+,</span>
        </button>
      </nav>
    </aside>
  );
}
