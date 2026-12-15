import { useLayoutEffect, useRef, useState, type JSX } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { cn } from "@/lib/utils";
import { Disc } from "@/components/inbox/disc";
import { Icon } from "@/components/ui/icon";
import { threadDisplayTitle } from "@/lib/inbox";
import { relativeTimeLabel } from "@/lib/relative-time";
import { CHILD_RAIL_DEPTH, isChildRunning } from "@/lib/child-threads";
import { FINISH_BEAT_MS, isInView, newlyFinishedIds, runningIds } from "@/lib/child-finishing";

/**
 * The child threads of one card, drawn inline beneath it on a connector rail.
 *
 * The flat list hides a child whose parent is on screen, which keeps the queue
 * readable but leaves the child reachable only through the thread header. This
 * puts it back where its parent is, at a size that says "this is not a queue
 * entry": a 24px row, one line, no card.
 *
 * The rows are BUTTONS, not links. This list renders inside a card that already
 * carries a full-bleed anchor, and an anchor inside an anchor is invalid HTML —
 * browsers recover by splitting the tree, and keyboard navigation lands
 * somewhere neither element expected.
 */

export interface ChildThreadListProps {
  threads: readonly PluginSidebarThread[];
  childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
  activeThreadId: string | null;
  now: number;
  onOpen: (threadId: string) => void;
  depth?: number;
}

const openFinishedGroups = new Set<string>();

function finishedGroupKey(threads: readonly PluginSidebarThread[], depth: number): string {
  return `${depth}:${threads[0]?.parentThreadId ?? "root"}`;
}

