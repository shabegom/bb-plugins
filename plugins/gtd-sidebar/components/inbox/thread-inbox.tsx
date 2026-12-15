import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useRpc,
  useSettings,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ProjectFilter, type FilterableProject } from "@/components/inbox/project-filter";
import { ThreadCard } from "@/components/inbox/thread-card";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { SlimRow, type SlimRowShelf } from "@/components/inbox/slim-row";
import type { gtdSidebarRpcContract } from "@/server";
import { useLifecycle } from "@/hooks/use-lifecycle";
import { useSettledThreads } from "@/hooks/use-settled-threads";
import { mergeSettledThreads, pendingSettledCount } from "@/lib/settled-threads";
import { TRAILING_GLYPH_BOX_CLASS } from "@/components/inbox/status-slot";
import { childThreadsByParent } from "@/lib/child-threads";
import {
  ACTIVE_SECTIONS,
  ACTIVE_SECTION_LABEL,
  type ActiveSection,
  type ActiveSectionOrder,
  hideChildrenOfVisibleParents,
  hideFilteredProjects,
  partitionActiveSections,
  partitionPinned,
  reconcileActiveSectionOrder,
  searchThreadsByTitle,
  sortByCreatedAtDescending,
  visibleInboxThreads,
} from "@/lib/inbox";
import { readWarmStartProviders, writeWarmStartProviders } from "@/lib/warm-start";
import { resolveSidebarBranchLabel } from "@/lib/gitbutler";
import { usePreferences } from "@/hooks/use-preferences";
import { partitionQuiet, quietDelayMs } from "@/lib/quiet";
import {
  decodeHiddenProjectIds,
  decodeExpandedParentIds,
  decodeOpenShelves,
  EXPANDED_PARENTS_KEY,
  encodeStringArray,
  HIDDEN_PROJECTS_KEY,
  OPEN_SHELVES_KEY,
  sameIds,
  withExpandedParent,
  type ShelfName,
} from "@/lib/preferences";

const EMPTY_STATE_CLASS = "px-2 py-6 text-center text-xs text-muted-foreground";
const GITBUTLER_REFRESH_MS = 30_000;

/**
 * The sidebar's scrolling list: cards grouped by who can act next.
 *
 * The host owns the New-thread button and the search field above it, so this
 * ships neither. It filters by the `searchQuery` prop and keeps only the one
 * control the host has no equivalent for: the project filter.
 */
