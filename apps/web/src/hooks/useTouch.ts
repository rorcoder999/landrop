/**
 * Touch input, for the web client on a phone.
 *
 * The Expo app is the *native* answer to §9, but the browser is how a phone
 * actually reaches LANDROP today, and a pointer that has no hover, no right
 * button and no modifier keys cannot drive an interface designed around all
 * three. These two hooks are what the file pane uses to adapt.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * True when the primary pointer cannot hover and is imprecise — a finger.
 *
 * Deliberately a media query rather than user-agent sniffing or a touch-events
 * check: a laptop with a touchscreen still has a mouse, and should keep the
 * mouse interface. `pointer: coarse` is the question actually being asked.
 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(
    () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
  );

  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia('(pointer: coarse)');
    const onChange = (event: MediaQueryListEvent) => setCoarse(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return coarse;
}

/** Long enough not to fire while tapping, short enough not to feel broken. */
const LONG_PRESS_MS = 450;
/** A finger never holds perfectly still; past this it is a scroll, not a press. */
const SLOP_PX = 12;

export interface LongPressHandlers {
  onPointerDown(event: React.PointerEvent): void;
}

/**
 * §6 asks for the context menu on "right-click / long-press". Right-click is
 * `oncontextmenu`; this is the other half, and without it the menu — and so
 * rename, share, delete, send-to-device — is unreachable on a phone.
 *
 * Touch only. A mouse already has a right button, and a long left-click that
 * opened a menu would be a bug on the desktop.
 *
 * @param fire called with the press coordinates once the timer survives
 */
export function useLongPress(fire: (point: { x: number; y: number }) => void): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detach = useRef<(() => void) | null>(null);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    detach.current?.();
    detach.current = null;
  }, []);

  useEffect(() => clear, [clear]);

  return {
    onPointerDown(event) {
      if (event.pointerType === 'mouse') return;
      clear();

      const start = { x: event.clientX, y: event.clientY };

      /*
       * The cancel listeners go on the window, not the row.
       *
       * Scrolling drags the finger straight off the element it started on —
       * a 48px row is gone after 24px of travel — and the element's own
       * `pointermove` stops firing the moment that happens. Listening there
       * meant the timer survived every scroll and the menu opened in the
       * middle of one. Ask the window instead, which keeps reporting.
       *
       * `scroll` is a cancel signal in its own right, and the most reliable
       * one: by the time the pane has scrolled, this is unambiguously not a
       * press.
       */
      const onMove = (moveEvent: PointerEvent) => {
        if (Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) > SLOP_PX) {
          clear();
        }
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', clear, { passive: true });
      window.addEventListener('pointercancel', clear, { passive: true });
      // Capture phase: a scroll inside the pane never reaches the window by
      // bubbling, because scroll events do not bubble from an element.
      window.addEventListener('scroll', clear, { passive: true, capture: true });

      detach.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', clear);
        window.removeEventListener('pointercancel', clear);
        window.removeEventListener('scroll', clear, { capture: true });
      };

      timer.current = setTimeout(() => {
        timer.current = null;
        detach.current?.();
        detach.current = null;
        // A menu appearing under a finger with no warning is jarring; the
        // short haptic tick is the platform's own "something happened".
        navigator.vibrate?.(10);
        fire(start);
      }, LONG_PRESS_MS);
    },
  };
}
