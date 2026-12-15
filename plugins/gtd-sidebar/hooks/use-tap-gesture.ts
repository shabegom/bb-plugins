import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { beginPress, shouldOpenOnClick, trackMove, type PressGesture } from "@/lib/tap-gesture";

/**
 * Tracks one press so a click can tell a tap from the end of a drag.
 *
 * The movement is watched on `window`, NOT on the row. That is the whole point
 * of this hook, and it is the difference between the guard working and merely
 * looking like it works.
 *
 * A `pointermove` is dispatched to whatever element is under the pointer and
 * bubbles from there. Without `setPointerCapture` nothing keeps delivering
 * moves to the element the press started on — so a listener on the row stops
 * hearing anything the moment the drag leaves the row, which is precisely the
 * excursion the guard needs to see. It would record `moved: false` for the one
 * gesture it exists to catch, and the release back on the origin would open the
 * thread exactly as if there were no guard at all. Nothing in
 * `PluginSidebarThreadSplit` promises the host captures the pointer — the type
 * exposes `onPointerDown` and says nothing about capture — so this cannot lean
 * on that either.
 *
 * `setPointerCapture` on our own element would also fix delivery, and is
 * deliberately NOT used: capture retargets every later pointer event to the
 * captured node, and the host's drag-to-split reads those same events. Quietly
 * changing what `event.target` means underneath somebody else's gesture is a
 * worse trade than listening one level up, where nothing is redirected.
 *
 * Listeners are attached per press and removed on the release that ends it, in
 * the capture phase so that a handler between here and `window` calling
 * `stopPropagation` cannot blind the guard.
 */
export interface TapGesture {
  /** Call from the row's `onPointerDown`, before forwarding to the host. */
  begin: (event: ReactPointerEvent<HTMLElement>) => void;
  /**
   * Call from the row's `onClick`. Returns whether this was a tap, and clears
   * the press either way so a later keyboard activation cannot inherit it.
   */
  consume: (detail: number) => boolean;
}

export function useTapGesture(): TapGesture {
  const pressRef = useRef<PressGesture | null>(null);
  const detachRef = useRef<(() => void) | null>(null);

  // A press interrupted by an unmount — the list re-renders under a drag, a
  // thread is archived mid-gesture — must not leave listeners on `window`.
  useEffect(() => () => detachRef.current?.(), []);

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    detachRef.current?.();
    const press = beginPress(event.clientX, event.clientY);
    pressRef.current = press;
    const { pointerId } = event;

    const onMove = (moveEvent: PointerEvent) => {
      // A second finger has its own press and must not fold into this one.
      if (moveEvent.pointerId !== pointerId) return;
      trackMove(press, moveEvent.clientX, moveEvent.clientY);
    };
    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      // Only the listeners go. The press itself stays until `consume`, because
      // `click` is dispatched after `pointerup` and is what reads `moved`.
      detach();
    };
    const detach = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
      detachRef.current = null;
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    detachRef.current = detach;
  }, []);

  const consume = useCallback((detail: number) => {
    const press = pressRef.current;
    pressRef.current = null;
    return shouldOpenOnClick(press, detail);
  }, []);

  return { begin, consume };
}
