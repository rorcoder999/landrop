import { useEffect, useState } from 'react';
import { ApiError, api, setUnauthorizedHandler } from './api/client.ts';
import { useAuth } from './store/auth.ts';
import { useBrowse } from './store/browse.ts';
import { useTransfers } from './store/transfers.ts';
import { useUi } from './store/ui.ts';
import { actions } from './lib/actions.ts';
import { useKeyboard } from './hooks/useKeyboard.ts';
import { useConnection } from './hooks/useConnection.ts';
import { usePasteUpload } from './hooks/usePasteUpload.ts';
import { useRealtime } from './hooks/useRealtime.ts';
import { Pairing } from './components/Pairing.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { Toolbar } from './components/Toolbar.tsx';
import { FilePane } from './components/FilePane.tsx';
import { StatusLine } from './components/StatusLine.tsx';
import { TransferBay } from './components/TransferBay.tsx';
import { ContextMenu } from './components/ContextMenu.tsx';
import { Preview } from './components/Preview.tsx';
import { ShortcutSheet } from './components/ShortcutSheet.tsx';
import { Properties } from './components/Properties.tsx';
import { Devices } from './components/Devices.tsx';
import { ShareDialog, SharesList } from './components/Shares.tsx';
import { Trash } from './components/Trash.tsx';
import { Sync } from './components/Sync.tsx';
import { Activity } from './components/Activity.tsx';
import { RemoteScreen } from './components/RemoteScreen.tsx';
import { Settings } from './components/Settings.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { BatchRename } from './components/BatchRename.tsx';
import { Toasts } from './components/Toasts.tsx';

export function App() {
  const token = useAuth((state) => state.token);
  const checked = useAuth((state) => state.checked);
  const signOut = useAuth((state) => state.signOut);
  const setMe = useAuth((state) => state.setMe);
  const setChecked = useAuth((state) => state.setChecked);
  const deviceName = useConnection();

  // A stored token can be stale — revoked, or from a rebuilt database. Verify
  // it once before showing the app, rather than letting every panel 401.
  useEffect(() => {
    setUnauthorizedHandler(() => signOut());
    if (!token) {
      setChecked(true);
      return () => setUnauthorizedHandler(null);
    }
    void api
      .me()
      .then((me) => {
        setMe(me);
        setChecked(true);
      })
      .catch((error) => {
        if (error instanceof ApiError && error.status === 401) signOut();
        setChecked(true);
      });
    return () => setUnauthorizedHandler(null);
  }, [token, signOut, setMe, setChecked]);

  if (!checked) return <div className="pair-screen" aria-busy="true" />;
  if (!token) return <Pairing serverName={deviceName} />;
  return <Workspace deviceName={deviceName} />;
}

function Workspace({ deviceName }: { deviceName: string | null }) {
  const loadRoots = useBrowse((state) => state.loadRoots);
  const stopPolling = useTransfers((state) => state.stopPolling);
  const sidebarOpen = useUi((state) => state.sidebarOpen);
  const setSidebarOpen = useUi((state) => state.setSidebarOpen);
  const connected = useUi((state) => state.connected);
  const retryCount = useUi((state) => state.retryCount);
  const shareFor = useUi((state) => state.shareFor);
  const setShareFor = useUi((state) => state.setShareFor);
  const sharesOpen = useUi((state) => state.sharesOpen);
  const setSharesOpen = useUi((state) => state.setSharesOpen);
  const trashOpen = useUi((state) => state.trashOpen);
  const setTrashOpen = useUi((state) => state.setTrashOpen);
  const syncOpen = useUi((state) => state.syncOpen);
  const setSyncOpen = useUi((state) => state.setSyncOpen);
  const screenOpen = useUi((state) => state.screenOpen);
  const setScreenOpen = useUi((state) => state.setScreenOpen);
  const activityOpen = useUi((state) => state.activityOpen);
  const setActivityOpen = useUi((state) => state.setActivityOpen);
  const paletteOpen = useUi((state) => state.paletteOpen);
  const setPaletteOpen = useUi((state) => state.setPaletteOpen);
  const batchRenameOpen = useUi((state) => state.batchRenameOpen);
  const setBatchRenameOpen = useUi((state) => state.setBatchRenameOpen);
  const settingsOpen = useUi((state) => state.settingsOpen);
  const setSettingsOpen = useUi((state) => state.setSettingsOpen);
  const [devicesOpen, setDevicesOpen] = useState(false);

  useKeyboard();
  usePasteUpload();
  // Replaces polling; falls back to it only if the socket cannot hold.
  useRealtime();

  useEffect(() => {
    void loadRoots();
    // §9: the clipboard belongs to the network, so pick up whatever another
    // device left on it.
    void actions.adoptRemoteClipboard();
    return () => stopPolling();
  }, [loadRoots, stopPolling]);

  return (
    <>
      {!connected && (
        <div className="banner" role="status">
          <span>Lost connection to {deviceName ?? 'the server'}. Retrying…</span>
          <span className="num">attempt {retryCount}</span>
        </div>
      )}

      <div className="shell">
        {sidebarOpen && (
          <button
            type="button"
            className="sidebar-scrim"
            aria-label="Close the sidebar"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <Sidebar onOpenDevices={() => setDevicesOpen(true)} />
        <div className="main">
          <Toolbar />
          <FilePane />
          <StatusLine />
        </div>
        <TransferBay />
      </div>

      <ContextMenu />
      <Preview />
      <ShortcutSheet />
      <Properties />
      {devicesOpen && <Devices onClose={() => setDevicesOpen(false)} />}
      {shareFor && <ShareDialog entry={shareFor} onClose={() => setShareFor(null)} />}
      {sharesOpen && <SharesList onClose={() => setSharesOpen(false)} />}
      {trashOpen && <Trash onClose={() => setTrashOpen(false)} />}
      {syncOpen && <Sync onClose={() => setSyncOpen(false)} />}
      {activityOpen && <Activity onClose={() => setActivityOpen(false)} />}
      {screenOpen && <RemoteScreen onClose={() => setScreenOpen(false)} />}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      {batchRenameOpen && <BatchRename onClose={() => setBatchRenameOpen(false)} />}
      <Toasts />
    </>
  );
}
