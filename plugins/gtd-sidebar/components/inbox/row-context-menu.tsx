import type { ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  experimental_useSidebarThreadActions as useSidebarThreadActions,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";

/**
 * This sidebar's own right-click menu.
 *
 * The plugin API ships no menu component on purpose, so a replaced sidebar
 * owns this surface. Every item below is one call on
 * `experimental_useSidebarThreadActions`, and the destructive one is
 * `requestDelete`, which opens BB's confirmation rather than deleting a
 * subtree silently.
 */
/**
 * The sidebar's own park actions, offered here as well as on the row.
 *
 * On the row they live behind `group-hover`, which does not exist on a touch
 * screen — so in the PWA on a phone, snooze and settle were unreachable
 * entirely. A long press opens this menu on touch and a right click opens it
 * with a mouse, so putting them here is what makes the plugin's two core
 * actions available on every device rather than only the ones with a cursor.
 */
export interface RowParkActions {
  /** Both present only while the thread can be parked at all. */
  onSnoozeUntilTomorrow?: () => void;
  onSettle?: () => void;
  /** For a row already on a shelf: wake it, or take the settle back. */
  restore?: { label: string; run: () => void };
}

export function RowContextMenu({
  thread,
  park,
  children,
}: {
  thread: PluginSidebarThread;
  park?: RowParkActions;
  children: ReactNode;
}) {
  const actions = useSidebarThreadActions();

  return (
    // Not modal, for the reason the project filter is not: on iOS the
    // installed PWA is Safari, and marking the app root `aria-hidden` to open
    // a row menu is the shape that stalls it. Long press still opens this on
    // touch; right click still opens it with a mouse.
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label="Thread actions"
          className="z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <Item onSelect={() => actions.open(thread.id, { split: true })}>Open in split</Item>
          {park?.onSnoozeUntilTomorrow || park?.onSettle || park?.restore ? <Separator /> : null}
          {park?.onSnoozeUntilTomorrow ? (
            <Item onSelect={park.onSnoozeUntilTomorrow}>Snooze until tomorrow</Item>
          ) : null}
          {park?.onSettle ? <Item onSelect={park.onSettle}>Settle</Item> : null}
          {park?.restore ? <Item onSelect={park.restore.run}>{park.restore.label}</Item> : null}
          <Separator />
          <Item onSelect={() => void actions.setRead(thread.id, thread.isUnread)}>
            {thread.isUnread ? "Mark read" : "Mark unread"}
          </Item>
          <Item onSelect={() => void actions.setPinned(thread.id, !thread.isPinned)}>
            {thread.isPinned ? "Unpin" : "Pin"}
          </Item>
          <Separator />
          <Item onSelect={() => actions.archive(thread.id)}>Archive</Item>
          <Item destructive onSelect={() => actions.requestDelete(thread.id)}>
            Delete
          </Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function Item({
  children,
  destructive = false,
  onSelect,
}: {
  children: ReactNode;
  destructive?: boolean;
  onSelect: () => void;
}) {
  return (
    <ContextMenu.Item
      onSelect={onSelect}
      className={cn(
        "cursor-pointer rounded-md px-2 py-1.5 text-sm outline-none",
        "data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground",
        destructive && "text-destructive-text",
      )}
    >
      {children}
    </ContextMenu.Item>
  );
}

function Separator() {
  return <ContextMenu.Separator className="my-1 h-px bg-border" />;
}
