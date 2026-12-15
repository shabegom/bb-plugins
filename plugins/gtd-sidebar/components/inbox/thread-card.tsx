import {
  experimental_useSidebarThreadPullRequest as useSidebarThreadPullRequest,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  experimental_useSidebarThreadActions as useSidebarThreadActions,
  type PluginSidebarPullRequest,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon, type IconName } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { RowContextMenu } from "@/components/inbox/row-context-menu";
import { ProviderGlyph, type ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { STATUS_SLOT_CLASS, StatusOrTime } from "@/components/inbox/status-slot";
import { hasStatusGlyph } from "@/components/inbox/status-glyph";
import { ChildThreadBadge } from "@/components/inbox/child-thread-badge";
import { ChildThreadList } from "@/components/inbox/child-thread-list";
import { CHILD_RAIL_DEPTH, descendantCount, hasDescendant } from "@/lib/child-threads";
import { threadDisplayTitle } from "@/lib/inbox";
import { resolveSnoozePresets } from "@/lib/lifecycle";
import { relativeTimeLabel } from "@/lib/relative-time";
import { useTapGesture } from "@/hooks/use-tap-gesture";

/**
 * One thread as a two-line card: title and status, then project, branch and
 * activity. Status stays in the row while section placement answers the larger
 * question: whether the user or the agent can act next.
 *
 * The row is a positioned container with a full-bleed anchor UNDER the
 * controls, the way bb's own thread row does it: a `<button>` inside an `<a>`
 * is invalid interactive nesting and breaks keyboard behaviour.
 */
export function ThreadCard({
  thread,
  provider,
  projectName,
  branchName,
  isActive,
  canPark,
  showProviderIcon,
  childrenByParent,
  activeThreadId,
  childrenExpanded,
  onToggleChildren,
  onNavigate,
  onSettle,
  onSnooze,
  now,
}: {
  thread: PluginSidebarThread;
  provider?: ProviderGlyphInfo;
  projectName: string | null;
  /** bb's branch, or GitButler's virtual-branch summary for its workspace. */
  branchName: string | null;
  isActive: boolean;
  /** False while the thread is working or blocked on the user. */
  canPark: boolean;
  /** The `showProviderIcon` setting, on by default. */
  showProviderIcon: boolean;
  /** Every parent's children, grouped once per render rather than per card. */
  childrenByParent: ReadonlyMap<string, readonly PluginSidebarThread[]>;
  /** Which thread is open, so an ancestor never collapses away from it. */
  activeThreadId: string | null;
  childrenExpanded: boolean;
  onToggleChildren: () => void;
  onNavigate: () => void;
  onSettle: () => void;
  onSnooze: (snoozedUntil: number) => void;
  /** Quantized clock, so every card in one render agrees on "now". */
  now: number;
}) {
  const actions = useSidebarThreadActions();
  const { splitProps, layout } = useSidebarThreadSplit(thread.id);
  // Pointer history for the press in flight, so a click can tell a tap from
  // the end of a drag. Watched on `window`, because a drag that leaves the row
  // stops delivering moves to it — see the hook.
  const tap = useTapGesture();
  // Opt-in per row: this costs a git-host lookup, and threads sharing a
  // worktree share one.
  const { pullRequest } = useSidebarThreadPullRequest(thread.id);

  const childThreads = childrenByParent.get(thread.id) ?? EMPTY_CHILDREN;
  const descendants = descendantCount(childrenByParent, thread.id, CHILD_RAIL_DEPTH);
  const childListId = `gtd-sidebar-children-${thread.id}`;
  // Collapsing may hide rows; it may never hide the row you are standing on.
  // A child is pulled out of the flat list while its parent is visible, so a
  // collapsed ancestor is the only thing between the active thread and being
  // unreachable anywhere in the sidebar.
  const holdsActiveThread =
    activeThreadId !== null && hasDescendant(childrenByParent, thread.id, activeThreadId);
  const showChildren = childThreads.length > 0 && (childrenExpanded || holdsActiveThread);

  // The same two actions the hover buttons offer, so a touch device reaches
  // them by long press instead of a hover that will never happen.
  const snoozeUntilTomorrow = () => {
    const presets = resolveSnoozePresets(new Date());
    const tomorrow = presets.find((preset) => preset.id === "tomorrow");
    if (tomorrow) onSnooze(tomorrow.snoozedUntil);
  };

  return (
    <li className="list-none">
      {/* Wraps the CARD, not the whole item. The rail below is a sibling of
          this trigger on purpose: while it sat inside, a long press on a child
          row — the only way to reach park actions on touch — opened the
          PARENT's menu, whose items are all bound to the parent's id, delete
          included, and that one is recursive. */}
      <RowContextMenu
        thread={thread}
        park={
          canPark
            ? { onSnoozeUntilTomorrow: snoozeUntilTomorrow, onSettle }
            : undefined
        }
      >
        <div
          className={cn(
            "group/card relative rounded-md px-2.5 py-1.5 transition-colors",
            isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
            // A thread open in another pane gets a weaker tint than the active
            // row, so the two states stay distinguishable.
            !isActive && layout !== null && "bg-sidebar-accent/30",
          )}
        >
          {/* oxlint-disable-next-line jsx-a11y/anchor-is-valid -- must stay an
              anchor: the shortcut-target contract below and modifier-click
              split-open both depend on it. A button breaks each. */}
          <a
            // Both attributes, or bb's nine thread shortcuts stop finding rows.
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            href="#"
            aria-label={threadDisplayTitle(thread)}
            title={threadMetadataLabel(
              thread,
              projectName,
              branchName,
              provider?.displayName ?? null,
            )}
            {...splitProps}
            // Records where the press started and whether it wandered, then
            // hands the event straight to the host. Forwarding explicitly is
            // what keeps this from re-shadowing `splitProps.onPointerDown` the
            // way the old handler did — the spread is above, so anything
            // declared here wins and has to pass the event on itself.
            //
            // Nothing else happens on pointerdown: no preventDefault, no
            // stopPropagation, no navigation. That is deliberate. Doing work
            // here is what made the list unscrollable.
            onPointerDown={(event) => {
              tap.begin(event);
              splitProps.onPointerDown?.(event);
            }}
            // `click`, not `pointerdown`. Opening on pointerdown makes the row
            // fire the instant a finger lands on it, so on a touch screen every
            // attempt to scroll the list opens whichever thread the scroll
            // started on — the list becomes unscrollable. A click is only
            // synthesized when press and release land on the same element
            // without an intervening scroll, which is exactly the "did they
            // mean this row" test we want, and the browser makes it for free.
            //
            // This also stops overriding `splitProps.onPointerDown`. The spread
            // sits above, so the old handler — same event name, declared after
            // it — silently replaced the host's drag-to-split gesture on every
            // card. Moving to a different event lets both live: the host owns
            // the drag, this owns the tap. A drag that ends away from the row
            // fires no click, so dragging out to split no longer also navigates.
            onClick={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              // The click at the end of an aborted drag-to-split lands on the
              // row it started from, so the browser reports it as an ordinary
              // click. Spend it cancelling the drag instead of opening.
              if (!tap.consume(event.detail)) return;
              actions.open(thread.id, {
                split: event.metaKey || event.ctrlKey,
              });
              onNavigate();
            }}
            className="absolute inset-0 cursor-pointer rounded-md"
          />
          <div className="pointer-events-none relative flex h-5 items-center gap-1.5">
            <span
              className={cn(
                // Keep resting titles on the sidebar's own text ladder. The
                // active row earns the brighter accent foreground, while weight
                // alone still carries unread.
                "min-w-0 flex-1 truncate text-sm",
                isActive ? "text-sidebar-accent-foreground" : "text-sidebar-foreground",
                thread.isUnread && "font-medium",
              )}
            >
              {threadDisplayTitle(thread)}
            </span>
            {/* Status at rest, park actions on hover. Only the status yields,
                so the title never shifts. */}
            {canPark ? (
              <span className="pointer-events-auto hidden items-center gap-0.5 group-hover/card:flex">
                <ParkButton
                  label="Snooze until tomorrow"
                  icon="Clock"
                  // By id, never by index: "This evening" drops out of the
                  // list once 18:00 is under an hour away, so a positional
                  // pick silently becomes "Next week" every afternoon. Shared
                  // with the context-menu item so the two cannot disagree.
                  onActivate={snoozeUntilTomorrow}
                />
                <ParkButton label="Settle thread" icon="Check" onActivate={onSettle} />
              </span>
            ) : null}
            <span className={cn(STATUS_SLOT_CLASS, canPark && "group-hover/card:hidden")}>
              <StatusOrTime thread={thread} now={now} />
            </span>
          </div>
          {/* One step below the title, not half a step: at 10px the size drop
              alone does not carry the hierarchy, so the line also starts at the
              tint the provider glyph already uses. Segments that rank below the
              project dim further from here. */}
          {/* `overflow-hidden` is load-bearing, not tidiness. Everything after
              the project cell is `shrink-0`, and the scroll container above is
              `overflow-y-auto`, which computes `overflow-x` to `auto` — so a
              row that outgrows its card puts a horizontal scrollbar on the
              WHOLE sidebar and pushes the trailing glyphs outside the card's
              rounded background. Clipping here keeps the overflow local. */}
          <div className="pointer-events-none relative mt-1 flex h-4 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground/70">
            {/* Project and origin share this line now that the title has taken
                the one above. The project holds its full name and the origin
                yields: which repository a thread belongs to outranks which
                branch it sits on, and the branch is the one that grows without
                bound. The wrapper is the flexible cell either way, so a card
                missing both still holds the line's right side still. */}
            <span className="flex min-w-0 flex-1 items-center gap-1">
              {/* A fork carries its parent's history, so its title can repeat
                  one already in the list. The glyph is the only thing telling
                  the two apart at a glance. */}
              {thread.originKind === "fork" ? (
                <Icon
                  name="GitFork"
                  aria-label="Forked thread"
                  className="size-2.5 shrink-0 text-muted-foreground/40"
                />
              ) : null}
              {projectName ? <span className="min-w-0 truncate">{projectName}</span> : null}
              {projectName && (branchName || thread.host) ? (
                <span aria-hidden className="shrink-0 text-muted-foreground/40">
                  ·
                </span>
              ) : null}
              {/* Weighted rather than capped, so the project keeps its full
                  name whenever the line has room for both and only starts
                  truncating once this one has already given up everything. A
                  fixed cap on the project instead truncates it while slack
                  sits unused beside a short branch. Never `flex-1` either: a
                  branch that GREW would take that slack off the project.
                  Overflowing beyond zero is left alone — the project is
                  truncating by then, so this segment has nothing to show.

                  A thread without a worktree still runs somewhere, so the
                  machine takes the branch's place rather than leaving the
                  segment blank. */}
              {branchName ? (
                <span className="flex min-w-0 shrink-[9999] items-center gap-0.5 text-muted-foreground/50">
                  <Icon name="GitBranch" aria-hidden className="size-2.5 shrink-0" />
                  <span className="min-w-0 truncate font-mono">{branchName}</span>
                </span>
              ) : thread.host ? (
                <span className="flex min-w-0 shrink-[9999] items-center gap-0.5 text-muted-foreground/50">
                  <Icon name="Computer" aria-hidden className="size-2.5 shrink-0" />
                  <span className="min-w-0 truncate">{thread.host.name}</span>
                </span>
              ) : null}
            </span>
            {/* A thread with a worktree still runs somewhere, and where it runs
                decides whether its work survives this machine going to sleep.
                The branch segment above already spent its slack, so the machine
                keeps only its glyph here and its name in the row's tooltip. */}
            {branchName && thread.host ? (
              <Icon
                name="Computer"
                aria-label={`Runs on ${thread.host.name}`}
                className="size-2.5 shrink-0 text-muted-foreground/40"
              />
            ) : null}
            {/* The row's one hint that work is running underneath it. Without
                this a parent looks exactly like a leaf, and the only route to
                a child was to open the parent and find the header chip. */}
            <ChildThreadBadge
              threads={childThreads}
              descendants={descendants}
              expanded={showChildren}
              forced={holdsActiveThread && !childrenExpanded}
              onToggle={onToggleChildren}
              controlsId={childListId}
            />
            {/* Every counter, not just the two that used to fit: a thread
                running three background commands drew a bare spinner and no
                count, so the row said "busy" without saying with what.

                Grouped and shrinkable so five of them cannot shove the PR
                number and the provider glyph off the card. The project cell
                still gives up its width first; this yields second, and only a
                thread running all five kinds at once ever reaches it. */}
            <span className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden">
              {ACTIVITY_BADGES.map(({ key, icon, label }) =>
                thread.activity[key] > 0 ? (
                  <ActivityCount
                    key={key}
                    icon={icon}
                    label={label}
                    count={thread.activity[key]}
                  />
                ) : null,
              )}
            </span>
            {pullRequest ? (
              <a
                href={pullRequest.url}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => event.stopPropagation()}
                title={`${pullRequest.title}\n${pullRequestStatusLabel(pullRequest)}`}
                className={cn(
                  "relative shrink-0 font-mono hover:underline",
                  pullRequestToneClass(pullRequest),
                )}
              >
                #{pullRequest.number}
              </a>
            ) : null}
            {/* The age the trailing slot gave up. A glyph up there says the
                thread is blocked or busy but not for how long, and in an inbox
                sorted by entrance that is the number that decides whether to
                look: a question raised four minutes ago can wait, the same
                question from yesterday cannot. Sits directly under the glyph,
                so the two read as one column. */}
            {hasStatusGlyph(thread.indicator) ? (
              <span
                title={`Updated ${relativeTimeLabel(thread.updatedAt, now)} ago`}
                className="shrink-0 font-mono tabular-nums text-muted-foreground/50"
              >
                {relativeTimeLabel(thread.updatedAt, now)}
              </span>
            ) : null}
            {/* Drawn for every card or for none, never per thread, so the line
                keeps a fixed right edge whichever way the setting is set. */}
            {showProviderIcon ? (
              <ProviderGlyph providerId={thread.providerId} provider={provider} />
            ) : null}
          </div>
        </div>
      </RowContextMenu>
      {/* Outside the card, not inside it: the card's full-bleed anchor is
          `absolute inset-0`, so anything nested under it is covered by a link
          that swallows the click. A sibling keeps the child rows clickable
          without fighting the anchor for the stacking order. */}
      {showChildren ? (
          <div id={childListId}>
            <ChildThreadList
              threads={childThreads}
              childrenByParent={childrenByParent}
              activeThreadId={activeThreadId}
              now={now}
              onOpen={(childThreadId) => {
                actions.open(childThreadId);
                onNavigate();
              }}
            />
          </div>
        ) : null}
    </li>
  );
}

