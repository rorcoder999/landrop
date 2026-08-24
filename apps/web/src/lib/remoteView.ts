/**
 * The picture side of the remote screen, in the pure half.
 *
 * Its sibling `remoteInput.ts` holds the decisions about what a gesture means;
 * this one holds what the picture does — how big a capture to ask for, where
 * zoom and pan may go, and where the far pointer lands. All of it is here
 * rather than in the component for the same reason: it is arithmetic that can
 * be wrong silently, and a component cannot be measured.
 */

/** A display the server offered, as it appears in `screen.state`. */
export interface Display {
  id: string;
  width: number;
  height: number;
}

/** The box the picture has to live in, in CSS pixels. */
export interface Stage {
  width: number;
  height: number;
}

/** Above this there is nothing left to resolve and a great deal left to send. */
export const MAX_CAPTURE_WIDTH = 3840;

/**
 * How wide a capture this viewer can actually use.
 *
 * Deliberately derived from the *desktop's shape* and the stage, never from
 * the picture currently on screen. Measuring the picture reads as the careful
 * choice — a letterboxed 16:10 desktop is narrower than a 2:1 stage, and
 * paying for pixels the scale-down throws away is waste — but the image is
 * only ever scaled down to fit. A capture that arrives narrower than the
 * stage renders at its natural size, so the width asked for next is the width
 * already had: a fixed point, and the picture cannot grow out of it. On a
 * landscape phone that left a 372px picture in an 844px stage, permanently,
 * with the capture free to pick its own size forever.
 *
 * With the aspect ratio it is just "whichever edge of the stage binds first".
 */
export function captureWidth(
  stage: Stage,
  display: Display | undefined,
  { zoom = 1, dpr = 1 }: { zoom?: number; dpr?: number } = {},
): number {
  if (!(stage.width > 0)) return 0;
  const ratio = display && display.height > 0 ? display.width / display.height : null;
  const base = ratio ? Math.min(stage.width, stage.height * ratio) : stage.width;

  /*
   * Zoom buys pixels, not magnification — up to a point.
   *
   * Scaling the request with the zoom is what makes zooming in worth doing:
   * without it you enlarge a JPEG that was encoded for a 390px-wide phone and
   * get bigger blur. With it, the capture sharpens as you go in, and a code
   * editor on a laptop becomes readable on a phone.
   *
   * It stops at the desktop's own width because past that there are no more
   * pixels in existence — the picture keeps growing, which is still useful
   * for legibility, but the bytes stop.
   */
  const want = base * Math.max(1, zoom) * dpr;
  const ceiling = Math.min(MAX_CAPTURE_WIDTH, display?.width ?? MAX_CAPTURE_WIDTH);
  return Math.min(ceiling, Math.max(1, Math.round(want)));
}

/* ================================================================== *
 * Zoom and pan
 *
 * Replaces a two-position switch — fit the picture in the panel, or show it
 * at its natural pixel size — which on a 390px phone meant a choice between
 * a 2560px desktop shrunk to illegibility and the same desktop at 1:1, where
 * a sixth of it fits on screen. Everything anybody actually wants is between
 * those two, so this is a range.
 * ================================================================== */

/** Fit in the stage. There is nothing useful below it: the picture already fits. */
export const MIN_ZOOM = 1;
/**
 * Past roughly 2.5 on a phone the capture has run out of real pixels and this
 * is pure magnification — still worth having for legibility, but there is a
 * point past which it is just a big blur.
 */
export const MAX_ZOOM = 6;
/** What a double-tap goes to, and comes back from. */
export const TAP_ZOOM = 2.5;

export interface View {
  zoom: number;
  /** CSS pixels, applied after the scale, relative to the centred picture. */
  pan: { x: number; y: number };
}

/** The picture's size at zoom 1 — what the stage's bounds already fitted. */
export interface FitBox {
  width: number;
  height: number;
}

/**
 * Keep the picture over the stage.
 *
 * At any zoom the picture is `fit * zoom`; whatever it overhangs the stage by
 * is exactly how far it may be dragged. On an axis where it is *smaller* than
 * the stage there is no freedom at all and it stays centred — letting it drift
 * there is how a zoomed-out picture ends up half off the side of a phone with
 * no way to tell that it is the pan and not the layout.
 */
export function clampView(view: View, fit: FitBox, stage: Stage): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom || 1));
  const slack = (picture: number, box: number) => Math.max(0, (picture * zoom - box) / 2);
  const limitX = slack(fit.width, stage.width);
  const limitY = slack(fit.height, stage.height);
  return {
    zoom,
    pan: {
      x: Math.min(limitX, Math.max(-limitX, view.pan.x || 0)),
      y: Math.min(limitY, Math.max(-limitY, view.pan.y || 0)),
    },
  };
}

/**
 * Zoom while holding one point of the picture still under the finger.
 *
 * Without the anchor a pinch zooms about the centre of the panel, so whatever
 * you were looking at slides away from you and every zoom is followed by a
 * hunt. `focal` is in stage coordinates measured from the stage's centre,
 * which is where the transform's origin is.
 */
export function zoomAbout(
  view: View,
  nextZoom: number,
  focal: { x: number; y: number },
  fit: FitBox,
  stage: Stage,
): View {
  const from = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom || 1));
  const to = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
  // The picture point currently under the focal stays under it: solve
  // focal = point * zoom + pan for the new pan.
  const ratio = to / from;
  return clampView(
    {
      zoom: to,
      pan: {
        x: focal.x - (focal.x - view.pan.x) * ratio,
        y: focal.y - (focal.y - view.pan.y) * ratio,
      },
    },
    fit,
    stage,
  );
}

/**
 * Where to draw the far pointer, in the stage's own coordinates.
 *
 * Derived from state, not from measured boxes, and that is the whole point.
 * The obvious version reads the picture's `getBoundingClientRect()` — which
 * does account for the zoom — but it reads it *during render*, before the
 * commit that applies the new transform. So a zoom moved the picture and left
 * the arrow behind on the old geometry, snapping into place only when the
 * pointer next moved. Measured at 11% of the picture's height across one
 * double-tap, and invisible in any still screenshot.
 *
 * This mirrors the CSS instead: the picture is centred in the stage, then
 * `translate(pan) scale(zoom)` about its own centre. Same arithmetic, no
 * dependency on when the browser got round to it.
 *
 * Returns null when there is nothing to draw, which is its own answer: the
 * pointer can be hidden by a full-screen video — Windows also hides it while
 * you type — or sitting on a display this capture is not showing.
 */
export function cursorOffset(
  cursor: { x: number; y: number } | null,
  /** The picture's *layout* size: what it occupies at zoom 1. */
  fit: FitBox | null,
  stage: Stage | null,
  view: View = { zoom: 1, pan: { x: 0, y: 0 } },
): { left: number; top: number } | null {
  if (!cursor || !fit || !stage || !(fit.width > 0) || !(fit.height > 0)) return null;
  return {
    left: stage.width / 2 + view.pan.x + (cursor.x - 0.5) * fit.width * view.zoom,
    top: stage.height / 2 + view.pan.y + (cursor.y - 0.5) * fit.height * view.zoom,
  };
}
