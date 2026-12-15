import { useState, type JSX } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { cn } from "@/lib/utils";
import { Disc } from "@/components/inbox/disc";
import { Icon } from "@/components/ui/icon";
import { threadDisplayTitle } from "@/lib/inbox";
import { relativeTimeLabel } from "@/lib/relative-time";
import { CHILD_RAIL_DEPTH, isChildRunning } from "@/lib/child-threads";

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

  if (threads.length === 0) return null;

  return (
    <ul
      className={cn(
        "border-l-[1.5px] border-sidebar-border pl-2",
        // 21px lines the rail up with the parent card's text column: 10px of
        // card padding plus the width of the card's own leading disc.
        depth === 0 ? "ml-[21px] mt-0.5" : "ml-2",
      )}
    >
      {threads.map((child) => {
        const grandchildren = childrenByParent.get(child.id) ?? [];
        const isActive = child.id === activeThreadId;
        const needsYou = child.hasPendingInteraction;
        const running = !needsYou && isChildRunning(child);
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
                  "group/child relative flex h-6 w-full items-center gap-1.5 rounded px-1 text-left transition-colors motion-reduce:transition-none",
                  isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
                  needsYou && "bg-amber-500/10 hover:bg-amber-500/15",
                )}
              >
                <Disc thread={child} className="size-2 border-0" />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-2xs",
                    isActive || needsYou ? "text-foreground" : "text-muted-foreground/80",
                  )}
                >
                  {title}
                </span>
                <StatusFlag needsYou={needsYou} running={running} />
                <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/50">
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
                  className="flex shrink-0 items-center gap-0.5 rounded px-1 font-mono text-[9px] tabular-nums text-muted-foreground/50 hover:bg-sidebar-accent hover:text-foreground"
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
    </ul>
  );
}

/**
 * One flag at most. A thread that is running AND holding a question is, first,
 * holding a question — the run will finish on its own, the question will not.
 */
function StatusFlag({ needsYou, running }: { needsYou: boolean; running: boolean }) {
  if (!needsYou && !running) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em]",
        needsYou
          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
          : "bg-sky-500/15 text-sky-600 dark:text-sky-400",
      )}
    >
      {needsYou ? "Needs you" : "Running"}
    </span>
  );
}

function statusWord(needsYou: boolean, running: boolean): string {
  if (needsYou) return "needs you";
  if (running) return "running";
  return "idle";
}
