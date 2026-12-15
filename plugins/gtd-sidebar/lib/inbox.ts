import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { isThreadWorking } from "./lifecycle.ts";

/**
 * The static sort for user-controlled shelves: newest thread on top.
 *
 * Ties break on id so the order is total and stable across renders.
 */
export function sortByCreatedAtDescending<
  T extends { readonly id: string; readonly createdAt: number },
>(threads: readonly T[]): T[] {
  return [...threads].sort(
    (left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id),
  );
}

/**
 * The five states an active thread can be in, in the order a person cares.
 *
 * This replaces a two-way split ("Next Action" / "Waiting") that answered only
 * "can I act". Two things were wrong with it. "Waiting" never said who was
 * waiting for whom — it meant the AGENT was busy, which reads as the opposite.
 * And "Next Action" was three different situations wearing one label: a run
 * that FAILED, a question the agent is blocked on, and a finished turn nobody
 * has read yet all sat beside threads that were merely dormant.
 */
export type ActiveSection = "failed" | "needs-you" | "running" | "unread" | "idle";

/** Section order, and therefore render order: most urgent first. */
export const ACTIVE_SECTIONS: readonly ActiveSection[] = [
  "failed",
  "needs-you",
  "running",
  "unread",
  "idle",
];

/** What each section is called on screen. */
export const ACTIVE_SECTION_LABEL: Record<ActiveSection, string> = {
  failed: "Failed",
  "needs-you": "Needs you",
  running: "Running",
  unread: "Unread",
  idle: "Idle",
};

/**
 * Which state a thread is in. Total, and ordered by priority rather than by
 * field, because several can be true at once.
 *
 * Failure outranks everything: a run that errored is the one case where the
 * thread has stopped and will not start again on its own. A pending question
 * outranks live work, because an agent that is still running a background task
 * while blocked on an answer is still blocked on the answer. Work outranks
 * unread, because a thread mid-flight has nothing settled to read yet — the
 * unread turn it eventually produces is what puts it in `unread` afterwards.
 */
export function activeSectionFor(thread: PluginSidebarThread): ActiveSection {
  if (thread.indicator === "unread-error") return "failed";
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return "needs-you";
  if (isThreadWorking(thread)) return "running";
  if (thread.isUnread) return "unread";
  return "idle";
}

interface ActiveSectionOrderEntry {
  section: ActiveSection;
  sequence: number;
}

/**
 * Mounted-list entrance order for the two active sections.
 *
 * The SDK has no historical section-entry timestamp. `updatedAt` is therefore
 * only the deterministic first-mount seed and batch tie-breaker; after that,
 * sequence changes only when a thread enters a section.
 */
export interface ActiveSectionOrder {
  entries: ReadonlyMap<string, ActiveSectionOrderEntry>;
  nextSequence: number;
}

function compareInitialEntrance(left: PluginSidebarThread, right: PluginSidebarThread): number {
  return (
    left.updatedAt - right.updatedAt ||
    left.createdAt - right.createdAt ||
    left.id.localeCompare(right.id)
  );
}

/**
 * Reconcile every active, unpinned thread against its mounted-list order.
 *
 * Callers must pass the unfiltered active set. The project filter, search, and child
 * hiding affect presentation only and must not look like section exits.
 */
export function reconcileActiveSectionOrder(
  current: ActiveSectionOrder | null,
  threads: readonly PluginSidebarThread[],
): ActiveSectionOrder {
  const entries = new Map<string, ActiveSectionOrderEntry>();
  const entrants: PluginSidebarThread[] = [];
  let nextSequence = current?.nextSequence ?? 0;

  for (const thread of threads) {
    const section = activeSectionFor(thread);
    const existing = current?.entries.get(thread.id);
    if (existing?.section === section) entries.set(thread.id, existing);
    else entrants.push(thread);
  }

  entrants.sort(compareInitialEntrance);
  for (const thread of entrants) {
    entries.set(thread.id, {
      section: activeSectionFor(thread),
      sequence: nextSequence++,
    });
  }

  return { entries, nextSequence };
}

/**
 * Split visible active threads by section, each retaining its mounted entrance
 * order. Every section is present, empty ones included, so a caller can render
 * {@link ACTIVE_SECTIONS} in order without checking for holes.
 */
