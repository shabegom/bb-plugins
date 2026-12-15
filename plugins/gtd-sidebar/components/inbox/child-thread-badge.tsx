import type { JSX, MouseEvent } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { cn } from "@/lib/utils";
import { Disc } from "@/components/inbox/disc";
import { Icon } from "@/components/ui/icon";
import { childNeedsYouCount, childSummaryLabel } from "@/lib/child-threads";

/**
 * The disclosure on a parent card's metadata line: who is underneath, how many,
 * and a chevron for the rail.
 *
 * It sits on top of the card's full-bleed anchor, so its handler stops the
 * event both ways. Without that, expanding a card also navigates away from the
 * list you expanded it in — the one interaction the control exists to avoid.
 */

const MAX_CHILD_DISCS = 3;

export interface ChildThreadBadgeProps {
  threads: readonly PluginSidebarThread[];
  descendants: number;
  expanded: boolean;
  /**
   * The rail is open because the OPEN thread is somewhere under this card, not
   * because the user asked for it. The control cannot close it — refusing to
   * collapse away from the active thread is the whole point — so it says so
   * instead of accepting clicks that flip the stored preference behind a list
   * that never moves.
   */
  forced: boolean;
  onToggle: () => void;
  controlsId: string;
}

export function ChildThreadBadge({
  threads,
  descendants,
  expanded,
  forced,
  onToggle,
  controlsId,
}: ChildThreadBadgeProps): JSX.Element | null {
  if (threads.length === 0) return null;

  const needsYou = childNeedsYouCount(threads) > 0;
  const label = childSummaryLabel(threads);
  const shown = threads.slice(0, MAX_CHILD_DISCS);
  /**
   * The deep total only appears when it says something the direct count does
   * not. "3" on a card with three children and no grandchildren is the same
   * number either way; "7" on a card with three is the fact worth showing.
   */
  const count = descendants > threads.length ? descendants : threads.length;
  const title = forced ? `${label} — showing the open thread` : label;

  return (
    <button
      type="button"
      aria-expanded={expanded}
      // Only while the rail exists: an `aria-controls` naming an element that
      // is not in the document is an unresolvable IDREF, and a screen reader
      // that follows it finds nothing rather than a collapsed relationship.
      {...(expanded ? { "aria-controls": controlsId } : {})}
      aria-label={title}
      title={title}
      disabled={forced}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        event.preventDefault();
        onToggle();
      }}
      className={cn(
        "pointer-events-auto flex h-4 [@media(pointer:coarse)]:h-auto shrink-0 items-center gap-1 rounded-full px-1 text-2xs [@media(pointer:coarse)]:text-xs font-medium transition-colors motion-reduce:transition-none",
        needsYou
          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
          : "bg-muted text-muted-foreground/70",
        forced ? "cursor-default opacity-70" : !needsYou && "hover:text-foreground",
      )}
    >
      <span aria-hidden className="flex shrink-0 items-center">
        {shown.map((child, index) => (
          <Disc
            key={child.id}
            thread={child}
            className={cn("size-2.5 border-[1.5px] border-background", index > 0 && "-ml-1")}
          />
        ))}
        {threads.length > MAX_CHILD_DISCS ? (
          <Disc thread={null} className="-ml-1 size-2.5 border-[1.5px] border-background" />
        ) : null}
      </span>
      <span className="tabular-nums">{count}</span>
      <Icon
        name="ChevronDown"
        aria-hidden
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          expanded && "rotate-180",
        )}
      />
    </button>
  );
}
