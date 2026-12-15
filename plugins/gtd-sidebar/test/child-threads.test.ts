import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  childNeedsYouCount,
  childSummaryLabel,
  childThreadsByParent,
  descendantCount,
  hasDescendant,
  hasLiveDescendant,
  isChildRunning,
} from "../lib/child-threads.ts";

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

function idsUnder(
  byParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  parentThreadId: string,
): string[] {
  return (byParent.get(parentThreadId) ?? []).map((child) => child.id);
}

describe("childThreadsByParent", () => {
  it("files each child under its own parent and leaves roots out", () => {
    const byParent = childThreadsByParent([
      thread({ id: "root" }),
      thread({ id: "a", parentThreadId: "root" }),
      thread({ id: "b", parentThreadId: "other" }),
    ]);
    assert.deepEqual(idsUnder(byParent, "root"), ["a"]);
    assert.deepEqual(idsUnder(byParent, "other"), ["b"]);
    assert.equal(byParent.has("a"), false);
  });

  // A settled child is archived in bb. Counting it would leave a card
  // permanently expandable onto an empty rail.
  it("drops archived children", () => {
    const byParent = childThreadsByParent([
      thread({ id: "a", parentThreadId: "root" }),
      thread({ id: "b", parentThreadId: "root", isArchived: true }),
    ]);
    assert.deepEqual(idsUnder(byParent, "root"), ["a"]);
  });

  it("reads oldest first, the opposite of the parent list", () => {
    const byParent = childThreadsByParent([
      thread({ id: "c", parentThreadId: "root", createdAt: 30 }),
      thread({ id: "a", parentThreadId: "root", createdAt: 10 }),
      thread({ id: "b", parentThreadId: "root", createdAt: 20 }),
    ]);
    assert.deepEqual(idsUnder(byParent, "root"), ["a", "b", "c"]);
  });

  it("breaks a same-millisecond tie on id so two forks do not swap places", () => {
    const byParent = childThreadsByParent([
      thread({ id: "z", parentThreadId: "root", createdAt: 5 }),
      thread({ id: "a", parentThreadId: "root", createdAt: 5 }),
    ]);
    assert.deepEqual(idsUnder(byParent, "root"), ["a", "z"]);
  });

  it("does not mutate its input", () => {
    const input = [
      thread({ id: "c", parentThreadId: "root", createdAt: 30 }),
      thread({ id: "a", parentThreadId: "root", createdAt: 10 }),
    ];
    childThreadsByParent(input);
    assert.deepEqual(
      input.map((candidate) => candidate.id),
      ["c", "a"],
    );
  });
});

describe("childNeedsYouCount", () => {
  it("counts only the children holding a question", () => {
    assert.equal(
      childNeedsYouCount([
        thread({ id: "a", hasPendingInteraction: true }),
        thread({ id: "b" }),
        thread({ id: "c", hasPendingInteraction: true }),
      ]),
      2,
    );
  });

  it("ignores an archived child that still has a pending flag", () => {
    assert.equal(
      childNeedsYouCount([
        thread({ id: "a", hasPendingInteraction: true, isArchived: true }),
        thread({ id: "b", hasPendingInteraction: true }),
      ]),
      1,
    );
  });

  it("is zero for no children at all", () => {
    assert.equal(childNeedsYouCount([]), 0);
  });
});

describe("isChildRunning", () => {
  it("sees background work the indicator alone does not report", () => {
    assert.equal(isChildRunning(thread()), false);
    assert.equal(isChildRunning(thread({ indicator: "runtime" })), true);
    assert.equal(
      isChildRunning(
        thread({
          activity: {
            workflows: 0,
            backgroundAgents: 1,
            backgroundCommands: 0,
            planMode: 0,
            goals: 0,
          },
        }),
      ),
      true,
    );
  });
});

describe("descendantCount", () => {
  it("counts children, grandchildren, and great-grandchildren alike", () => {
    const byParent = childThreadsByParent([
      thread({ id: "a", parentThreadId: "root" }),
      thread({ id: "b", parentThreadId: "root" }),
      thread({ id: "a1", parentThreadId: "a" }),
      thread({ id: "a1x", parentThreadId: "a1" }),
    ]);
    assert.equal(descendantCount(byParent, "root"), 4);
    assert.equal(descendantCount(byParent, "a"), 2);
    assert.equal(descendantCount(byParent, "a1x"), 0);
  });

  // The sidebar does not own `parentThreadId` and cannot repair it. A cycle
  // must cost a count, not the render loop.
  it("terminates on a parent-pointer cycle", () => {
    const byParent = childThreadsByParent([
      thread({ id: "a", parentThreadId: "b" }),
      thread({ id: "b", parentThreadId: "a" }),
    ]);
    assert.equal(descendantCount(byParent, "a"), 1);
    assert.equal(descendantCount(byParent, "b"), 1);
  });

  it("terminates on a longer cycle reached from outside it", () => {
    const byParent = childThreadsByParent([
      thread({ id: "a", parentThreadId: "root" }),
      thread({ id: "b", parentThreadId: "a" }),
      thread({ id: "c", parentThreadId: "b" }),
      thread({ id: "a-again", parentThreadId: "c" }),
      thread({ id: "b", parentThreadId: "c" }),
    ]);
    assert.equal(descendantCount(byParent, "root"), 4);
  });

  it("returns zero for an id nothing hangs off", () => {
    const byParent = childThreadsByParent([thread({ id: "a", parentThreadId: "root" })]);
    assert.equal(descendantCount(byParent, "nobody"), 0);
  });
});

