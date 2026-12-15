import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  activeSectionFor,
  childrenOf,
  hideFilteredProjects,
  hideChildrenOfVisibleParents,
  parentOf,
  partitionActiveSections,
  partitionPinned,
  reconcileActiveSectionOrder,
  searchThreadsByTitle,
  sortByCreatedAtDescending,
  threadDisplayTitle,
  visibleInboxThreads,
} from "../lib/inbox.ts";

function thread(overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_1",
    title: "A thread",
    titleFallback: null,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    isArchived: false,
    environment: null,
    host: null,
    createdAt: 100,
    updatedAt: 100,
    lastReadAt: 100,
    latestAttentionAt: 100,
    ...overrides,
  };
}

describe("sortByCreatedAtDescending", () => {
  it("puts the newest thread first", () => {
    const ordered = sortByCreatedAtDescending([
      thread({ id: "a", createdAt: 1 }),
      thread({ id: "b", createdAt: 3 }),
      thread({ id: "c", createdAt: 2 }),
    ]);
    assert.deepEqual(
      ordered.map((t) => t.id),
      ["b", "c", "a"],
    );
  });

  // This static sort still owns pinned and settled shelves. Activity must not
  // move a row inside either one.
  it("ignores activity and update time", () => {
    const before = [
      thread({ id: "a", createdAt: 2, updatedAt: 1 }),
      thread({ id: "b", createdAt: 1, updatedAt: 999, indicator: "runtime" }),
    ];
    assert.deepEqual(
      sortByCreatedAtDescending(before).map((t) => t.id),
      ["a", "b"],
    );
  });

  it("breaks ties on id so the order is stable", () => {
    const ordered = sortByCreatedAtDescending([
      thread({ id: "b", createdAt: 5 }),
      thread({ id: "a", createdAt: 5 }),
    ]);
    assert.deepEqual(
      ordered.map((t) => t.id),
      ["a", "b"],
    );
  });

  it("does not mutate its input", () => {
    const input = [thread({ id: "a", createdAt: 1 }), thread({ id: "b", createdAt: 2 })];
    sortByCreatedAtDescending(input);
    assert.deepEqual(
      input.map((t) => t.id),
      ["a", "b"],
    );
  });
});