/** A stable empty array, so a childless card does not remount its list. */
const EMPTY_CHILDREN: readonly PluginSidebarThread[] = [];


function ParkButton({
  label,
  icon,
  onActivate,
}: {
  label: string;
  icon: Extract<IconName, "Clock" | "Check">;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      // `click` for the same reason the row uses it. These only appear on
      // hover, but a touch device can leave a hover state stuck after a tap,
      // and firing on pointerdown would then let a scroll that begins on this
      // button snooze or settle the thread — a mutation, not just a
      // navigation, and the worse half of the same bug.
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate();
      }}
      className="rounded p-0.5 text-muted-foreground hover:text-foreground"
    >
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}

/**
 * Colour the number by what the pull request wants from you, not by whether it
 * is open. `attention` is bb's own rolled-up answer, so a row can tint the link
 * without reading checks, review and mergeability itself. A state nobody has to
 * act on stays muted rather than inventing a sixth colour for the list.
 */
function pullRequestToneClass(pullRequest: PluginSidebarPullRequest): string {
  if (pullRequest.state === "merged") return "text-[color:var(--pr-merged)]";
  switch (pullRequest.attention) {
    case "checks_failed":
    case "conflicts":
    case "changes_requested":
    case "blocked":
      return "text-destructive-text";
    case "ready_to_merge":
      return "text-success-foreground";
    case "review_requested":
    case "checks_pending":
      return "text-muted-foreground";
    default:
      return "text-muted-foreground/60";
  }
}