describe("childSummaryLabel", () => {
  it("agrees in number with one child", () => {
    assert.equal(childSummaryLabel([thread({ id: "a" })]), "1 child thread");
  });

  it("pluralizes past one", () => {
    assert.equal(
      childSummaryLabel([thread({ id: "a" }), thread({ id: "b" })]),
      "2 child threads",
    );
  });

  it("names the waiting children when there are any", () => {
    assert.equal(
      childSummaryLabel([
        thread({ id: "a", hasPendingInteraction: true }),
        thread({ id: "b" }),
        thread({ id: "c" }),
      ]),
      "3 child threads, 1 needs you",
    );
  });

  it("says nothing about attention when nobody is waiting", () => {
    assert.equal(childSummaryLabel([thread({ id: "a" }), thread({ id: "b" })]), "2 child threads");
  });
});

describe("hasLiveDescendant", () => {
  const parent = thread({ id: "p" });

  it("is false when every descendant is idle", () => {
    const byParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
      thread({ id: "g1", parentThreadId: "c1" }),
    ]);
    assert.equal(hasLiveDescendant(byParent, parent.id), false);
  });

  it("finds a grandchild holding a question", () => {
    const byParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
      thread({ id: "g1", parentThreadId: "c1", hasPendingInteraction: true }),
    ]);
    assert.equal(hasLiveDescendant(byParent, parent.id), true);
  });

  it("finds a working child", () => {
    const byParent = childThreadsByParent([
      thread({
        id: "c1",
        parentThreadId: "p",
        activity: {
          workflows: 0,
          backgroundAgents: 1,
          backgroundCommands: 0,
          planMode: 0,
          goals: 0,
        },
      }),
    ]);
    assert.equal(hasLiveDescendant(byParent, parent.id), true);
  });

  it("terminates on a parent-pointer cycle", () => {
    const byParent = new Map([
      ["p", [thread({ id: "a", parentThreadId: "p" })]],
      ["a", [thread({ id: "b", parentThreadId: "a" })]],
      ["b", [thread({ id: "a", parentThreadId: "b" })]],
    ]);
    assert.equal(hasLiveDescendant(byParent, "p"), false);
  });

  it("is false for a thread with no children", () => {
    assert.equal(hasLiveDescendant(new Map(), "p"), false);
  });
});

describe("descendantCount depth bound", () => {
  const tree = childThreadsByParent([
    thread({ id: "c1", parentThreadId: "p" }),
    thread({ id: "g1", parentThreadId: "c1" }),
    thread({ id: "gg1", parentThreadId: "g1" }),
  ]);

  it("counts every level when unbounded", () => {
    assert.equal(descendantCount(tree, "p"), 3);
  });

  /**
   * The badge promises what expanding will reveal, and the rail draws two
   * levels. Counting the great-grandchild advertised a row nothing in the
   * sidebar could produce.
   */
  it("stops at the depth the rail can draw", () => {
    assert.equal(descendantCount(tree, "p", 2), 2);
  });

  it("still terminates on a cycle when bounded", () => {
    const cyclic = new Map([
      ["p", [thread({ id: "a", parentThreadId: "p" })]],
      ["a", [thread({ id: "p", parentThreadId: "a" })]],
    ]);
    assert.equal(descendantCount(cyclic, "p", 2), 1);
  });
});

describe("hasDescendant", () => {
  const tree = childThreadsByParent([
    thread({ id: "c1", parentThreadId: "p" }),
    thread({ id: "g1", parentThreadId: "c1" }),
  ]);

  it("finds a direct child and a grandchild", () => {
    assert.equal(hasDescendant(tree, "p", "c1"), true);
    assert.equal(hasDescendant(tree, "p", "g1"), true);
  });

  it("is false for an unrelated thread and for itself", () => {
    assert.equal(hasDescendant(tree, "p", "nope"), false);
    assert.equal(hasDescendant(tree, "p", "p"), false);
  });

  it("terminates on a cycle", () => {
    const cyclic = new Map([
      ["p", [thread({ id: "a", parentThreadId: "p" })]],
      ["a", [thread({ id: "b", parentThreadId: "a" })]],
      ["b", [thread({ id: "a", parentThreadId: "b" })]],
    ]);
    assert.equal(hasDescendant(cyclic, "p", "missing"), false);
    assert.equal(hasDescendant(cyclic, "p", "b"), true);
  });
});