describe("active sections", () => {
  it("separates the states the old two-way split ran together", () => {
    // A read, dormant thread. Nobody is acting on it.
    assert.equal(activeSectionFor(thread()), "idle");
    // A finished turn nobody has read: the thing most worth surfacing, and
    // previously indistinguishable from the dormant case above.
    assert.equal(activeSectionFor(thread({ isUnread: true })), "unread");
    // A run that errored. It has stopped and will not restart on its own.
    assert.equal(activeSectionFor(thread({ indicator: "unread-error" })), "failed");
    assert.equal(activeSectionFor(thread({ indicator: "waiting-for-input" })), "needs-you");
    assert.equal(activeSectionFor(thread({ indicator: "runtime" })), "running");
    assert.equal(
      activeSectionFor(
        thread({
          activity: {
            workflows: 0,
            backgroundAgents: 0,
            backgroundCommands: 1,
            planMode: 0,
            goals: 0,
          },
        }),
      ),
      "running",
    );
  });

  it("ranks failure above every other state", () => {
    // An errored run that is also unread and still counts background work is
    // still, first, a failure.
    assert.equal(
      activeSectionFor(
        thread({
          indicator: "unread-error",
          isUnread: true,
          hasPendingInteraction: true,
        }),
      ),
      "failed",
    );
  });

  it("ranks live work above unread, because a running thread has nothing settled to read", () => {
    assert.equal(
      activeSectionFor(thread({ isUnread: true, indicator: "runtime" })),
      "running",
    );
  });

  it("puts a pending interaction ahead of live work", () => {
    assert.equal(
      activeSectionFor(
        thread({
          hasPendingInteraction: true,
          activity: {
            workflows: 1,
            backgroundAgents: 0,
            backgroundCommands: 0,
            planMode: 0,
            goals: 0,
          },
        }),
      ),
      "needs-you",
    );
  });

  it("seeds oldest first from update time, creation time, then id", () => {
    const threads = [
      thread({ id: "d", updatedAt: 30, createdAt: 1 }),
      thread({ id: "c", updatedAt: 20, createdAt: 20 }),
      thread({ id: "b", updatedAt: 20, createdAt: 10 }),
      thread({ id: "a", updatedAt: 20, createdAt: 10 }),
    ];
    const order = reconcileActiveSectionOrder(null, threads);
    const sections = partitionActiveSections(threads, order);
    assert.deepEqual(
      sections.idle.map((candidate: PluginSidebarThread) => candidate.id),
      ["a", "b", "c", "d"],
    );
  });

  it("does not move a thread for metadata updates within one section", () => {
    const initial = [thread({ id: "a", updatedAt: 10 }), thread({ id: "b", updatedAt: 20 })];
    const first = reconcileActiveSectionOrder(null, initial);
    const updated = [thread({ id: "a", updatedAt: 999, title: "Renamed" }), initial[1]!];
    const next = reconcileActiveSectionOrder(first, updated);
    assert.deepEqual(
      partitionActiveSections(updated, next).idle.map((candidate: PluginSidebarThread) => candidate.id),
      ["a", "b"],
    );
  });

  it("puts a section entrant at the bottom", () => {
    const initial = [
      thread({ id: "a", updatedAt: 10 }),
      thread({ id: "b", updatedAt: 20, indicator: "runtime" }),
    ];
    const first = reconcileActiveSectionOrder(null, initial);
    const transitioned = [thread({ id: "a", updatedAt: 30, indicator: "runtime" }), initial[1]!];
    const next = reconcileActiveSectionOrder(first, transitioned);
    assert.deepEqual(
      partitionActiveSections(transitioned, next).running.map((candidate: PluginSidebarThread) => candidate.id),
      ["b", "a"],
    );
  });

  it("treats a return from pinning or parking as a new entrance", () => {
    const initial = [thread({ id: "a", updatedAt: 10 }), thread({ id: "b", updatedAt: 20 })];
    const first = reconcileActiveSectionOrder(null, initial);
    const withoutA = reconcileActiveSectionOrder(first, [initial[1]!]);
    const returned = reconcileActiveSectionOrder(withoutA, initial);
    assert.deepEqual(
      partitionActiveSections(initial, returned).idle.map((candidate: PluginSidebarThread) => candidate.id),
      ["b", "a"],
    );
  });

  it("keeps order when presentation filters hide a tracked thread", () => {
    const threads = [
      thread({ id: "a", updatedAt: 10, projectId: "p1" }),
      thread({ id: "b", updatedAt: 20, projectId: "p2" }),
    ];
    const first = reconcileActiveSectionOrder(null, threads);
    assert.deepEqual(
      partitionActiveSections(hideFilteredProjects(threads, new Set(["p1"])), first).idle.map((candidate: PluginSidebarThread) => candidate.id),
      ["b"],
    );
    const next = reconcileActiveSectionOrder(first, threads);
    assert.deepEqual(
      partitionActiveSections(threads, next).idle.map((candidate: PluginSidebarThread) => candidate.id),
      ["a", "b"],
    );
  });
});

describe("threadDisplayTitle", () => {
  it("prefers the title, then the fallback, then a placeholder", () => {
    assert.equal(threadDisplayTitle(thread({ title: "Real" })), "Real");
    assert.equal(
      threadDisplayTitle(thread({ title: null, titleFallback: "Fallback" })),
      "Fallback",
    );
    assert.equal(
      threadDisplayTitle(thread({ title: null, titleFallback: null })),
      "Untitled thread",
    );
  });

  it("treats a whitespace-only title as absent", () => {
    assert.equal(
      threadDisplayTitle(thread({ title: "   ", titleFallback: "Fallback" })),
      "Fallback",
    );
  });
});

describe("searchThreadsByTitle", () => {
  it("matches case-insensitively on the visible title", () => {
    const threads = [
      thread({ id: "a", title: "Sidebar work" }),
      thread({ id: "b", title: "Something else" }),
      thread({ id: "c", title: null, titleFallback: "sidebar fallback" }),
    ];
    assert.deepEqual(
      searchThreadsByTitle(threads, "SIDEBAR").map((t) => t.id),
      ["a", "c"],
    );
  });

  it("returns everything for a blank query", () => {
    const threads = [thread({ id: "a" }), thread({ id: "b" })];
    assert.equal(searchThreadsByTitle(threads, "   ").length, 2);
  });
});

