/**
 * The pairing screen.
 *
 * Shown whenever this browser holds no working token. The PIN is on the
 * server's terminal; scanning its QR opens this page with `?pin=` already
 * filled, which is the path a phone takes.
 */

import { useEffect, useRef, useState } from 'react';
import { PIN_LENGTH } from '@landrop/shared';
import { ApiError, api } from '../api/client.ts';
import { useAuth } from '../store/auth.ts';

/** A name the user will recognise in the server's device list. */
function suggestDeviceName(): string {
  const agent = navigator.userAgent;
  const browser = /Firefox/.test(agent)
    ? 'Firefox'
    : /Edg\//.test(agent)
      ? 'Edge'
      : /Chrome/.test(agent)
        ? 'Chrome'
        : /Safari/.test(agent)
          ? 'Safari'
          : 'Browser';
  const platform = /Windows/.test(agent)
    ? 'Windows'
    : /Mac OS/.test(agent)
      ? 'Mac'
      : /Android/.test(agent)
        ? 'Android'
        : /iPhone|iPad/.test(agent)
          ? 'iOS'
          : '';
  return platform ? `${browser} on ${platform}` : browser;
}

export function Pairing({ serverName }: { serverName: string | null }) {
  const setSession = useAuth((state) => state.setSession);
  const [pin, setPin] = useState('');
  const [deviceName, setDeviceName] = useState(suggestDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pinRef = useRef<HTMLInputElement>(null);

  // A scanned QR lands here with the PIN in the URL.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('pin');
    if (fromUrl && new RegExp(`^\\d{${PIN_LENGTH}}$`).test(fromUrl)) setPin(fromUrl);
    else pinRef.current?.focus();
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.pair({ pin, deviceName: deviceName.trim(), platform: 'web' });
      setSession({ token: result.token, deviceId: result.deviceId });
      // Drop the PIN from the address bar; it is single-use in practice and
      // does not belong in history.
      window.history.replaceState(null, '', window.location.pathname);
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.message : 'Could not reach the server. Is it running?',
      );
      setPin('');
      pinRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pair-screen">
      <form className="pair-card" onSubmit={submit}>
        <span className="eyebrow">Pair this browser</span>
        <h1>LANDROP</h1>
        <p className="pair-lede">
          {serverName ? (
            <>
              Enter the {PIN_LENGTH}-digit PIN shown in the terminal running{' '}
              <strong>{serverName}</strong>.
            </>
          ) : (
            <>Enter the {PIN_LENGTH}-digit PIN shown in the server&rsquo;s terminal.</>
          )}
        </p>

        <label className="pair-field">
          <span className="eyebrow">PIN</span>
          <input
            ref={pinRef}
            className="field pin-input mono"
            value={pin}
            onChange={(event) =>
              setPin(event.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH))
            }
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            aria-label={`${PIN_LENGTH}-digit pairing PIN`}
          />
        </label>

        <label className="pair-field">
          <span className="eyebrow">This device</span>
          <input
            className="field"
            value={deviceName}
            onChange={(event) => setDeviceName(event.target.value.slice(0, 64))}
            aria-label="A name for this device"
          />
        </label>

        {error && (
          <p className="pair-error" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          className="btn btn--primary"
          disabled={pin.length !== PIN_LENGTH || deviceName.trim() === '' || busy}
        >
          {busy ? 'Pairing…' : 'Pair'}
        </button>

        <p className="pair-note">
          The PIN rotates every 5 minutes. Pairing lasts 90 days and can be revoked from any
          paired device.
        </p>
      </form>
    </div>
  );
}
