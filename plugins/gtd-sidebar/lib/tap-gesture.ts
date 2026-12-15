/**
 * Telling a tap from the tail of a drag.
 *
 * The row opens its thread on `click`, because opening on `pointerdown` fires
 * the instant a finger lands and makes the list impossible to scroll. On touch
 * that is the whole fix: once a `touchmove` crosses the pan threshold the
 * browser stops synthesizing a click at all.
 *
 * Mouse has no such rule. A `click` is synthesized whenever press and release
 * land on the same element, however far the pointer travelled in between. So
 * the one gesture that still misfires is an ABORTED drag-to-split: press on a
 * row, drag out toward the main area — which engages the host's split gesture —
 * think better of it, drag back, and release where you started. The user's
 * intent was to cancel; the browser reports a click on the origin row, and the
 * thread opens.
 *
 * Hence a press that has travelled is remembered, and the click it produces is
 * spent cancelling the drag rather than opening anything. Distance is measured
 * against the whole path, not against where the pointer ended, because the
 * abort case ends exactly where it began — a start-to-end comparison scores it
 * zero and lets it through.
 */

/** One press, and whether it has wandered far enough to stop being a tap. */
export interface PressGesture {
  x: number;
  y: number;
  moved: boolean;
}

/**
 * Slop, in CSS pixels. Below this a press is a tap with a shaky hand; above it
 * the pointer is going somewhere. Ten is about the platform norm (Android uses
 * roughly 8dp) and is comfortably under the height of a row, so a drag out of
 * the sidebar always trips it before the pointer leaves.
 */
export const TAP_SLOP_PX = 10;

export function beginPress(x: number, y: number): PressGesture {
  return { x, y, moved: false };
}

/**
 * Fold one move into the press. Mutates and returns the same object: this runs
 * on every pointermove over a row, and allocating per event to track two
 * numbers would be the wrong trade.
 */
export function trackMove(press: PressGesture | null, x: number, y: number): void {
  if (press === null || press.moved) return;
  if (Math.hypot(x - press.x, y - press.y) > TAP_SLOP_PX) press.moved = true;
}

/**
 * Whether a click should open the thread.
 *
 * `detail` is the click count, and it is 0 for a click the browser synthesized
 * from the keyboard — Enter on the focused anchor. Those carry no pointer
 * history, so they must never be judged against one: a stale press left behind
 * by an earlier aborted drag would otherwise swallow a keyboard activation and
 * quietly break the row for anyone not using a mouse.
 */
export function shouldOpenOnClick(press: PressGesture | null, detail: number): boolean {
  if (detail === 0) return true;
  return press === null || !press.moved;
}
