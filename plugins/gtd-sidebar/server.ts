// @smsunarto/bb-plugin-gtd-sidebar backend — the settled / snoozed store.
//
// This state lives in the plugin's own SQLite database, never on bb's thread.
// Putting it on the thread would mean a schema change, a wire change, and a
// HOST_DAEMON_PROTOCOL_VERSION bump for something only this sidebar
// understands. Here, uninstalling the plugin removes this database with it —
// see `lib/warm-start.ts` for the browser-side copy of the same rows, which is
// the one part it does not take.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
// Relative, not the `@/` alias the frontend uses: bb loads this file directly
// as a path source, so nothing rewrites tsconfig paths for it.
import { parseArchivedThreadIds } from "./lib/lifecycle.ts";
import { isWithinSettledWindow } from "./lib/settled-threads.ts";
import { gitButlerHostContract } from "./lib/gitbutler.ts";
import { DEFAULT_QUIET_DELAY, QUIET_DELAY_LABELS } from "./lib/quiet.ts";

const migrations = [
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id      TEXT PRIMARY KEY,
     settled_at     INTEGER,
     snoozed_until  INTEGER,
     snoozed_at     INTEGER
   )`,
  // bb's archive cascades to child threads and reports every id it took.
  // Without them, un-settling gives the parent back and leaves its children
  // archived for good.
  `ALTER TABLE thread_lifecycle ADD COLUMN archived_thread_ids TEXT`,
  // View preferences — which projects are filtered out, which shelves are
  // open. Here rather than in `bb.settings` because settings are read-only
  // from the frontend (`useSettings()` exposes values and no setter), and
  // these are set by clicking the sidebar itself. Here rather than in web
  // storage because a filter the user set on their laptop should hold on
  // their phone: this row is the same one for every device on this bb, and
  // `warm-start.ts` explains why the browser-side copy is the wrong home for
  // anything that has to be right rather than merely fast.
  `CREATE TABLE IF NOT EXISTS ui_preferences (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
];

export interface StoredLifecycleRow {
  threadId: string;
  settledAt: number | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  /** Every id the settle's archive took, this thread's own included. */
  archivedThreadIds: string[];
}

interface LifecycleDbRow {
  thread_id: string;
  settled_at: number | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  archived_thread_ids: string | null;
}

const threadIdSchema = z.object({ threadId: z.string().trim().min(1) });

export const gtdSidebarRpcContract = defineRpcContract({
  listEnvironmentBranches: {
    input: z.object({ environmentIds: z.array(z.string().trim().min(1)).max(100) }),
    output: z.object({
      environments: z.array(
        z.object({
          environmentId: z.string(),
          label: z.string(),
        }),
      ),
    }),
  },
  listProviders: {
    input: z.object({}),
    output: z.object({
      providers: z.array(
        z.object({
          id: z.string(),
          displayName: z.string(),
          logoUrl: z.string().nullable(),
        }),
      ),
    }),
  },
  listLifecycle: {
    input: z.object({}),
    output: z.object({
      rows: z.array(
        z.object({
          threadId: z.string(),
          settledAt: z.number().nullable(),
          snoozedUntil: z.number().nullable(),
          snoozedAt: z.number().nullable(),
        }),
      ),
    }),
  },
  // The settled shelf's own rows. bb's sidebar view is built from queries
  // pinned to `archived: false`, so a settled — and therefore archived —
  // thread never reaches the frontend through the host. It comes through here
  // instead, and only for the last day: see `SETTLED_WINDOW_MS`. Fields are
  // deliberately loose (`status`, `originKind` as plain strings) so a new bb
  // value degrades in the mapper rather than failing output validation and
  // blanking the shelf.
  listSettledThreads: {
    input: z.object({}),
    output: z.object({
      threads: z.array(
        z.object({
          id: z.string(),
          settledAt: z.number(),
          projectId: z.string(),
          title: z.string().nullable(),
          titleFallback: z.string().nullable(),
          parentThreadId: z.string().nullable(),
          sectionId: z.string().nullable(),
          originKind: z.string().nullable(),
          originPluginId: z.string().nullable(),
          providerId: z.string(),
          status: z.string(),
          hasPendingInteraction: z.boolean(),
          isPinned: z.boolean(),
          activity: z.object({
            workflows: z.number(),
            backgroundAgents: z.number(),
            backgroundCommands: z.number(),
            planMode: z.number(),
            goals: z.number(),
          }),
          createdAt: z.number(),
          updatedAt: z.number(),
          lastReadAt: z.number().nullable(),
          latestAttentionAt: z.number(),
        }),
      ),
    }),
  },
  // Every stored view preference, as opaque strings. The frontend owns the
  // meaning of each value (`lib/preferences.ts`); this end only owns the
  // bytes. That keeps a new preference from being a backend change, and —
  // because the decoder there is total — keeps a value written by a newer
  // version of the plugin from breaking an older one.
  readPreferences: {
    input: z.object({}),
    output: z.object({
      entries: z.array(z.object({ key: z.string(), value: z.string() })),
    }),
  },
  writePreference: {
    input: z.object({
      key: z.string().trim().min(1).max(64),
      // Bounded because this is user-writable storage the plugin reads on
      // every mount. The hidden-project list is the largest real value and
      // is a few hundred bytes at any plausible project count.
      value: z.string().max(20_000),
    }),
    output: z.object({ ok: z.boolean() }),
  },
  settle: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
  /**
   * Settle a whole shelf at once. Bounded, because each id costs an archive
   * that reaches the thread's host, and the frontend only ever sends a shelf
   * it has drawn. `settled` is the count that actually landed, so a caller can
   * tell a partial run — one offline host — from a complete one.
   */
  settleMany: {
    input: z.object({
      threadIds: z.array(z.string().trim().min(1)).min(1).max(200),
    }),
    output: z.object({ settled: z.number() }),
  },
  unsettle: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
  snooze: {
    input: z.object({
      threadId: z.string().trim().min(1),
      // Absolute wake time, so a snooze means the same thing on every device.
      snoozedUntil: z.number().int().positive(),
    }),
    output: z.object({ ok: z.boolean() }),
  },
  unsnooze: { input: threadIdSchema, output: z.object({ ok: z.boolean() }) },
});

