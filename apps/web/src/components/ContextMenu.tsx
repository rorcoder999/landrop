/**
 * The context menu from §6, in the order the spec lists it.
 *
 * The rule that shapes this file: items **disable, never hide**, with a tooltip
 * saying why. A menu whose shape changes with selection teaches nothing; a menu
 * with a greyed "Extract here — not an archive" teaches what the command needs.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DeviceInfo } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useBrowse } from '../store/browse.ts';
import { useUi } from '../store/ui.ts';
import { actions } from '../lib/actions.ts';

interface Item {
  label: string;
  shortcut?: string;
  run?: () => void;
  /** Absent when the item is available. Present text explains the refusal. */
  disabledBecause?: string;
  separatorBefore?: boolean;
}

export function ContextMenu() {
  const menu = useUi((state) => state.contextMenu);
  const close = useUi((state) => state.closeContextMenu);
  const setRenaming = useUi((state) => state.setRenaming);
  const setProperties = useUi((state) => state.setProperties);
  const setShareFor = useUi((state) => state.setShareFor);
  const clipboard = useUi((state) => state.clipboard);
  const toast = useUi((state) => state.toast);
  const me = useAuth((state) => state.me);

  const [devices, setDevices] = useState<DeviceInfo[]>([]);

  // Loaded when the menu opens, so "Send to…" can name the other devices
  // instead of offering a generic entry that might have nowhere to go.
  useEffect(() => {
    if (!menu) return;
    void api
      .devices()
      .then(setDevices)
      .catch(() => setDevices([]));
  }, [menu]);

  const listing = useBrowse((state) => state.listing);
  const location = useBrowse((state) => state.location);
  const selectedEntries = useBrowse((state) => state.selectedEntries);

  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ x: 0, y: 0 });

  // Flip the menu back inside the viewport rather than letting it clip.
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    setPosition({
      x: Math.min(menu.x, window.innerWidth - rect.width - 8),
      y: Math.min(menu.y, window.innerHeight - rect.height - 8),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const dismiss = () => close();
    window.addEventListener('mousedown', dismiss);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('mousedown', dismiss);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [menu, close]);

  if (!menu || !location || !listing) return null;

  const selection = selectedEntries();
  const target = menu.entry;
  const one = selection.length === 1 ? selection[0] : undefined;
  const readOnly = !listing.rootWritable;
  const nothing = selection.length === 0;

  const ro = readOnly ? 'This root is read-only.' : undefined;
  const needsOne = !one ? 'Select exactly one item.' : undefined;
  const needsAny = nothing ? 'Select something first.' : undefined;
  const sharingOff = me?.capabilities.sharing === false;
  const otherDevices = devices.filter((device) => !device.current && !device.revoked);

  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  const items: Item[] = [
    {
      label: 'Open',
      shortcut: 'Enter',
      disabledBecause: needsOne,
      run: one ? run(() => actions.open(one)) : undefined,
    },
    {
      label: 'Open in new tab',
      disabledBecause: needsOne ?? (one?.isDir ? 'Folders open in place.' : undefined),
      run: one ? run(() => actions.openInNewTab(one)) : undefined,
    },
    {
      label: 'Preview',
      shortcut: 'Space',
      disabledBecause: needsOne ?? (one?.isDir ? 'Folders have no preview.' : undefined),
      run: one ? run(() => actions.preview(one)) : undefined,
    },

    {
      label: 'Copy',
      shortcut: 'Ctrl+C',
      separatorBefore: true,
      disabledBecause: needsAny,
      run: run(() => actions.copy()),
    },
    {
      label: 'Cut',
      shortcut: 'Ctrl+X',
      disabledBecause: needsAny ?? ro,
      run: run(() => actions.cut()),
    },
    {
      label: 'Paste',
      shortcut: 'Ctrl+V',
      disabledBecause: !clipboard ? 'The clipboard is empty.' : ro,
      run: run(() => void actions.paste()),
    },
    {
      label: 'Paste into folder',
      disabledBecause: !clipboard
        ? 'The clipboard is empty.'
        : !one?.isDir
          ? 'Select one folder.'
          : ro,
      run:
        one?.isDir && clipboard
          ? run(() => void actions.paste({ root: location.root, path: one.path }))
          : undefined,
    },
    {
      label: 'Duplicate',
      shortcut: 'Ctrl+D',
      disabledBecause: needsAny ?? ro,
      run: run(() => void actions.duplicate()),
    },
    {
      label: 'Rename',
      shortcut: 'F2',
      disabledBecause: needsOne ?? ro,
      run: one ? run(() => setRenaming(one.path)) : undefined,
    },

    {
      label: 'Batch rename…',
      // The one command here that *wants* a multi-selection, so it is enabled
      // exactly where Rename above is not.
      disabledBecause: selection.length === 0 ? 'Select something first' : ro,
      run: selection.length > 0 ? run(() => useUi.getState().setBatchRenameOpen(true)) : undefined,
    },

    {
      label: 'Compress…',
      separatorBefore: true,
      disabledBecause: needsAny ?? ro,
      run: run(() => {
        const suggested = one ? one.name.replace(/\.[^.]+$/, '') : 'archive';
        const name = window.prompt('Archive name', suggested);
        if (name) void actions.compress(name, 'zip');
      }),
    },
    {
      label: 'Extract here',
      disabledBecause:
        needsOne ?? (one?.kind !== 'archive' ? 'Not an archive.' : undefined) ?? ro,
      run: one ? run(() => void actions.extract(one)) : undefined,
    },

    {
      label: 'Delete',
      shortcut: 'Delete',
      separatorBefore: true,
      disabledBecause: needsAny ?? ro,
      run: run(() => void actions.remove(false)),
    },
    {
      label: 'Delete permanently',
      shortcut: 'Shift+Delete',
      disabledBecause: needsAny ?? ro,
      run: run(() => {
        // §5: more than 10 items or 1 GB needs a typed confirmation.
        const bytes = selection.reduce((sum, entry) => sum + entry.size, 0);
        const heavy = selection.length > 10 || bytes > 1024 ** 3;
        if (heavy) {
          const typed = window.prompt(
            `This permanently deletes ${selection.length} item(s) and cannot be undone.\nType DELETE to confirm.`,
          );
          if (typed !== 'DELETE') {
            toast('Nothing was deleted.');
            return;
          }
        } else if (
          !window.confirm(
            `Permanently delete ${selection.length} item(s)? This cannot be undone.`,
          )
        ) {
          return;
        }
        void actions.remove(true);
      }),
    },

    {
      label: 'Download',
      separatorBefore: true,
      disabledBecause: needsAny,
      run: run(() => void actions.download()),
    },
    {
      label: 'Download as zip',
      disabledBecause: needsAny,
      run: run(() => void actions.downloadZip()),
    },
    {
      label: 'Copy path',
      disabledBecause: needsOne,
      run: one ? run(() => void actions.copyPath(one)) : undefined,
    },
    {
      label: 'Copy public link…',
      disabledBecause: needsOne ?? (sharingOff ? 'Sharing is off in landrop.config.json.' : undefined),
      run: one ? run(() => setShareFor(one)) : undefined,
    },
    {
      label:
        otherDevices.length === 1
          ? `Send to ${otherDevices[0]?.name}`
          : `Send to device (${otherDevices.length})`,
      disabledBecause:
        needsAny ??
        (otherDevices.length === 0 ? 'No other device is paired.' : undefined),
      run:
        otherDevices.length > 0
          ? run(() => {
              // A submenu is the right shape for many devices; with the handful
              // a home network has, asking is honest and costs one keystroke.
              const target =
                otherDevices.length === 1
                  ? otherDevices[0]
                  : otherDevices.find(
                      (device) =>
                        device.name ===
                        window.prompt(
                          `Send to which device?\n${otherDevices.map((d) => d.name).join('\n')}`,
                          otherDevices[0]?.name ?? '',
                        ),
                    );
              if (target) void actions.sendToDevice(target.id, target.name);
            })
          : undefined,
    },
    {
      label: 'Add to favorites',
      disabledBecause: needsOne,
      run: one ? run(() => void actions.addFavorite(one)) : undefined,
    },
    {
      label: 'Checksum',
      disabledBecause: needsOne ?? (one?.isDir ? 'Folders have no checksum.' : undefined),
      run: one ? run(() => void actions.checksum(one)) : undefined,
    },
    {
      label: 'Properties',
      shortcut: 'Ctrl+I',
      separatorBefore: true,
      disabledBecause: needsOne,
      run: one ? run(() => setProperties(one)) : undefined,
    },
  ];

  return (
    <div
      ref={ref}
      className="menu"
      style={{ left: position.x, top: position.y }}
      role="menu"
      aria-label={target ? `Actions for ${target.name}` : 'Actions'}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) => (
        <div key={item.label} style={{ display: 'contents' }}>
          {item.separatorBefore && index > 0 && <div className="menu-sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={Boolean(item.disabledBecause) || !item.run}
            title={item.disabledBecause}
            onClick={item.run}
          >
            <span>{item.label}</span>
            {item.shortcut && <span className="shortcut">{item.shortcut}</span>}
          </button>
        </div>
      ))}
    </div>
  );
}
