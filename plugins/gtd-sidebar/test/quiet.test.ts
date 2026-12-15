import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { childThreadsByParent } from "../lib/child-threads.ts";
import {
  DEFAULT_QUIET_DELAY,
  isQuiet,
  lastEngagementAt,
  partitionQuiet,
  quietDelayMs,
  QUIET_DELAY_LABELS,
} from "../lib/quiet.ts";

const NOW = 1_000_000_000;

function thread(overrides: Partial<PluginSidebarThread> = {}): PluginSidebarThread {
  return {
    id: "t1",
    projectId: "p1",
    title: "A thread",
    titleFallback: null,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "claude-code",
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
    createdAt: 0,
    // Long past the longest delay, so a test that wants "recent" says so.
    updatedAt: NOW - 48 * 60 * 60_000,
    lastReadAt: NOW - 48 * 60 * 60_000,
    latestAttentionAt: NOW - 48 * 60 * 60_000,
    ...overrides,
  } as PluginSidebarThread;
}

const options = (over: Partial<Parameters<typeof isQuiet>[1]> = {}) => ({
  now: NOW,
  delayMs: 0,
  activeThreadId: null,
  ...over,
});

describe("isQuiet", () => {
  it("is quiet when read, idle, and asking nothing", () => {
    assert.equal(isQuiet(thread(), options()), true);
  });

  // Each of these is a reason a person still wants the thread. They are the
  // whole safety argument for leaving auto-quiet on, so each gets its own case.
  it("never hides the thread you are reading, however old", () => {
    assert.equal(isQuiet(thread({ id: "open" }), options({ activeThreadId: "open" })), false);
  });

  it("never hides a pinned thread", () => {
    assert.equal(isQuiet(thread({ isPinned: true }), options()), false);
  });

  it("never hides an unread thread", () => {
    assert.equal(isQuiet(thread({ isUnread: true }), options()), false);
  });

  it("never hides a thread waiting on an answer", () => {
    assert.equal(isQuiet(thread({ hasPendingInteraction: true }), options()), false);
  });

  it("never hides a thread that is still working", () => {
    assert.equal(isQuiet(thread({ indicator: "runtime" }), options()), false);
    assert.equal(
      isQuiet(
        thread({
          activity: {
            workflows: 1,
            backgroundAgents: 0,
            backgroundCommands: 0,
            planMode: 0,
            goals: 0,
          },
        }),
        options(),
      ),
      false,
    );
  });

  it("waits out the delay, measured from the later of the update and the read", () => {
    const justRead = thread({ updatedAt: NOW - 60 * 60_000, lastReadAt: NOW - 60_000 });
    // Read a minute ago: a five-minute delay still holds it on screen...
    assert.equal(isQuiet(justRead, options({ delayMs: 5 * 60_000 })), false);
    // ...and it goes quiet once that window passes.
    assert.equal(isQuiet(justRead, options({ delayMs: 30_000 })), true);
  });

  it("does not treat an old update as grounds to hide a thread read seconds ago", () => {
    // The regression the `lastReadAt` half exists to prevent: measuring from
    // `updatedAt` alone would make every thread quiet the instant it was read,
    // whatever delay the user picked.
    const staleButJustRead = thread({
      updatedAt: NOW - 30 * 24 * 60 * 60_000,
      lastReadAt: NOW - 1_000,
    });
    assert.equal(isQuiet(staleButJustRead, options({ delayMs: 5 * 60_000 })), false);
  });

  it("handles a thread that has never been read", () => {
    const neverRead = thread({ lastReadAt: null, updatedAt: NOW - 60 * 60_000 });
    assert.equal(lastEngagementAt(neverRead), NOW - 60 * 60_000);
    assert.equal(isQuiet(neverRead, options({ delayMs: 5 * 60_000 })), true);
  });
});

