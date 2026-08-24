import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import { useUi } from '../store/ui.ts';

/**
 * Heartbeat against /healthz.
 *
 * §8's disconnected copy is "Lost connection to Rizwan-Laptop. Retrying…" with
 * a live retry counter, so the device name has to be known before the
 * connection drops — it is captured on the first successful probe and kept.
 */
export function useConnection(): string | null {
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const setConnected = useUi((state) => state.setConnected);
  const retries = useRef(0);

  useEffect(() => {
    let cancelled = false;

    async function probe() {
      try {
        const health = await api.health();
        if (cancelled) return;
        retries.current = 0;
        setDeviceName(health.deviceName);
        setConnected(true, 0);
      } catch {
        if (cancelled) return;
        retries.current += 1;
        setConnected(false, retries.current);
      }
    }

    void probe();
    // Slow enough to be invisible when healthy, fast enough that a reconnect
    // feels immediate.
    const timer = setInterval(() => void probe(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [setConnected]);

  return deviceName;
}
