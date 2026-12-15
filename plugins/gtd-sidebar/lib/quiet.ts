/**
 * Quiet threads: read, idle, and asking nothing of you.
 *
 * The inbox's own premise is that a thread belongs on screen while someone can
 * act on it. But "Next Action" collects everything that is merely NOT working —
 * including the finished conversation you read an hour ago and have no more
 * use for. Those accumulate, and clearing them means settling each one by hand,
 * which is the manual filing this sidebar exists to avoid.
 *
 * So a thread you have read, that is running nothing and asking nothing, drops
 * to a collapsed shelf on its own. It is a PRESENTATION rule and nothing else:
 * no row is written, nothing is archived, and bb is not told. That matters
 * because the alternative — auto-settling — would archive threads in bb on a
 * timer, cascade to their children, need the thread's host to be online, and
 * fill bb's archived list with things the user never decided to file. Hiding is
 * reversible by definition; archiving is a decision, and decisions stay manual.
 *
 * The rule is written so that a thread comes BACK without being asked, because
 * every input is live: a new turn makes it unread, an agent question sets a
 * pending interaction, and starting work sets an indicator. That is what makes
 * this safe to leave on — nothing needs a way out, because nothing is stuck.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { isThreadWorking } from "./lifecycle.ts";
import { hasDescendant, hasLiveDescendant } from "./child-threads.ts";

/** The delay choices, as the settings form shows them. */
export const QUIET_DELAY_LABELS = [
  "Immediately",
  "After 5 minutes",
  "After 30 minutes",
  "After 2 hours",
  "After a day",
] as const;

export type QuietDelayLabel = (typeof QUIET_DELAY_LABELS)[number];

export const DEFAULT_QUIET_DELAY: QuietDelayLabel = "After 5 minutes";

/**
 * A `Map`, not an object literal. `"constructor" in {...}` and
 * `"__proto__" in {...}` are both true through the prototype chain, so an
 * object lookup hands back `Object`'s own members for those two labels — and
 * this function's whole job is to be total over strings it did not choose.
 */
const MS_BY_LABEL = new Map<string, number>([
  ["Immediately", 0],
  ["After 5 minutes", 5 * 60_000],
  ["After 30 minutes", 30 * 60_000],
  ["After 2 hours", 2 * 60 * 60_000],
  ["After a day", 24 * 60 * 60_000],
]);

/**
 * The delay in milliseconds. Total: an unrecognised label — a value written by
 * a newer version of the plugin, or edited by hand through the CLI — falls back
 * to the default rather than throwing inside a render.
 */
export function quietDelayMs(label: string | undefined): number {
  const fallback = MS_BY_LABEL.get(DEFAULT_QUIET_DELAY) ?? 0;
  if (label === undefined) return fallback;
  return MS_BY_LABEL.get(label) ?? fallback;
}

/**
 * When the user last had anything to do with a thread.
 *
 * The later of the thread's own last change and the user's last read. Reading
 * has to count, or the delay would be measured from an agent turn that may be
 * days old, and every thread would go quiet the instant it was read no matter
 * what delay was chosen — which would make the setting a lie and make a thread
 * vanish the moment you clicked away from it.
 */
export function lastEngagementAt(thread: PluginSidebarThread): number {
  return Math.max(thread.updatedAt, thread.lastReadAt ?? 0);
}

export interface QuietOptions {
  /** Shared quantized clock, so every row in one render agrees. */
  now: number;
  delayMs: number;
  /** The thread on screen. Never quiet, however old. */
  activeThreadId: string | null;
  /**
   * Every parent's children. Omitted where the caller has no tree to hand
   * over, in which case a thread is judged on its own state exactly as before.
   */
  childrenByParent?: ReadonlyMap<string, readonly PluginSidebarThread[]>;
}

/**
 * Whether a thread has gone quiet.
 *
 * Every exit below is a reason the thread still wants a person, and each is
 * live — none of them needs the user to undo anything.
 */
export function isQuiet(thread: PluginSidebarThread, options: QuietOptions): boolean {
  // What you are reading never disappears from under you. This is the rule
  // that makes "Immediately" a usable setting rather than a trap.
  if (thread.id === options.activeThreadId) return false;
  // Pinning is the user saying "keep this in front of me". Nothing automatic
  // outranks that.
  if (thread.isPinned) return false;
  // Unread is the whole definition of new: an agent has said something since
  // you last looked.
  if (thread.isUnread) return false;
  // It is asking you a question and cannot proceed without an answer.
  if (thread.hasPendingInteraction) return false;
  // Still running. It will produce something, and then it will be unread.
  if (isThreadWorking(thread)) return false;
  // Something underneath it is asking, working, or waiting to be read. The
  // parent card is the only place a child is drawn, so parking the parent
  // parks the child with it — onto a collapsed shelf that shows neither a
  // badge nor a rail.
  if (options.childrenByParent && hasLiveDescendant(options.childrenByParent, thread.id)) {
    return false;
  }
  // The thread you have OPEN may be a child, and a child is drawn only under
  // its parent's card. Parking the parent therefore takes the open thread off
  // the sidebar entirely — clicking a row in the rail would make that row, and
  // the card it sat under, both disappear. The card-level disclosure already
  // refuses to collapse away from the active thread; Quiet is the harder
  // collapse and needs the same refusal.
  if (
    options.childrenByParent &&
    options.activeThreadId !== null &&
    hasDescendant(options.childrenByParent, thread.id, options.activeThreadId)
  ) {
    return false;
  }
  return options.now - lastEngagementAt(thread) >= options.delayMs;
}

/**
 * Split the active threads into the ones still worth showing and the quiet
 * ones. Order within each side is preserved, so the caller's own sorting and
 * entrance ordering survive.
 */
export function partitionQuiet(
  threads: readonly PluginSidebarThread[],
  options: QuietOptions,
): { loud: PluginSidebarThread[]; quiet: PluginSidebarThread[] } {
  const loud: PluginSidebarThread[] = [];
  const quiet: PluginSidebarThread[] = [];
  for (const thread of threads) {
    (isQuiet(thread, options) ? quiet : loud).push(thread);
  }
  return { loud, quiet };
}