/** Channel the frontend re-reads on. */
export const LIFECYCLE_CHANNEL = "lifecycle";

/**
 * Channel for view preferences. Separate from `LIFECYCLE_CHANNEL` so toggling
 * a project filter does not re-fetch the settled shelf, and so a second window
 * — or a second device — follows the change without a reload.
 */
export const PREFERENCES_CHANNEL = "preferences";

export default function plugin(bb: BbPluginApi) {
  const gitButlerHost = bb.hosts.experimental_client({ contract: gitButlerHostContract });
  // Declared, never read here. The card is the only consumer and it reads the
  // value through `useSettings()`, so this exists to put the toggle in the
  // plugin's settings form and give it its default.
  bb.settings.define({
    showProviderIcon: {
      type: "boolean",
      label: "Show the agent icon on each card",
      description:
        "The trailing glyph naming the agent a thread runs on. Turn it off to give the branch that space back.",
      default: true,
    },
    autoQuiet: {
      type: "boolean",
      label: "Hide threads once you have read them",
      description:
        "A thread you have read, that is running nothing and asking nothing, drops to a collapsed Quiet shelf on its own — so the list keeps only what is still live. Nothing is archived and nothing is lost: it comes back by itself the moment it has a new turn, asks a question, or starts working. The thread you have open, and any pinned thread, are never hidden.",
      default: true,
    },
    quietAfter: {
      type: "select",
      label: "Hide a read thread",
      description:
        "How long a thread stays on the list after you last read it. Measured from your last read, not the last agent turn, so leaving a thread you just opened does not make it vanish immediately.",
      options: [...QUIET_DELAY_LABELS],
      default: DEFAULT_QUIET_DELAY,
    },
    showProjectName: {
      type: "boolean",
      label: "Show the project name on each card",
      description:
        "Useful when several projects are in view at once. If you keep the project filter narrowed to one or two projects, this line mostly repeats what you already know — turn it off and the branch gets the room.",
      default: true,
    },
    showBranchName: {
      type: "boolean",
      label: "Show the branch on each card",
      description:
        "The thread's Git branch, or GitButler's virtual-branch summary for its workspace.",
      default: true,
    },
    rememberOpenShelves: {
      type: "boolean",
      label: "Remember which shelves are open",
      description:
        "Keeps Quiet, Snoozed, and Settled open or closed the way you left them, on every device. Turn it off to have them all start closed on each load.",
      default: true,
    },
    hideProjectsWithNoThreads: {
      type: "boolean",
      label: "Hide empty projects from the filter",
      description:
        "Off by default: the filter is where you choose what to see, so leaving a project out of it because it happens to be quiet today is how a project goes missing. Turn this on only if you have enough projects that the empty ones are noise — a project you have deliberately filtered out always stays listed either way, so you can always put it back.",
      default: false,
    },
  });

  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);

  const readAll = (): StoredLifecycleRow[] =>
    (
      db
        .prepare(
          `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                  archived_thread_ids
             FROM thread_lifecycle`,
        )
        .all() as LifecycleDbRow[]
    ).map((row) => ({
      threadId: row.thread_id,
      settledAt: row.settled_at,
      snoozedUntil: row.snoozed_until,
      snoozedAt: row.snoozed_at,
      archivedThreadIds: parseArchivedThreadIds(row.archived_thread_ids),
    }));

  const readOne = (threadId: string): StoredLifecycleRow | undefined => {
    const row = db
      .prepare(
        `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                archived_thread_ids
           FROM thread_lifecycle
          WHERE thread_id = ?`,
      )
      .get(threadId) as LifecycleDbRow | undefined;
    if (row === undefined) return undefined;
    return {
      threadId: row.thread_id,
      settledAt: row.settled_at,
      snoozedUntil: row.snoozed_until,
      snoozedAt: row.snoozed_at,
      archivedThreadIds: parseArchivedThreadIds(row.archived_thread_ids),
    };
  };

  const write = (row: StoredLifecycleRow): void => {
    db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at, archived_thread_ids)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         archived_thread_ids = excluded.archived_thread_ids`,
    ).run(
      row.threadId,
      row.settledAt,
      row.snoozedUntil,
      row.snoozedAt,
      row.archivedThreadIds.length === 0 ? null : JSON.stringify(row.archivedThreadIds),
    );
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId: row.threadId });
  };

  const clear = (threadId: string): void => {
    db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(threadId);
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId });
  };

  /**
   * bb's own archive, kept in step with the settled shelf.
   *
   * "Settled" and "archived" are the same statement — this work is done — so
   * saying it in one place and not the other leaves the built-in sidebar, the
   * archived filter, and worktree reuse disagreeing with the shelf.
   *
   * Returns every id bb took, which for a thread with children is more than
   * the one asked for. An empty array means the archive did not happen.
   */
  const archiveThread = async (threadId: string): Promise<string[]> => {
    try {
      const result = await bb.sdk.threads.archive({ threadId });
      const ids = result.archivedThreadIds ?? [];
      return ids.includes(threadId) ? ids : [...ids, threadId];
    } catch (error) {
      // Archiving reaches the thread's host, which can be offline. The flag is
      // read — `visibleInboxThreads` drops an archived thread — but the row
      // outranks it, so a failure here costs the archive and nothing else: the
      // flag stays false, the row still shelves the thread, and it sits where
      // the user put it.
      bb.log.warn(`archive failed for thread ${threadId}: ${String(error)}`);
      return [];
    }
  };

  /** The mirror: every id the settle took, given back one by one. */
  const unarchiveThreads = async (threadIds: readonly string[]) => {
    for (const threadId of threadIds) {
      try {
        await bb.sdk.threads.unarchive({ threadId });
      } catch (error) {
        // One child that cannot be reached must not strand the rest, and the
        // parent is the id that matters most — it is the one on the shelf.
        // This direction is not the benign one `archiveThread` describes: the
        // callers clear or rewrite the row whatever happens here, so a parent
        // that stays archived is a thread nothing here still calls settled,
        // and it leaves the sidebar until bb unarchives it.
        bb.log.warn(`unarchive failed for thread ${threadId}: ${String(error)}`);
      }
    }
  };

  /**
   * Every id a settle archived, or the thread's own id when the row predates
   * the cascade column. The fallback is exactly the old behaviour.
   */
  const archivedIdsFor = (threadId: string): string[] => {
    const stored = readOne(threadId)?.archivedThreadIds ?? [];
    return stored.length === 0 ? [threadId] : stored;
  };

  /** One page is already generous; the loop is for the account that isn't. */
  const ARCHIVED_PAGE_SIZE = 200;
  const ARCHIVED_PAGE_LIMIT = 50;
  const SETTLED_ARCHIVE_SLACK_MS = 60 * 60 * 1000;

  const listArchivedThreads = async (archivedAfter: number) => {
    const collected = [];
    for (let page = 0; page < ARCHIVED_PAGE_LIMIT; page++) {
      const rows = await bb.sdk.threads.list({
        archived: true,
        experimental_archivedAfter: archivedAfter,
        limit: ARCHIVED_PAGE_SIZE,
        offset: page * ARCHIVED_PAGE_SIZE,
      });
      collected.push(...rows);
      if (rows.length < ARCHIVED_PAGE_SIZE) break;
    }
    return collected;
  };

  const readPreferenceRows = (): { key: string; value: string }[] =>
    db.prepare(`SELECT key, value FROM ui_preferences`).all() as {
      key: string;
      value: string;
    }[];

  const writePreferenceRow = (key: string, value: string): void => {
    db.prepare(
      `INSERT INTO ui_preferences (key, value)
       VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value);
    // The writer re-reads too. It applied the change optimistically, so this
    // costs one read and is what makes a rejected write visible rather than
    // leaving the UI showing a filter the database never accepted.
    bb.realtime.publish(PREFERENCES_CHANNEL, { key });
  };

  /**
   * Settle one thread: write the row, then archive. Shared by `settle` and
   * `settleMany` so the bulk path cannot drift from the single one — the
   * ordering below is subtle and there must only be one copy of it.
   */
  const settleOne = async (threadId: string): Promise<void> => {
    // Settling clears any snooze: they are two answers to the same
    // question, and holding both would make the shelf order ambiguous.
    write({
      threadId,
      settledAt: Date.now(),
      snoozedUntil: null,
      snoozedAt: null,
      archivedThreadIds: [],
    });
    // The row first, then the archive. A settled thread stays on screen
    // only because its row says so, so archiving first would blink it out
    // of the list until the row landed.
    const archivedThreadIds = await archiveThread(threadId);
    if (archivedThreadIds.length > 0) {
      // Second write, second publish — and the publish is the point. bb has
      // just evicted the thread from the host's sidebar view, so this is
      // what tells the frontend to fetch it back from `listSettledThreads`.
      // Re-read rather than re-derive: a user who restored the thread while
      // the archive was in flight must not have their un-settle overwritten
      // by the settle that started before it.
      const row = readOne(threadId);
      if (row !== undefined && row.settledAt !== null) {
        write({ ...row, archivedThreadIds });
      }
    }
  };

  const ENVIRONMENT_BRANCH_TTL_MS = 30_000;
  const environmentBranchCache = new Map<string, { at: number; value: Promise<{ environmentId: string; label: string } | null> }>();
  const loadEnvironmentBranch = async (environmentId: string): Promise<{ environmentId: string; label: string } | null> => {
      try {
        const environment = await bb.sdk.environments.get({ environmentId });
        // GitButler owns the primary checkout. Linked worktrees keep their
        // real Git branch and must not inherit the primary workspace's
        // virtual branches. `branchName` is not a guard here: bb records it
        // when an environment is created, so it can predate GitButler.
        if (!environment.isGitRepo || environment.isWorktree || environment.path === null) {
          return null;
        }

        const summary = await gitButlerHost.call(
          "branchSummary",
          { cwd: environment.path },
          { hostId: environment.hostId },
        );
        if (summary.label === null) return null;
        return {
          environmentId,
          label: summary.label,
        };
      } catch {
        // The card keeps bb's own branch label when the environment or its
        // host is unavailable. A sidebar enhancement must not blank rows.
        return null;
      }
  };
  const cachedEnvironmentBranch = (environmentId: string) => {
    const now = Date.now();
    const cached = environmentBranchCache.get(environmentId);
    if (cached !== undefined && now - cached.at < ENVIRONMENT_BRANCH_TTL_MS) return cached.value;
    const value = loadEnvironmentBranch(environmentId);
    environmentBranchCache.set(environmentId, { at: now, value });
    if (environmentBranchCache.size > 500) {
      for (const [key, entry] of environmentBranchCache) if (now - entry.at >= ENVIRONMENT_BRANCH_TTL_MS) environmentBranchCache.delete(key);
    }
    return value;
  };

  bb.rpc.register(gtdSidebarRpcContract, {
    async readPreferences() {
      return { entries: readPreferenceRows() };
    },
    async writePreference({ key, value }) {
      writePreferenceRow(key, value);
      return { ok: true };
    },
    async listEnvironmentBranches({ environmentIds }) {
      const environments = await Promise.all(
        [...new Set(environmentIds)].map((environmentId) => cachedEnvironmentBranch(environmentId)),
      );
      return { environments: environments.filter((environment) => environment !== null) };
    },
    async listProviders() {
      const providers = await bb.sdk.providers.list();
      return {
        providers: providers.map(({ id, displayName, logoUrl }) => ({
          id,
          displayName,
          logoUrl,
        })),
      };
    },
    async listLifecycle() {
      return { rows: readAll() };
    },
    /**
     * The archived threads this plugin settled in the last day, and only
     * those. A thread the user archived through bb itself has no row here and
     * stays out of the sidebar, exactly as it did before any of this existed;
     * one settled longer ago than the window keeps its row and its archive and
     * simply stops being drawn.
     *
     * The window is applied here as well as on the frontend. The frontend's is
     * the live one — it re-cuts on its own clock, so a row ages off screen
     * without a refetch — and this one keeps the response proportional to the
     * shelf instead of to the whole archive.
     */
    async listSettledThreads() {
      const now = Date.now();
      const settledAtById = new Map(
        readAll()
          .filter((row) => row.settledAt !== null && isWithinSettledWindow(row.settledAt, now))
          .map((row) => [row.threadId, row.settledAt as number]),
      );
      if (settledAtById.size === 0) return { threads: [] };
      let archived;
      try {
        archived = await listArchivedThreads(Math.min(...settledAtById.values()) - SETTLED_ARCHIVE_SLACK_MS);
      } catch (error) {
        // The shelf keeps whatever the frontend already had rather than
        // emptying itself over one failed read.
        bb.log.warn(`listing archived threads failed: ${String(error)}`);
        throw error;
      }
      return {
        threads: archived
          .filter((thread) => settledAtById.has(thread.id))
          .map((thread) => ({
            id: thread.id,
            // Non-null by construction: the id came from this map.
            settledAt: settledAtById.get(thread.id) ?? 0,
            projectId: thread.projectId,
            title: thread.title,
            titleFallback: thread.titleFallback,
            parentThreadId: thread.parentThreadId,
            sectionId: thread.sectionId,
            originKind: thread.originKind,
            originPluginId: thread.originPluginId,
            providerId: thread.providerId,
            status: thread.status,
            hasPendingInteraction: thread.hasPendingInteraction,
            isPinned: thread.pinnedAt !== null,
            activity: {
              workflows: thread.activity.activeWorkflowCount,
              backgroundAgents: thread.activity.activeBackgroundAgentCount,
              backgroundCommands: thread.activity.activeBackgroundCommandCount,
              planMode: thread.activity.activePlanModeCount,
              goals: thread.activity.activeGoalCount,
            },
            createdAt: thread.createdAt,
            updatedAt: thread.updatedAt,
            lastReadAt: thread.lastReadAt,
            latestAttentionAt: thread.latestAttentionAt,
          })),
      };
    },
    async settle({ threadId }) {
      await settleOne(threadId);
      return { ok: true };
    },
    async settleMany({ threadIds }) {
      let settled = 0;
      // Sequential on purpose: every settle archives, and an archive reaches
      // the thread's host. Firing a shelf's worth at once would stack that on
      // one machine for no gain the user can see.
      for (const threadId of [...new Set(threadIds)]) {
        try {
          await settleOne(threadId);
          settled += 1;
        } catch (error) {
          // One unreachable host must not strand the rest of the shelf.
          bb.log.warn(`bulk settle failed for thread ${threadId}: ${String(error)}`);
        }
      }
      return { settled };
    },
    async unsettle({ threadId }) {
      // The archive first, then the row — the mirror of settle, for the same
      // reason: clearing the row while the thread is still archived would
      // drop it out of the sidebar entirely.
      await unarchiveThreads(archivedIdsFor(threadId));
      clear(threadId);
      return { ok: true };
    },
    async snooze({ threadId, snoozedUntil }) {
      const now = Date.now();
      // Snoozing a settled thread takes the archive back first: a snoozed row
      // is not on the settled shelf, so the thread has nowhere to be drawn
      // until bb reports it again.
      await unarchiveThreads(archivedIdsFor(threadId));
      write({
        threadId,
        settledAt: null,
        snoozedUntil,
        snoozedAt: now,
        archivedThreadIds: [],
      });
      return { ok: true };
    },
    async unsnooze({ threadId }) {
      clear(threadId);
      return { ok: true };
    },
  });

  // A deleted thread must not leave a row behind that would park a future
  // thread reusing the id, and stale rows accumulate otherwise.
  bb.events.on("thread.deleted", ({ thread }) => {
    clear(thread.id);
  });

  /**
   * The settled shelf's heartbeat.
   *
   * An archived thread is invisible to the host's sidebar view, so no host
   * update can tell the frontend that a settled thread started working or
   * finished a turn. Without this the un-settle rule — new attention brings a
   * thread back — would never fire again for anything on the shelf. A publish
   * only asks the frontend to re-read; the decision stays where it was.
   */
  const republishIfSettled = ({ thread }: { thread: { id: string } }) => {
    if (readOne(thread.id)?.settledAt == null) return;
    bb.realtime.publish(LIFECYCLE_CHANNEL, { threadId: thread.id });
  };
  bb.events.on("thread.active", republishIfSettled);
  bb.events.on("thread.idle", republishIfSettled);
  bb.events.on("thread.failed", republishIfSettled);
}
