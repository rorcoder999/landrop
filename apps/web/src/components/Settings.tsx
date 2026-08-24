/**
 * Settings (§6: `Ctrl+,`).
 *
 * Two halves, and the split is the point. The top half is *yours* — theme,
 * view, density, hidden files — and every control writes straight through to
 * the same persisted prefs the toolbar uses, so there is no Apply button and
 * nothing to lose by closing the panel.
 *
 * The bottom half is the *server's*, and it is deliberately read-only. Roots,
 * upload ceiling and thumbnail support come from `landrop.config.json`, which
 * lives on the machine holding the files. A browser that could rewrite that
 * over the network would be a browser that could hand itself a new root — so
 * this panel names the file to edit instead.
 */

import { useEffect, useState } from 'react';
import type { MeResult } from '@landrop/shared';
import { formatBytes } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useBrowse, type ViewMode } from '../store/browse.ts';
import { THEMES, THEME_LABELS, useUi } from '../store/ui.ts';

const VIEWS: Array<[ViewMode, string]> = [
  ['list', 'List'],
  ['grid', 'Grid'],
  ['gallery', 'Gallery'],
];

const DENSITIES: Array<[0 | 1 | 2, string]> = [
  [0, 'Compact'],
  [1, 'Default'],
  [2, 'Roomy'],
];

export function Settings({ onClose }: { onClose(): void }) {
  const theme = useUi((state) => state.theme);
  const setTheme = useUi((state) => state.setTheme);
  const toast = useUi((state) => state.toast);

  const view = useBrowse((state) => state.view);
  const setView = useBrowse((state) => state.setView);
  const density = useBrowse((state) => state.density);
  const setDensity = useBrowse((state) => state.setDensity);
  const showHidden = useBrowse((state) => state.showHidden);
  const toggleHidden = useBrowse((state) => state.toggleHidden);
  const resetColumns = useBrowse((state) => state.resetColumns);

  const me = useAuth((state) => state.me);
  const signOut = useAuth((state) => state.signOut);
  const [server, setServer] = useState<MeResult | null>(me);

  useEffect(() => {
    void api
      .me()
      .then(setServer)
      .catch(() => setServer(null));
  }, []);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Settings</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          <section className="settings-group">
            <span className="eyebrow">This browser</span>

            <Row
              label="Theme"
              hint="Light is the default; the OS preference is not followed. Glass frosts the surfaces."
            >
              <div className="toolbar-group segmented">
                {THEMES.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="btn"
                    aria-pressed={theme === key}
                    onClick={() => setTheme(key)}
                  >
                    {THEME_LABELS[key]}
                  </button>
                ))}
              </div>
            </Row>

            <Row label="View" hint="Ctrl+1 / 2 / 3">
              <div className="toolbar-group segmented">
                {VIEWS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="btn"
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Row>

            <Row label="Tile density" hint="Grid and gallery only.">
              <div className="toolbar-group segmented">
                {DENSITIES.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="btn"
                    aria-pressed={density === key}
                    onClick={() => setDensity(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Row>

            <Row label="Hidden files" hint="Ctrl+H">
              <button
                type="button"
                className="btn"
                aria-pressed={showHidden}
                onClick={() => toggleHidden()}
              >
                {showHidden ? 'Shown' : 'Hidden'}
              </button>
            </Row>

            <Row label="List columns" hint="Widths, order and which are shown.">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  resetColumns();
                  toast('Columns reset.');
                }}
              >
                Reset
              </button>
            </Row>
          </section>

          <section className="settings-group">
            <span className="eyebrow">This server</span>

            {server ? (
              <>
                <Row label="Name">
                  <span className="mono">{server.capabilities.deviceName}</span>
                </Row>
                <Row label="Paired as">
                  <span className="mono">{server.device.name}</span>
                </Row>
                <Row label="Largest upload">
                  <span className="num">{formatBytes(server.capabilities.maxUploadBytes)}</span>
                </Row>
                <Row label="Chunk size">
                  <span className="num">{formatBytes(server.capabilities.chunkSize)}</span>
                </Row>
                <Row label="Thumbnails">
                  <span className="mono">
                    {server.capabilities.thumbnails
                      ? server.capabilities.videoThumbnails
                        ? 'images and video'
                        : 'images only'
                      : 'off'}
                  </span>
                </Row>
                <Row label="Public links">
                  <span className="mono">{server.capabilities.sharing ? 'allowed' : 'off'}</span>
                </Row>

                <div className="settings-roots">
                  <span className="eyebrow">Roots</span>
                  {server.capabilities.roots.map((root) => (
                    <div key={root.id} className="mono settings-root">
                      <span>{root.label}</span>
                      <span className="device-meta">
                        {root.id}
                        {root.writable ? '' : ' · read-only'}
                      </span>
                    </div>
                  ))}
                </div>

                <p className="device-meta" style={{ margin: 0 }}>
                  These come from landrop.config.json on {server.capabilities.deviceName}. Edit it
                  there and restart — a browser cannot change what it is allowed to reach.
                </p>
              </>
            ) : (
              <p className="mono">Reading…</p>
            )}
          </section>
        </div>

        <div className="overlay-foot">
          <button
            type="button"
            className="btn btn--danger"
            onClick={() => {
              if (!window.confirm('Sign this browser out? You will need the PIN to pair again.')) {
                return;
              }
              signOut();
            }}
          >
            Sign out
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-row">
      <div style={{ minWidth: 0 }}>
        <div>{label}</div>
        {hint && <div className="mono device-meta">{hint}</div>}
      </div>
      {children}
    </div>
  );
}