describe("quietDelayMs", () => {
  it("maps every offered label to a real duration", () => {
    for (const label of QUIET_DELAY_LABELS) {
      assert.equal(Number.isFinite(quietDelayMs(label)), true, label);
    }
    assert.equal(quietDelayMs("Immediately"), 0);
    assert.equal(quietDelayMs("After 5 minutes"), 300_000);
  });

  it("falls back to the default rather than throwing on an unknown label", () => {
    // Reachable: a value written by a newer plugin version, or set by hand
    // through the CLI. It is read during render, where a throw retires the
    // plugin for the session.
    for (const bogus of [undefined, "", "После 5 минут", "constructor", "__proto__"]) {
      assert.doesNotThrow(() => quietDelayMs(bogus));
      assert.equal(quietDelayMs(bogus), quietDelayMs(DEFAULT_QUIET_DELAY));
    }
  });
});

describe("partitionQuiet", () => {
  it("splits without reordering either side", () => {
    const threads = [
      thread({ id: "a" }),
      thread({ id: "b", isUnread: true }),
      thread({ id: "c" }),
      thread({ id: "d", hasPendingInteraction: true }),
    ];
    const { loud, quiet } = partitionQuiet(threads, options());
    assert.deepEqual(
      loud.map((t) => t.id),
      ["b", "d"],
    );
    assert.deepEqual(
      quiet.map((t) => t.id),
      ["a", "c"],
    );
  });
});

describe("isQuiet with a child tree", () => {
  const base = {
    now: 10_000_000,
    delayMs: 1000,
    activeThreadId: null,
  };
  const parent = thread({ id: "p", updatedAt: 0, lastReadAt: 0 });

  it("goes quiet when its children are idle", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
    ]);
    assert.equal(isQuiet(parent, { ...base, childrenByParent }), true);
  });

  it("stays loud while a child holds a question", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p", hasPendingInteraction: true }),
    ]);
    assert.equal(isQuiet(parent, { ...base, childrenByParent }), false);
  });

  it("stays loud while a grandchild is working", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
      thread({
        id: "g1",
        parentThreadId: "c1",
        activity: {
          workflows: 1,
          backgroundAgents: 0,
          backgroundCommands: 0,
          planMode: 0,
          goals: 0,
        },
      }),
    ]);
    assert.equal(isQuiet(parent, { ...base, childrenByParent }), false);
  });

  it("judges the thread alone when no tree is supplied", () => {
    assert.equal(isQuiet(parent, base), true);
  });
});

describe("isQuiet regressions the child rail introduced", () => {
  const base = { now: 10_000_000, delayMs: 1000, activeThreadId: null };
  const parent = thread({ id: "p", updatedAt: 0, lastReadAt: 0 });

  /**
   * The parent used to park at the exact moment the child finished: running
   * held it up, and nothing replaced that hold once the run ended and the
   * result became unread. The result then sat on a collapsed shelf that draws
   * neither a badge nor a rail.
   */
  it("stays loud while a child's result is unread", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p", isUnread: true }),
    ]);
    assert.equal(isQuiet(parent, { ...base, childrenByParent }), false);
  });

  it("stays loud while an unread GRANDchild waits", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
      thread({ id: "g1", parentThreadId: "c1", isUnread: true }),
    ]);
    assert.equal(isQuiet(parent, { ...base, childrenByParent }), false);
  });

  /**
   * Clicking a child in the rail opens it. If the parent could then park, the
   * row just clicked AND the card it was clicked from would both vanish, and
   * the open thread would have no representation in the sidebar at all.
   */
  it("stays loud while the OPEN thread is a descendant", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
      thread({ id: "g1", parentThreadId: "c1" }),
    ]);
    assert.equal(isQuiet(parent, { ...base, activeThreadId: "c1", childrenByParent }), false);
    assert.equal(isQuiet(parent, { ...base, activeThreadId: "g1", childrenByParent }), false);
  });

  it("parks once the open thread is elsewhere and every child is idle and read", () => {
    const childrenByParent = childThreadsByParent([
      thread({ id: "c1", parentThreadId: "p" }),
    ]);
    assert.equal(isQuiet(parent, { ...base, activeThreadId: "unrelated", childrenByParent }), true);
  });
});