export function ThreadInbox({ activeThreadId, onNavigate, searchQuery }: PluginThreadListProps) {
  const { status, threads: hostThreads, projects } = useSidebarThreads();
  const rpc = useRpc<typeof gtdSidebarRpcContract>();
  // One clock for every card in a render, quantized to the minute so the
  // labels do not disagree and do not churn on unrelated re-renders. It is
  // read first because the settled shelf's day-long window is cut against it.
  const [nowMinute, setNowMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const timer = setInterval(() => setNowMinute(Math.floor(Date.now() / 60_000)), 60_000);
    return () => clearInterval(timer);
  }, []);
  const now = nowMinute * 60_000;
  // The host reports no archived thread, and settling archives one. Everything
  // below — the shelves, the un-settle rule, search, the project filter — reads
  // this merged list so the settled shelf has rows to draw at all.
  const { threads: settledThreads, rowsPending: settledRowsPending } = useSettledThreads(now);
  const threads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );
  const lifecycle = useLifecycle(threads);
  // Seeded from the same cache the shelves use, and for the same reason: a
  // remount would otherwise draw every glyph from a fallback and swap it a
  // round trip later. Nothing gates on it — a fallback glyph is a different
  // pixel, not a different layout.
  const [providerInfoById, setProviderInfoById] = useState<ReadonlyMap<string, ProviderGlyphInfo>>(
    () => new Map((readWarmStartProviders() ?? []).map((provider) => [provider.id, provider])),
  );
  // Read once here rather than per card, and compared against `false` rather
  // than coerced: `values` is undefined while the settings load, and each of
  // these is on by default, so anything that is not an explicit "off" draws
  // the element. That way the common case never flashes it on and off.
  const { values: settingValues } = useSettings();
  const showProviderIcon = settingValues?.showProviderIcon !== false;
  const showProjectName = settingValues?.showProjectName !== false;
  const showBranchName = settingValues?.showBranchName !== false;
  const rememberOpenShelves = settingValues?.rememberOpenShelves !== false;
  const hideProjectsWithNoThreads = settingValues?.hideProjectsWithNoThreads !== false;
  const autoQuiet = settingValues?.autoQuiet !== false;
  // `quietAfter` is a select, so its value is a string. The parser is total,
  // so an unset or unrecognised value is the default rather than a throw.
  const quietDelay = quietDelayMs(
    typeof settingValues?.quietAfter === "string" ? settingValues.quietAfter : undefined,
  );

  const preferences = usePreferences();
  const hiddenProjectIds = useMemo(
    () => decodeHiddenProjectIds(preferences.values.get(HIDDEN_PROJECTS_KEY)),
    [preferences.values],
  );
  const hiddenProjectIdSet = useMemo(() => new Set(hiddenProjectIds), [hiddenProjectIds]);
  const setHiddenProjectIds = useCallback(
    (next: readonly string[]) => {
      if (sameIds(hiddenProjectIds, [...new Set(next)].sort())) return;
      preferences.set(HIDDEN_PROJECTS_KEY, encodeStringArray(next));
    },
    [hiddenProjectIds, preferences],
  );

  const gitButlerEnvironmentIds = useMemo(
    () =>
      [
        ...new Set(
          threads.flatMap((thread) => {
            const environment = thread.environment;
            return environment?.workspaceDisplayKind === "other" && environment.id !== null
              ? [environment.id]
              : [];
          }),
        ),
      ].sort(),
    [threads],
  );
  const gitButlerEnvironmentKey = gitButlerEnvironmentIds.join("\u0000");
  const [gitButlerLabels, setGitButlerLabels] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );

  useEffect(() => {
    if (gitButlerEnvironmentKey.length === 0) {
      setGitButlerLabels(new Map());
      return;
    }

    const environmentIds = gitButlerEnvironmentKey.split("\u0000");
    let cancelled = false;
    const refresh = async () => {
      try {
        const result = await rpc.call("listEnvironmentBranches", { environmentIds });
        if (!cancelled) {
          setGitButlerLabels(
            new Map(
              result.environments.map((environment) => [
                environment.environmentId,
                environment.label,
              ]),
            ),
          );
        }
      } catch {
        // Keep the last known virtual branch. The host may reconnect before
        // the next bounded refresh, and bb's own label remains the fallback.
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), GITBUTLER_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [gitButlerEnvironmentKey, rpc]);

  useEffect(() => {
    let cancelled = false;
    const loadProviderInfo = async () => {
      try {
        const result = await rpc.call("listProviders", {});
        if (!cancelled) {
          setProviderInfoById(new Map(result.providers.map((provider) => [provider.id, provider])));
          writeWarmStartProviders(result.providers);
        }
      } catch {
        // Provider metadata only improves the glyph. Keep the built-in and
        // neutral fallbacks if the host cannot supply it.
      }
    };
    void loadProviderInfo();
    return () => {
      cancelled = true;
    };
  }, [rpc]);
  // Session-local shelf state, used when "Remember which shelves are open" is
  // off. Kept mounted either way so that turning the setting off does not
  // reach for a hook that was not called on the previous render.
  const [sessionOpenShelves, setSessionOpenShelves] = useState<readonly ShelfName[]>([]);
  const storedOpenShelves = useMemo(
    () => decodeOpenShelves(preferences.values.get(OPEN_SHELVES_KEY)),
    [preferences.values],
  );
  const openShelves = rememberOpenShelves ? storedOpenShelves : sessionOpenShelves;
  const toggleShelf = useCallback(
    (shelf: ShelfName) => {
      const next = openShelves.includes(shelf)
        ? openShelves.filter((name) => name !== shelf)
        : [...openShelves, shelf];
      if (rememberOpenShelves) preferences.set(OPEN_SHELVES_KEY, encodeStringArray(next));
      else setSessionOpenShelves(next);
    },
    [openShelves, preferences, rememberOpenShelves],
  );
  const showQuiet = openShelves.includes("quiet");
  const showSnoozed = openShelves.includes("snoozed");
  const showSettled = openShelves.includes("settled");

  // Grouped once for the whole render, before search, child-hiding and Quiet —
  // none of which mean a thread stopped being its parent's child, and grouping
  // after any of them would make a parent's own children vanish from under it.
  //
  // The project filter is the exception, and it is applied. That filter is the
  // user naming projects they do not want to see, so a rail is not entitled to
  // draw a row from one: a child can sit in a different project from its
  // parent, and it would arrive with no way to filter or explain it.
  const childrenByParent = useMemo(
    () => childThreadsByParent(hideFilteredProjects(threads, hiddenProjectIdSet)),
    [hiddenProjectIdSet, threads],
  );

  // Which parents have their child list open. Stored beside the shelves and
  // for the same reason: a disclosure the user opened on the laptop is still
  // open on the phone, and a remount is not a reason to re-collapse it.
  const expandedParentIds = useMemo(
    () => decodeExpandedParentIds(preferences.values.get(EXPANDED_PARENTS_KEY)),
    [preferences.values],
  );
  const expandedParentIdSet = useMemo(() => new Set(expandedParentIds), [expandedParentIds]);
  const toggleChildren = useCallback(
    (threadId: string) => {
      const next = expandedParentIdSet.has(threadId)
        ? expandedParentIds.filter((id) => id !== threadId)
        : withExpandedParent(expandedParentIds, threadId, (id) => childrenByParent.has(id));
      preferences.set(EXPANDED_PARENTS_KEY, encodeStringArray(next));
    },
    [childrenByParent, expandedParentIds, expandedParentIdSet, preferences],
  );

  const projectNameById = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  /**
   * The rows in the filter menu.
   *
   * Counted against the inbox-visible set BEFORE the project filter and before
   * search: a hidden project must still show how much it is hiding (otherwise
   * every hidden row reads "0" and the filter looks broken), and a project
   * must not vanish from the menu while you type in the search box.
   *
   * A project the user has hidden is always listed even when it is empty and
   * "Hide empty projects" is on. Dropping it would stove in the only way back
   * — the filter would be holding threads out of view with no row left to
   * un-check.
   */
  const filterableProjects = useMemo<FilterableProject[]>(() => {
    const inboxThreads = visibleInboxThreads(threads, lifecycle.parkedThreadIds);
    const countByProjectId = new Map<string, number>();
    for (const thread of inboxThreads) {
      countByProjectId.set(thread.projectId, (countByProjectId.get(thread.projectId) ?? 0) + 1);
    }
    return projects
      .map((project) => ({
        id: project.id,
        name: project.name,
        threadCount: countByProjectId.get(project.id) ?? 0,
      }))
      .filter(
        (project) =>
          !hideProjectsWithNoThreads ||
          project.threadCount > 0 ||
          hiddenProjectIdSet.has(project.id),
      );
  }, [hiddenProjectIdSet, hideProjectsWithNoThreads, lifecycle.parkedThreadIds, projects, threads]);

  // Entrance order observes the whole active, unpinned set. The project filter,
  // search, and child hiding are presentation filters; applying them here
  // would make hiding and showing a row look like a new section entrance.
  const activeUnpinned = useMemo(
    () =>
      visibleInboxThreads(threads, lifecycle.parkedThreadIds).filter(
        (thread) => !thread.isPinned && lifecycle.shelfFor(thread) === "active",
      ),
    [lifecycle, threads],
  );
  const activeSectionOrderRef = useRef<ActiveSectionOrder | null>(null);
  const activeSectionOrder = reconcileActiveSectionOrder(
    activeSectionOrderRef.current,
    activeUnpinned,
  );
  activeSectionOrderRef.current = activeSectionOrder;

  const { pinned, activeSections, quiet, snoozed, settled } = useMemo(() => {
    const shown = hideFilteredProjects(
      // Settling archives the thread in bb, so the parked set is what keeps
      // the settled shelf from filtering itself away.
      visibleInboxThreads(threads, lifecycle.parkedThreadIds),
      hiddenProjectIdSet,
    );
    // Children live in their parent's header chip instead of the flat list;
    // an orphan whose parent is not on screen stays here.
    const matched = searchThreadsByTitle(hideChildrenOfVisibleParents(shown), searchQuery);
    const active: typeof matched = [];
    const onSnoozeShelf: typeof matched = [];
    const onSettledShelf: typeof matched = [];
    for (const thread of matched) {
      const shelf = lifecycle.shelfFor(thread);
      if (shelf === "snoozed") onSnoozeShelf.push(thread);
      else if (shelf === "settled") onSettledShelf.push(thread);
      else active.push(thread);
    }
    const split = partitionPinned(active);
    // Quiet comes out of the unpinned active set only. It is a presentation
    // rule like search and the project filter, so — like them — it runs after
    // the entrance order above has already observed the whole active set: a
    // thread going quiet must not read as a section exit and reshuffle the
    // rows that stay.
    const { loud, quiet } = autoQuiet
      ? partitionQuiet(split.inbox, {
          now,
          delayMs: quietDelay,
          activeThreadId,
          childrenByParent,
        })
      : { loud: split.inbox, quiet: [] as typeof split.inbox };
    return {
      pinned: sortByCreatedAtDescending(split.pinned),
      activeSections: partitionActiveSections(loud, activeSectionOrder),
      quiet: sortByCreatedAtDescending(quiet),
      // Soonest wake first: "what comes back next" is the shelf's question.
      snoozed: [...onSnoozeShelf].sort(
        (left, right) => (lifecycle.wakeAtFor(left) ?? 0) - (lifecycle.wakeAtFor(right) ?? 0),
      ),
      settled: sortByCreatedAtDescending(onSettledShelf),
    };
  }, [
    activeSectionOrder,
    activeThreadId,
    autoQuiet,
    childrenByParent,
    hiddenProjectIdSet,
    lifecycle,
    now,
    quietDelay,
    searchQuery,
    threads,
  ]);

  // The settled shelf's rows arrive on a second and slower read, while the
  // lifecycle rows naming those same threads are already warm. Counting them is
  // what lets the collapsed header draw itself on the first frame instead of
  // popping in a round trip late — and, because the total below is what decides
  // the empty state, it is also the only thing standing between a user whose
  // threads are all settled and a "No threads yet" that is simply false.
  //
  // Only while that read still owes an answer. Once one has resolved, a row it
  // did not bring back is a row it CANNOT bring back — a thread deleted while
  // the plugin was stopped, or one sitting past the backend's archived-listing
  // cap — and counting those past the round trip would leave a header standing
  // over a list nothing will ever fill.
  //
  // A search or a project filter suppresses it. The count is global and knows
  // neither a title nor a project, so drawing it under a filter would claim
  // matches this frame cannot back up; falling to zero there leaves the filter
  // behaving exactly as it did before.
  const pendingSettled = useMemo(() => {
    if (!settledRowsPending) return 0;
    if (searchQuery.trim().length > 0 || hiddenProjectIdSet.size > 0) return 0;
    return pendingSettledCount(
      lifecycle.parkedRows.values(),
      new Set(threads.map((thread) => thread.id)),
      now,
    );
  }, [hiddenProjectIdSet, lifecycle.parkedRows, now, searchQuery, settledRowsPending, threads]);

  const activeTotal = ACTIVE_SECTIONS.reduce(
    (total, section) => total + activeSections[section].length,
    0,
  );
  const shelvedTotal =
    pinned.length +
    activeTotal +
    quiet.length +
    snoozed.length +
    settled.length +
    pendingSettled;

  // One card, however it is reached. Five sections render the same row, and
  // the props below are long enough that copying them per section is how they
  // drift apart.
  const renderCard = (thread: PluginSidebarThread) => (
    <ThreadCard
      key={thread.id}
      thread={thread}
      provider={providerInfoById.get(thread.providerId)}
      showProviderIcon={showProviderIcon}
      projectName={showProjectName ? (projectNameById.get(thread.projectId) ?? null) : null}
      branchName={
        showBranchName
          ? resolveSidebarBranchLabel(
              thread.environment?.branchName ?? null,
              thread.environment?.id ?? null,
              gitButlerLabels,
            )
          : null
      }
      isActive={thread.id === activeThreadId}
      canPark={lifecycle.canPark(thread)}
      childrenByParent={childrenByParent}
      activeThreadId={activeThreadId}
      childrenExpanded={expandedParentIdSet.has(thread.id)}
      onToggleChildren={() => toggleChildren(thread.id)}
      onNavigate={onNavigate}
      onSettle={() => lifecycle.settle(thread.id)}
      onSnooze={(until) => lifecycle.snooze(thread.id, until)}
      now={now}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The one control the host has no equivalent for. Everything else in
          the chrome above — New thread, search — is bb's and stays bb's. */}
      <div className="flex shrink-0 items-center gap-1 px-2 pb-0.5">
        <ProjectFilter
          projects={filterableProjects}
          hiddenProjectIds={hiddenProjectIdSet}
          disabled={preferences.isLoading}
          onToggleProject={(projectId, visible) =>
            setHiddenProjectIds(
              visible
                ? hiddenProjectIds.filter((id) => id !== projectId)
                : [...hiddenProjectIds, projectId],
            )
          }
          onShowAll={() => setHiddenProjectIds([])}
          onShowOnly={(projectId) =>
            setHiddenProjectIds(
              filterableProjects
                .map((project) => project.id)
                .filter((id) => id !== projectId),
            )
          }
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {/* Five outcomes, and the order carries the argument. The unready one
            renders nothing rather than "No threads yet" — bb's threads are
            already here, so what is still missing is this plugin's own rows,
            and a false empty state is worse than a blank moment. It comes
            after the error branch so a failed thread query still says so, and
            it is reached whenever nothing seeded the shelves: a first-ever
            run, a cleared origin, or any browser with web storage switched
            off or partitioned, where the seed misses on every page load.
            `shelvesReady`'s own deadline is behind all of them.

            There is deliberately no second gate for the settled rows. The
            shelves are ready by then, so waiting on the slower read would blank
            pinned and active sections, and snoozed — every one of them already
            in hand — to protect one line at the bottom, and any wait bounded
            enough not to hang the sidebar ends by opening on the same false
            empty state it postponed. `shelvedTotal` counts the settled rows
            still in flight instead. That closes this branch outright on a
            cache HIT: the rows are already there, so a user whose threads are
            all settled has a non-zero total from the first frame. On a MISS it
            only shortens the exposure — there is nothing to count, so once
            `SHELF_GATE_MS` gives up on a `listLifecycle` still in flight the
            branch is reachable again and says "No threads yet" until that read
            lands. Nothing short of the seed can close it there: on a cold
            origin the plugin knows nothing about this user at all. */}
        {status === "loading" ? null : status === "error" ? (
          // `output` is for calculation results; a polite live region for a
          // status message is exactly what `role="status"` is for.
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
          <p role="status" className={EMPTY_STATE_CLASS}>
            Could not load threads.
          </p>
        ) : !lifecycle.shelvesReady ? null : shelvedTotal === 0 ? (
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role
          <p role="status" className={EMPTY_STATE_CLASS}>
            {searchQuery.trim() ? "No threads found" : "No threads yet"}
          </p>
        ) : (
          <>
            {pinned.length > 0 ? (
              <Shelf label="Pinned">{pinned.map(renderCard)}</Shelf>
            ) : null}
            {/* One shelf per state, in ACTIVE_SECTIONS order — urgency first.
                Empty ones draw nothing, so a calm inbox is still one short
                list rather than five headers over nothing. */}
            {ACTIVE_SECTIONS.map((section) =>
              activeSections[section].length > 0 ? (
                <Shelf
                  key={section}
                  label={ACTIVE_SECTION_LABEL[section]}
                  tone={ACTIVE_SECTION_TONE[section]}
                >
                  {activeSections[section].map(renderCard)}
                </Shelf>
              ) : null,
            )}
            {/* Above the shelves the user filled themselves: this one fills
                itself, so it is the nearest thing to the live list. */}
            <ParkedShelf
              label="Quiet"
              threads={quiet}
              expanded={showQuiet}
              onToggle={() => toggleShelf("quiet")}
              shelf="quiet"
              bulkAction={{ label: "Settle", run: lifecycle.settleMany }}
              activeThreadId={activeThreadId}
              lifecycle={lifecycle}
              onNavigate={onNavigate}
              now={now}
            />
            <ParkedShelf
              label="Snoozed"
              threads={snoozed}
              expanded={showSnoozed}
              onToggle={() => toggleShelf("snoozed")}
              shelf="snoozed"
              bulkAction={{ label: "Wake", run: lifecycle.unsnoozeMany }}
              activeThreadId={activeThreadId}
              lifecycle={lifecycle}
              onNavigate={onNavigate}
              now={now}
            />
            <ParkedShelf
              label="Settled"
              threads={settled}
              pendingCount={pendingSettled}
              expanded={showSettled}
              onToggle={() => toggleShelf("settled")}
              shelf="settled"
              activeThreadId={activeThreadId}
              lifecycle={lifecycle}
              onNavigate={onNavigate}
              now={now}
            />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A collapsed shelf of parked threads. The header stays while anything is
 * parked — the count is the whole footprint when collapsed — and the shelf
 * vanishes entirely at zero. A thread whose row has not arrived counts as
 * parked: this shelf is the only place it can be, and a header that turned up a
 * round trip later would be the flicker the count exists to remove.
 */
function ParkedShelf({
  label,
  threads,
  pendingCount = 0,
  expanded,
  onToggle,
  shelf,
  bulkAction,
  activeThreadId,
  lifecycle,
  onNavigate,
  now,
}: {
  label: string;
  threads: readonly PluginSidebarThread[];
  /**
   * Threads this shelf owns whose rows have not arrived yet. Only the settled
   * shelf has a second, slower source to wait on, so only it passes one, and it
   * falls to zero the moment that read answers — with the rows, or without the
   * ones it turns out it cannot resolve. Expanding inside that window draws a
   * header over an empty list, costing one line of nothing and a second click.
   *
   * "That window" is a round trip only while the read is answering. A backend
   * that cannot list archived threads at all never answers, and the header then
   * stands over an empty list for as long as the rows stay inside the settled
   * window. That is the deliberate direction: the alternative is telling a user
   * whose threads are all settled that they have none.
   */
  pendingCount?: number;
  expanded: boolean;
  onToggle: () => void;
  shelf: SlimRowShelf;
  /** Optional "clear this shelf" action, drawn in the header while open. */
  bulkAction?: { label: string; run: (threadIds: string[]) => void };
  activeThreadId: string | null;
  lifecycle: ReturnType<typeof useLifecycle>;
  onNavigate: () => void;
  /** Quantized clock, shared by every row — never a fresh read, which a
   * seeded first paint could now disagree with. */
  now: number;
}) {
  const count = threads.length + pendingCount;
  if (count === 0) return null;
  return (
    <section aria-label={label}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        // Padded like a card, so the chevron ends on the same right edge as
        // every row's status and provider glyph. `cursor-pointer` is explicit
        // because Tailwind v4's preflight gives a button `cursor: default`,
        // and the whole header is the hit target for collapsing the shelf.
        className="mt-2 flex w-full cursor-pointer items-center gap-2 px-2.5 pb-0.5 text-left"
      >
        <span className="text-2xs font-medium text-muted-foreground/70">
          {expanded ? label : `${label} (${count})`}
        </span>
        <span className="h-px flex-1 bg-sidebar-border" />
        {/* Only while the shelf is OPEN. A bulk action that archives a shelf
            you cannot see is a click away from clearing work you never looked
            at; requiring the shelf to be expanded means the rows it is about
            to take are on screen when you press it. The count is in the label
            for the same reason — "Settle 12" is a different decision from
            "Settle 2", and the button should say which one it is. */}
        {expanded && bulkAction !== undefined && threads.length > 0 ? (
          <button
            type="button"
            onClick={(event) => {
              // The header is itself a button that collapses the shelf.
              event.preventDefault();
              event.stopPropagation();
              bulkAction.run(threads.map((thread) => thread.id));
            }}
            className="shrink-0 rounded px-1 py-0.5 text-2xs text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {bulkAction.label} {threads.length}
          </button>
        ) : null}
        <span className={TRAILING_GLYPH_BOX_CLASS}>
          <Icon
            name="ChevronDown"
            className={cn(
              "size-3 text-muted-foreground/70 transition-transform",
              expanded && "rotate-180",
            )}
          />
        </span>
      </button>
      {expanded ? (
        <ul className="flex flex-col gap-0.5">
          {threads.map((thread) => (
            <SlimRow
              key={thread.id}
              thread={thread}
              isActive={thread.id === activeThreadId}
              shelf={shelf}
              wakeAt={lifecycle.wakeAtFor(thread)}
              now={now}
              onNavigate={onNavigate}
              onTrailingAction={() => {
                // Quiet is the only shelf whose action is not an undo: the
                // sidebar put the thread here, so there is nothing to take
                // back, and settling is the decision the row invites.
                if (shelf === "quiet") lifecycle.settle(thread.id);
                else if (shelf === "snoozed") lifecycle.unsnooze(thread.id);
                else lifecycle.unsettle(thread.id);
              }}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * One tone per active section, borrowed from the glyph that section's threads
 * already carry — the failure icon is `text-destructive`, so the Failed band
 * is too. Idle keeps the plain muted label: it is the section a thread lands
 * in when there is nothing to say about it, and colouring it would say
 * something.
 */
const ACTIVE_SECTION_TONE: Partial<Record<ActiveSection, string>> = {
  failed: "text-destructive",
  "needs-you": "text-amber-600 dark:text-amber-400",
  running: "text-sky-600 dark:text-sky-400",
  unread: "text-foreground/70",
};

function Shelf({
  label,
  tone,
  children,
}: {
  label: string | null;
  /** The section's own colour, for the five that have one. */
  tone?: string;
  children: React.ReactNode;
}) {
  return (
    // A named section is exposed as a landmark region; an unnamed one is not,
    // which is exactly right for the single unlabelled inbox list.
    <section {...(label ? { "aria-label": label } : {})}>
      {label ? (
        <h2 className={cn("flex items-center gap-2 px-2.5 pb-0.5 pt-2")}>
          {/* The header is the only thing saying which section a row is in,
              and it scrolls away. Colour is what a row keeps once it has: the
              label and its rule share one tone, so the band a card sits under
              is still readable from the card. */}
          <span className={cn("text-2xs font-medium", tone ?? "text-muted-foreground/70")}>
            {label}
          </span>
          <span
            className={cn(
              "h-px flex-1",
              tone ? cn(tone, "bg-current opacity-25") : "bg-sidebar-border",
            )}
          />
        </h2>
      ) : null}
      {/* Cards need a real gap, not a hairline: their own padding is 6px, so a
          1px seam let two stacked cards read as one block. Slim rows below get
          less — a single centred line already carries its own air. */}
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  );
}