const PULL_REQUEST_ATTENTION_LABEL: Record<PluginSidebarPullRequest["attention"], string> = {
  checks_failed: "Checks failed",
  checks_pending: "Checks running",
  changes_requested: "Changes requested",
  review_requested: "Review requested",
  conflicts: "Conflicts",
  blocked: "Blocked",
  draft: "Draft",
  ready_to_merge: "Ready to merge",
  merged: "Merged",
  closed: "Closed",
  none: "",
};

function pullRequestStatusLabel(pullRequest: PluginSidebarPullRequest): string {
  const attention = PULL_REQUEST_ATTENTION_LABEL[pullRequest.attention];
  const state = pullRequest.state.charAt(0).toUpperCase() + pullRequest.state.slice(1);
  return attention && attention !== state ? `${state} · ${attention}` : state;
}

/**
 * Everything the row had to drop to stay one line wide, as a native tooltip.
 *
 * The metadata line spends its width on the two or three facts that decide
 * whether to open a thread; the rest is still worth having when you stop to
 * ask. A `title` costs no dependency and no layout, and it is the one surface
 * that can hold a name the row truncated.
 */
function threadMetadataLabel(
  thread: PluginSidebarThread,
  projectName: string | null,
  branchName: string | null,
  providerName: string | null,
): string {
  const lines: string[] = [threadDisplayTitle(thread)];
  if (projectName) lines.push(`Project: ${projectName}`);
  if (thread.environment?.name) lines.push(`Environment: ${thread.environment.name}`);
  if (branchName) lines.push(`Branch: ${branchName}`);
  if (thread.host) lines.push(`Machine: ${thread.host.name}`);
  if (providerName) lines.push(`Provider: ${providerName}`);
  if (thread.originKind === "fork") lines.push("Forked from another thread");
  lines.push(`Updated ${relativeTimeLabel(thread.updatedAt, Date.now())} ago`);
  return lines.join("\n");
}

/**
 * The five live work counters bb reports, each with the glyph the status slot
 * already uses for that kind of work. Ordered loudest first: a workflow or an
 * agent is someone else's turn, while a plan or a goal is this thread's own
 * bookkeeping.
 */
const ACTIVITY_BADGES: readonly {
  key: keyof PluginSidebarThread["activity"];
  icon: Extract<IconName, "Workflow" | "UserRoundPlus" | "Terminal" | "ListTodo" | "Target">;
  label: string;
}[] = [
  { key: "workflows", icon: "Workflow", label: "workflows" },
  { key: "backgroundAgents", icon: "UserRoundPlus", label: "background agents" },
  { key: "backgroundCommands", icon: "Terminal", label: "background commands" },
  { key: "planMode", icon: "ListTodo", label: "plans" },
  { key: "goals", icon: "Target", label: "goals" },
];

function ActivityCount({
  icon,
  label,
  count,
}: {
  icon: IconName;
  label: string;
  count: number;
}) {
  return (
    <span
      aria-label={`${count} ${label}`}
      title={`${count} ${label}`}
      className="flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 font-mono text-2xs tabular-nums text-muted-foreground/70"
    >
      <Icon name={icon} aria-hidden className="size-2.5" />
      {count}
    </span>
  );
}
