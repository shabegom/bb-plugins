export const FINISH_BEAT_MS = 1400;

export function newlyFinishedIds(
  previouslyRunning: ReadonlySet<string>,
  children: readonly { id: string; running: boolean; needsYou: boolean }[],
): string[] {
  return children
    .filter((child) => previouslyRunning.has(child.id) && !child.running && !child.needsYou)
    .map((child) => child.id);
}

export function runningIds(
  children: readonly { id: string; running: boolean; needsYou: boolean }[],
): Set<string> {
  return new Set(children.filter((child) => child.running && !child.needsYou).map((child) => child.id));
}

export function isInView(element: Element): boolean {
  let scroller: Element | null = element.parentElement;
  while (scroller) {
    const overflowY = getComputedStyle(scroller).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") break;
    scroller = scroller.parentElement;
  }
  const bounds = element.getBoundingClientRect();
  const frame = scroller
    ? scroller.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight };
  return bounds.bottom > frame.top && bounds.top < frame.bottom;
}
