/**
 * Child threads as an inline tree under their parent, as pure functions.
 *
 * `lib/inbox.ts` already answers "who are this thread's children" one parent at
 * a time, which is the right shape for a header chip that renders once. The
 * inbox draws every card in one pass, so asking that question per card is a
 * scan of the whole list per card. These functions index the list once and hand
 * the cards a map to read.
 *
 * Children sort OLDEST FIRST, the opposite of the parent list. A parent list is
 * a queue you work from the top of; a child list is a spawn log you read in the
 * order the work happened.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { isThreadWorking } from "./lifecycle.ts";

/**
 * Every non-archived child, grouped under its parent's id.
 *
 * Archived rows are dropped here rather than by the caller because every
 * consumer of this map — the rail, the badge, the descendant count — wants the
 * same answer, and a parent whose only child is archived must read as childless
 * rather than as an expandable card with nothing inside it.
 */
export function childThreadsByParent(
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, readonly PluginSidebarThread[]> {
  const byParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    const parentThreadId = thread.parentThreadId;
    if (parentThreadId === null) continue;
    if (thread.isArchived) continue;
    const group = byParent.get(parentThreadId);
    if (group === undefined) byParent.set(parentThreadId, [thread]);
    else group.push(thread);
  }
  for (const group of byParent.values()) {
    group.sort((left, right) => {
      if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
  }
  return byParent;
}

/** How many of these children are holding a question for the user. */
export function childNeedsYouCount(children: readonly PluginSidebarThread[]): number {
  return children.filter((child) => !child.isArchived && child.hasPendingInteraction).length;
}

/** Live work of any kind, using the same reading the shelves use. */
export function isChildRunning(thread: PluginSidebarThread): boolean {
  return isThreadWorking(thread);
}

/** How many levels of children the rail draws, and so how deep the badge counts. */
export const CHILD_RAIL_DEPTH = 2;

/**
 * Everything under this parent, down to `maxDepth` levels.
 *
 * Bounded because the badge showing this number is a promise about what
 * expanding will reveal. The rail draws `CHILD_RAIL_DEPTH` levels, so counting
 * deeper advertises rows nothing in the sidebar can produce — and a
 * great-grandchild is suppressed from the flat list too, so the difference is
 * not a row reachable some other way.
 *
 * `parentThreadId` is a pointer the sidebar does not own and cannot repair. A
 * cycle in it — from a bad fork, a replayed event, a partial delete — would
 * turn a plain recursive walk into a hang on the render path, so the walk
 * carries the ids it has already counted and refuses to revisit one.
 */
export function descendantCount(
  byParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  parentThreadId: string,
  maxDepth = Number.POSITIVE_INFINITY,
): number {
  const visited = new Set<string>([parentThreadId]);
  const pending: { id: string; depth: number }[] = [{ id: parentThreadId, depth: 0 }];
  let total = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    if (current.depth >= maxDepth) continue;
    for (const child of byParent.get(current.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      total += 1;
      pending.push({ id: child.id, depth: current.depth + 1 });
    }
  }
  return total;
}

/**
 * The sentence a tooltip or screen reader gets, since the visual pill is discs
 * and a number and says none of this out loud.
 */
export function childSummaryLabel(children: readonly PluginSidebarThread[]): string {
  const count = children.length;
  const noun = count === 1 ? "child thread" : "child threads";
  const needsYou = childNeedsYouCount(children);
  if (needsYou === 0) return `${count} ${noun}`;
  return `${count} ${noun}, ${needsYou} needs you`;
}

/**
 * Whether anything beneath this thread still wants a person: a descendant
 * holding a question, one still working, or one whose result you have not read.
 *
 * Unread is the one that is easy to leave out and the worst to leave out. A
 * running child holds the parent up, so dropping the rule at `working` means
 * the parent parks at the exact moment the child STOPS working — which is the
 * moment it has something to say. The result would land on a collapsed shelf
 * that draws neither a badge nor a rail, and it would get there because it
 * finished.
 *
 * The Quiet shelf asks "has this thread stopped needing me", and it asks it of
 * the thread alone. That was right while children lived only in the thread
 * header, reachable whatever the sidebar did. It is wrong now they are drawn
 * under the parent card and nowhere else: a parent that goes quiet takes a
 * child's raised hand down with it, and the question ends up on a collapsed
 * shelf with no count and no glyph to say it is there.
 *
 * Cycle-safe for the same reason `descendantCount` is — a corrupt parent
 * pointer is data, and this runs once per card per render.
 */
export function hasLiveDescendant(
  byParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  parentThreadId: string,
): boolean {
  const visited = new Set<string>([parentThreadId]);
  const pending = [parentThreadId];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    for (const child of byParent.get(current) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      if (child.hasPendingInteraction || child.isUnread || isChildRunning(child)) return true;
      pending.push(child.id);
    }
  }
  return false;
}

/**
 * Whether `threadId` sits anywhere beneath `parentThreadId`.
 *
 * Walks down rather than up because the grouped map is what a render already
 * has; walking up would need the flat list again. The `visited` set is not
 * defensive dressing: a corrupt parent pointer is data, and a cycle here would
 * hang the whole sidebar rather than misdraw one row.
 */
export function hasDescendant(
  byParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  parentThreadId: string,
  threadId: string,
): boolean {
  const visited = new Set<string>([parentThreadId]);
  const pending = [parentThreadId];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    for (const child of byParent.get(current) ?? []) {
      if (child.id === threadId) return true;
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      pending.push(child.id);
    }
  }
  return false;
}