export function partitionActiveSections(
  threads: readonly PluginSidebarThread[],
  order: ActiveSectionOrder,
): Record<ActiveSection, PluginSidebarThread[]> {
  const sections = Object.fromEntries(
    ACTIVE_SECTIONS.map((section) => [section, [] as PluginSidebarThread[]]),
  ) as Record<ActiveSection, PluginSidebarThread[]>;
  for (const thread of threads) sections[activeSectionFor(thread)].push(thread);
  const byEntrance = (left: PluginSidebarThread, right: PluginSidebarThread) =>
    (order.entries.get(left.id)?.sequence ?? Number.MAX_SAFE_INTEGER) -
      (order.entries.get(right.id)?.sequence ?? Number.MAX_SAFE_INTEGER) ||
    left.id.localeCompare(right.id);
  for (const section of ACTIVE_SECTIONS) sections[section].sort(byEntrance);
  return sections;
}

export function threadDisplayTitle(thread: PluginSidebarThread): string {
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  return fallback ? fallback : "Untitled thread";
}

/** Substring match on the visible title only, preserving the incoming order. */
export function searchThreadsByTitle(
  threads: readonly PluginSidebarThread[],
  query: string,
): PluginSidebarThread[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [...threads];
  return threads.filter((thread) => threadDisplayTitle(thread).toLowerCase().includes(normalized));
}

/**
 * Every thread except the ones whose project the user filtered out.
 *
 * Subtractive, not selective: the user names what they do not want to see, and
 * a project that appears later — a new checkout, a first thread in a project
 * that had none — is visible without being chosen. Choosing what to include
 * has the opposite failure, where the useful new thing is silently absent
 * until someone notices and opts in.
 */
export function hideFilteredProjects(
  threads: readonly PluginSidebarThread[],
  hiddenProjectIds: ReadonlySet<string>,
): PluginSidebarThread[] {
  if (hiddenProjectIds.size === 0) return [...threads];
  return threads.filter((thread) => !hiddenProjectIds.has(thread.projectId));
}

/**
 * Archived threads never belong in the inbox — except the ones this plugin
 * parked, which it archives itself.
 *
 * Settling a thread archives it in bb, so leaving the flag alone to decide
 * visibility would empty the settled shelf the instant anything landed on it.
 * A parked row is the plugin saying "I put it there", and that outranks the
 * archive it set.
 */
export function visibleInboxThreads(
  threads: readonly PluginSidebarThread[],
  parkedThreadIds: ReadonlySet<string>,
): PluginSidebarThread[] {
  return threads.filter((thread) => !thread.isArchived || parkedThreadIds.has(thread.id));
}

/** Pinned first (they are the user's own ordering), then the static sort. */
export function partitionPinned(threads: readonly PluginSidebarThread[]): {
  pinned: PluginSidebarThread[];
  inbox: PluginSidebarThread[];
} {
  const pinned: PluginSidebarThread[] = [];
  const inbox: PluginSidebarThread[] = [];
  for (const thread of threads) {
    (thread.isPinned ? pinned : inbox).push(thread);
  }
  return { pinned, inbox };
}

/**
 * Child threads leave the flat list and live in their parent's header chip
 * instead — a flat inbox has nowhere to nest them.
 *
 * A child is only hidden when its parent is actually on screen. An orphan
 * (parent archived, deleted, or filtered out by the project filter) stays in
 * the list, because hiding it would make it unreachable everywhere.
 */
export function hideChildrenOfVisibleParents(
  threads: readonly PluginSidebarThread[],
): PluginSidebarThread[] {
  const visibleIds = new Set(threads.map((thread) => thread.id));
  return threads.filter(
    (thread) => thread.parentThreadId === null || !visibleIds.has(thread.parentThreadId),
  );
}

/**
 * The parent of one thread, or null when the thread is a root, when the id is
 * unknown, or when the parent row is gone (deleted). The parent may be
 * archived or in another project: the flat list hides those, but the child
 * still needs a way back to them.
 */
export function parentOf(
  threads: readonly PluginSidebarThread[],
  threadId: string,
): PluginSidebarThread | null {
  const thread = threads.find((candidate) => candidate.id === threadId);
  const parentThreadId = thread?.parentThreadId;
  if (!parentThreadId) return null;
  return threads.find((candidate) => candidate.id === parentThreadId) ?? null;
}

/** The children of one thread, oldest first (the order they were spawned). */
export function childrenOf(
  threads: readonly PluginSidebarThread[],
  parentThreadId: string,
): PluginSidebarThread[] {
  return threads
    .filter((thread) => thread.parentThreadId === parentThreadId)
    .sort((left, right) => left.createdAt - right.createdAt);
}
