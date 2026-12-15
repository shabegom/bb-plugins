/**
 * View preferences: which projects are filtered out, which shelves are open.
 *
 * These are the choices the user makes by clicking the sidebar rather than by
 * opening a settings form, which is why they are not `bb.settings` — the
 * frontend's `useSettings()` exposes values and no setter, so nothing in the
 * list could write one. They live in the plugin's own SQLite table instead
 * (see the `ui_preferences` migration), which also means a filter set on a
 * laptop is already set on the phone.
 *
 * The backend stores opaque strings and owns none of the meaning. That lives
 * here, and it is a validation boundary in both directions: a value can be
 * older than this code (written before a key existed), newer than it (written
 * by a later version and synced down), or simply wrong. So every decoder is
 * total — it returns the default rather than throwing.
 *
 * That is not defensiveness for its own sake. These decoders run inside
 * `useState` initializers and render-phase memos, and a throw during render
 * makes bb retire the plugin for the whole session and fall back to its
 * built-in list. A single malformed row would otherwise do that on every
 * mount, surviving reload and reinstall, with no way for the dead plugin to
 * clear the value that killed it.
 */

/** Stored under this key: a JSON array of project ids the user hid. */
export const HIDDEN_PROJECTS_KEY = "hiddenProjectIds";
/** Stored under this key: a JSON array of the shelf names left expanded. */
export const OPEN_SHELVES_KEY = "openShelves";
/**
 * Stored under this key: a JSON array of the parent thread ids whose child
 * lists are expanded.
 *
 * Capped well below the project cap because this one grows by itself. A
 * project id is added by a deliberate act of hiding a project, but a parent id
 * lands here every time anyone opens a disclosure, and those threads settle
 * and are deleted while the id stays behind.
 *
 * The cap has to be enforced by the WRITER, not just here. The decoder keeps
 * the first `MAX_EXPANDED_PARENTS` of a sorted array, so a set that overflows
 * loses whichever id sorts last — and if that is the one the user just
 * clicked, the disclosure reads as dead: the write lands, the decode drops it,
 * the badge stays shut, and clicking again does the same thing forever. See
 * `withExpandedParent`.
 */
export const EXPANDED_PARENTS_KEY = "expandedParentThreadIds";

/** How many expanded parents survive a round trip through storage. */
export const MAX_EXPANDED_PARENTS = 50;

export type ShelfName = "quiet" | "snoozed" | "settled";

const SHELF_NAMES: readonly ShelfName[] = ["quiet", "snoozed", "settled"];

/**
 * A JSON array of non-empty strings, deduplicated and sorted, or `[]` for
 * anything else at all.
 *
 * Sorted because the result is compared by value to decide whether a write is
 * needed, and two sets that differ only in order are the same filter. Bounded
 * because this decodes a value the storage layer caps but does not inspect,
 * and an unbounded list would be pasted into a `Set` on every render.
 */
function decodeStringArray(raw: string | undefined, limit: number): string[] {
  if (raw === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    seen.add(trimmed);
    if (seen.size >= limit) break;
  }
  return [...seen].sort();
}

/** Project ids the user has filtered out of the list. */
export function decodeHiddenProjectIds(raw: string | undefined): string[] {
  return decodeStringArray(raw, 500);
}

/**
 * Parent thread ids whose child lists are open.
 *
 * An id naming a thread that no longer exists costs nothing to READ — no
 * parent, no list, no row — so nothing prunes on the way in. It is only when
 * the set is full and a new disclosure needs room that the dead ids are spent
 * first; see `withExpandedParent`.
 */
export function decodeExpandedParentIds(raw: string | undefined): string[] {
  return decodeStringArray(raw, MAX_EXPANDED_PARENTS);
}

/**
 * The stored set with `threadId` expanded, guaranteed to survive the decoder.
 *
 * Two things make room before the new id is added: ids whose threads are no
 * longer parents at all, which is where nearly all the growth comes from, and
 * then, if that was not enough, the lowest-sorting survivors. Not the oldest —
 * `encodeStringArray` sorts, so the stored set carries no recency to drop by.
 * What matters is only that the id the user just clicked is never the one
 * dropped: the cap should cost someone a stale disclosure, never the one they
 * are looking at.
 */
export function withExpandedParent(
  expandedParentIds: readonly string[],
  threadId: string,
  isStillAParent: (id: string) => boolean,
): string[] {
  const live = expandedParentIds.filter((id) => id !== threadId && isStillAParent(id));
  const room = Math.max(0, MAX_EXPANDED_PARENTS - 1);
  return [...live.slice(Math.max(0, live.length - room)), threadId];
}

/** Shelves the user left expanded, narrowed to the ones that exist. */
export function decodeOpenShelves(raw: string | undefined): ShelfName[] {
  const names = decodeStringArray(raw, SHELF_NAMES.length);
  return SHELF_NAMES.filter((shelf) => names.includes(shelf));
}

/** The stored form. Sorted by the decoder's contract, so round-trips are stable. */
export function encodeStringArray(values: readonly string[]): string {
  return JSON.stringify([...new Set(values)].sort());
}

/**
 * Whether two id sets name the same thing, so an idempotent toggle — the
 * "Show all" button clicked twice, a realtime echo of the write that just
 * happened — does not issue a second write or a second render.
 */
export function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

/**
 * The visible projects, given what the user hid.
 *
 * A hidden id that names no current project is kept in the stored set rather
 * than pruned: bb projects come and go from the sidebar's view (every thread
 * in one settles, and the project stops being reported), and pruning would
 * silently un-hide a project the moment it went quiet — then show it again
 * with the next thread, which is exactly the surprise the filter exists to
 * prevent.
 */
export function isProjectVisible(
  projectId: string,
  hiddenProjectIds: ReadonlySet<string>,
): boolean {
  return !hiddenProjectIds.has(projectId);
}
