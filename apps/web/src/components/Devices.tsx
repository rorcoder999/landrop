import { useEffect, useState } from 'react';
import type { DeviceInfo } from '@landrop/shared';
import { api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';
import { useUi } from '../store/ui.ts';
import { formatFullWhen, formatWhen } from '@landrop/shared';

/**
 * Paired devices, and the ability to revoke one (§4).
 *
 * Revoking the device you are sitting at is allowed — it is how you sign this
 * browser out — but it is confirmed first, because the consequence is
 * immediate and not obvious from the button.
 */
export function Devices({ onClose }: { onClose(): void }) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signOut = useAuth((state) => state.signOut);
  const toast = useUi((state) => state.toast);

  const load = () =>
    api
      .devices()
      .then(setDevices)
      .catch((cause: Error) => setError(cause.message));

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function revoke(device: DeviceInfo) {
    const isSelf = device.current;
    const question = isSelf
      ? 'Unpair this browser? You will need the PIN again.'
      : `Unpair ${device.name}? It loses access immediately.`;
    if (!window.confirm(question)) return;

    try {
      await api.revokeDevice(device.id);
      if (isSelf) {
        signOut();
        return;
      }
      toast(`${device.name} unpaired.`);
      await load();
    } catch (cause) {
      toast((cause as Error).message, { tone: 'error' });
    }
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="overlay-panel dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Paired devices"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="overlay-head">
          <h2>Paired devices</h2>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="overlay-body">
          {error && <p style={{ color: 'var(--signal)' }}>{error}</p>}
          {!devices && !error && <p className="mono">Reading…</p>}

          {devices?.map((device) => (
            <div key={device.id} className="device-row" data-revoked={device.revoked}>
              <div>
                <div>
                  {device.name}
                  {device.current && <span className="chip"> this device</span>}
                  {device.revoked && <span className="chip"> revoked</span>}
                </div>
                <div className="mono device-meta">
                  {device.platform} · paired {formatWhen(device.pairedAt)} · seen{' '}
                  <span title={formatFullWhen(device.lastSeen)}>
                    {formatWhen(device.lastSeen)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn--danger"
                disabled={device.revoked}
                title={device.revoked ? 'Already revoked.' : undefined}
                onClick={() => void revoke(device)}
              >
                {device.current ? 'Unpair this browser' : 'Unpair'}
              </button>
            </div>
          ))}

          {devices?.length === 0 && <p>Nothing is paired yet.</p>}
        </div>
      </div>
    </div>
  );
}