export function ChildThreadList({
  threads,
  childrenByParent,
  activeThreadId,
  now,
  onOpen,
  depth = 0,
}: ChildThreadListProps): JSX.Element | null {
  /**
   * Grandchild expansion is local and unpersisted on purpose. It is a
   * momentary "what is under this one" gesture, and writing it through the
   * preference store would spend a round trip and a stored key per fork on
   * state the user does not expect to find again tomorrow.
   */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());

  const groupKey = finishedGroupKey(threads, depth);
  const [finishedOpen, setFinishedOpen] = useState<boolean>(() => openFinishedGroups.has(groupKey));

  const listRef = useRef<HTMLUListElement>(null);
  const interacting = useRef(false);
  const previouslyRunning = useRef<ReadonlySet<string>>(new Set());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [finishing, setFinishing] = useState<ReadonlySet<string>>(() => new Set<string>());

  useLayoutEffect(() => {
    const states = threads.map((child) => ({
      id: child.id,
      running: isChildRunning(child),
      needsYou: child.hasPendingInteraction,
    }));
    const done = newlyFinishedIds(previouslyRunning.current, states);
    previouslyRunning.current = runningIds(states);
    const list = listRef.current;
    if (done.length === 0 || list === null || interacting.current || !isInView(list)) return;
    if (list.contains(document.activeElement)) return;
    setFinishing((current) => new Set([...current, ...done]));
    for (const id of done) {
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          setFinishing((current) => {
            const next = new Set(current);
            next.delete(id);
            return next;
          });
        }, FINISH_BEAT_MS),
      );
    }
  }, [threads]);

  useLayoutEffect(() => {
    const pending = timers.current;
    const release = (): void => {
      interacting.current = false;
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  if (threads.length === 0) return null;

  const isShownByDefault = (child: PluginSidebarThread): boolean =>
    child.hasPendingInteraction ||
    finishing.has(child.id) ||
    isChildRunning(child) ||
    child.id === activeThreadId ||
    (childrenByParent.get(child.id) ?? []).some((grandchild) => grandchild.id === activeThreadId);
  const shown = threads.filter(isShownByDefault);
  const finished = threads.filter((child) => !isShownByDefault(child));
  const visibleThreads = finishedOpen ? threads : shown;

  return (
    <ul
      ref={listRef}
      onPointerDown={() => {
        interacting.current = true;
      }}
      className={cn(
        "border-l-[1.5px] border-sidebar-border pl-2",
        // 21px lines the rail up with the parent card's text column: 10px of
        // card padding plus the width of the card's own leading disc.
        depth === 0 ? "ml-[21px] mt-0.5" : "ml-2",
      )}
    >
      {visibleThreads.map((child) => {
        const grandchildren = childrenByParent.get(child.id) ?? [];
        const isActive = child.id === activeThreadId;
        const needsYou = child.hasPendingInteraction;
        const running = !needsYou && isChildRunning(child);
        const finishingNow = finishing.has(child.id) && !running && !needsYou;
        const title = threadDisplayTitle(child);
        const canExpand = depth < CHILD_RAIL_DEPTH - 1 && grandchildren.length > 0;
        // Collapsing must never hide where the user is standing.
        const holdsActive = grandchildren.some(
          (grandchild) => grandchild.id === activeThreadId,
        );
        const isOpen = canExpand && (expanded.has(child.id) || holdsActive);

        return (
          <li key={child.id} className="list-none">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                data-sidebar-thread-id={child.id}
                aria-label={`Open child thread: ${title}, ${statusWord(needsYou, running)}`}
                onClick={() => onOpen(child.id)}
                className={cn(
                  "group/child relative flex h-6 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left transition-colors motion-reduce:transition-none",
                  isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
                  needsYou && "bg-amber-500/10 hover:bg-amber-500/15",
                )}
              >
                <span className="relative inline-flex size-2 shrink-0">
                  <Disc
                    thread={child}
                    className={cn("size-2 border-0", running && "ring-1 ring-timeline-accent ring-offset-1 ring-offset-sidebar")}
                  />
                  {finishingNow ? <FinishMark /> : null}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-2xs [@media(pointer:coarse)]:text-xs",
                    isActive || needsYou ? "text-foreground" : "text-muted-foreground/80",
                  )}
                >
                  {title}
                </span>
                <StatusMark needsYou={needsYou} />
                <span className="shrink-0 text-2xs [@media(pointer:coarse)]:text-xs tabular-nums text-muted-foreground/50">
                  {relativeTimeLabel(child.updatedAt, now)}
                </span>
              </button>
              {canExpand ? (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={
                    isOpen
                      ? `Hide ${grandchildren.length} threads under ${title}`
                      : `Show ${grandchildren.length} threads under ${title}`
                  }
                  onClick={() => {
                    setExpanded((current) => {
                      const next = new Set(current);
                      if (next.has(child.id)) next.delete(child.id);
                      else next.add(child.id);
                      return next;
                    });
                  }}
                  className="flex shrink-0 items-center gap-0.5 rounded px-1 text-2xs [@media(pointer:coarse)]:text-xs tabular-nums text-muted-foreground/50 hover:bg-sidebar-accent hover:text-foreground [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:justify-center"
                >
                  {grandchildren.length}
                  <Icon
                    name="ChevronDown"
                    aria-hidden
                    className={cn(
                      "size-2.5 transition-transform motion-reduce:transition-none",
                      isOpen && "rotate-180",
                    )}
                  />
                </button>
              ) : null}
            </div>
            {isOpen ? (
              <ChildThreadList
                threads={grandchildren}
                childrenByParent={childrenByParent}
                activeThreadId={activeThreadId}
                now={now}
                onOpen={onOpen}
                depth={depth + 1}
              />
            ) : null}
          </li>
        );
      })}
      {finished.length > 0 ? (
        <li className="list-none">
          <button
            type="button"
            aria-expanded={finishedOpen}
            aria-label={
              finishedOpen
                ? `Hide ${finished.length} finished threads`
                : `Show ${finished.length} finished threads`
            }
            onClick={() => {
              setFinishedOpen((current) => {
                const next = !current;
                if (next) openFinishedGroups.add(groupKey);
                else openFinishedGroups.delete(groupKey);
                return next;
              });
            }}
            className="flex h-6 w-full items-center gap-1.5 rounded px-1 text-left text-2xs [@media(pointer:coarse)]:text-xs text-muted-foreground/80 transition-colors hover:bg-sidebar-accent/60 hover:text-foreground motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11"
          >
            <span className="min-w-0 flex-1 truncate">{finished.length} finished</span>
            <Icon
              name="ChevronDown"
              aria-hidden
              className={cn(
                "size-2.5 shrink-0 transition-transform duration-(--motion-quick) ease-(--ease-standard) motion-reduce:transition-none",
                finishedOpen && "rotate-180",
              )}
            />
          </button>
        </li>
      ) : null}
    </ul>
  );
}

function FinishMark(): JSX.Element {
  const [closed, setClosed] = useState(false);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setClosed(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const draw =
    "transition-[stroke-dashoffset] duration-(--motion-quick) ease-(--ease-standard) motion-reduce:transition-none";
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className="pointer-events-none absolute -inset-1 size-4 text-timeline-accent"
    >
      <circle cx="8" cy="8" r="5.5" fill="var(--sidebar)" stroke="currentColor" strokeWidth="1" />
      <circle
        cx="8"
        cy="8"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={closed ? 0 : 0.2}
        className={draw}
        transform="rotate(-90 8 8)"
      />
      <path
        d="M5.5 8.2 7.2 9.9 10.6 6.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={closed ? 0 : 1}
        className={cn(draw, "delay-(--motion-quick) motion-reduce:delay-0")}
      />
    </svg>
  );
}

/**
 * One mark at most, drawn in the conversation view's quiet language: a static
 * accent dot for a running child, and the same dot in amber with plain
 * sentence-case text for one that is holding a question. A thread that is
 * running AND holding a question is, first, holding a question.
 */
function StatusMark({ needsYou }: { needsYou: boolean }) {
  if (needsYou) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-2xs [@media(pointer:coarse)]:text-xs text-amber-600 dark:text-amber-400">
        <span className="size-[5px] rounded-full bg-amber-500" aria-hidden />
        Needs you
      </span>
    );
  }
  return null;
}

function statusWord(needsYou: boolean, running: boolean): string {
  if (needsYou) return "needs you";
  if (running) return "running";
  return "idle";
}