describe("filtering", () => {
  it("hides only the projects named, and everything when none are", () => {
    const threads = [thread({ id: "a", projectId: "p1" }), thread({ id: "b", projectId: "p2" })];
    assert.deepEqual(
      hideFilteredProjects(threads, new Set(["p2"])).map((t) => t.id),
      ["a"],
    );
    assert.equal(hideFilteredProjects(threads, new Set()).length, 2);
    assert.equal(hideFilteredProjects(threads, new Set(["p1", "p2"])).length, 0);
  });

  it("shows a project that is not in the hidden set, so a new project needs no opt-in", () => {
    // The filter is subtractive. A project the user has never seen — a fresh
    // checkout, a first thread in a quiet project — must arrive visible.
    const threads = [thread({ id: "a", projectId: "brand-new" })];
    assert.deepEqual(
      hideFilteredProjects(threads, new Set(["p1", "p2"])).map((t) => t.id),
      ["a"],
    );
  });

  it("drops archived threads", () => {
    const threads = [thread({ id: "a" }), thread({ id: "b", isArchived: true })];
    assert.deepEqual(
      visibleInboxThreads(threads, new Set()).map((t) => t.id),
      ["a"],
    );
  });

  // Settling archives the thread in bb, so the archive flag alone would empty
  // the settled shelf the moment anything landed on it.
  it("keeps an archived thread the plugin parked", () => {
    const threads = [thread({ id: "a", isArchived: true }), thread({ id: "b", isArchived: true })];
    assert.deepEqual(
      visibleInboxThreads(threads, new Set(["a"])).map((t) => t.id),
      ["a"],
    );
  });

  it("splits pinned from the rest, keeping order", () => {
    const { pinned, inbox } = partitionPinned([
      thread({ id: "a" }),
      thread({ id: "b", isPinned: true }),
      thread({ id: "c" }),
    ]);
    assert.deepEqual(
      pinned.map((t) => t.id),
      ["b"],
    );
    assert.deepEqual(
      inbox.map((t) => t.id),
      ["a", "c"],
    );
  });
});

describe("child threads", () => {
  it("hides a child whose parent is on screen", () => {
    const visible = hideChildrenOfVisibleParents([
      thread({ id: "parent" }),
      thread({ id: "child", parentThreadId: "parent" }),
    ]);
    assert.deepEqual(
      visible.map((t) => t.id),
      ["parent"],
    );
  });

  // An orphan must stay visible: hidden here AND absent from any header chip
  // would make it unreachable everywhere.
  it("keeps a child whose parent is not on screen", () => {
    const visible = hideChildrenOfVisibleParents([
      thread({ id: "child", parentThreadId: "archived-parent" }),
    ]);
    assert.deepEqual(
      visible.map((t) => t.id),
      ["child"],
    );
  });

  it("lists a thread's children oldest first", () => {
    const children = childrenOf(
      [
        thread({ id: "parent" }),
        thread({ id: "b", parentThreadId: "parent", createdAt: 20 }),
        thread({ id: "a", parentThreadId: "parent", createdAt: 10 }),
        thread({ id: "other", parentThreadId: "elsewhere" }),
      ],
      "parent",
    );
    assert.deepEqual(
      children.map((t) => t.id),
      ["a", "b"],
    );
  });
});

describe("parentOf", () => {
  // The list hides an archived parent, but the child's header must still get
  // it back — otherwise the child is a dead end.
  it("finds a parent the inbox filters out", () => {
    const parent = parentOf(
      [
        thread({ id: "parent", isArchived: true, projectId: "other" }),
        thread({ id: "child", parentThreadId: "parent" }),
      ],
      "child",
    );
    assert.equal(parent?.id, "parent");
  });

  it("returns null for a root thread", () => {
    assert.equal(parentOf([thread({ id: "root" })], "root"), null);
  });

  it("returns null when the parent row is gone", () => {
    const threads = [thread({ id: "child", parentThreadId: "deleted" })];
    assert.equal(parentOf(threads, "child"), null);
  });
});
