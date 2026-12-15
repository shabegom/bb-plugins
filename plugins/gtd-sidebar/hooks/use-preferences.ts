import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { gtdSidebarRpcContract } from "@/server";
import { useRetryingRead } from "@/hooks/use-retrying-read";

const EMPTY: ReadonlyMap<string, string> = new Map();

export interface PreferencesApi {
  /** Raw stored values. Callers decode with `lib/preferences.ts`. */
  values: ReadonlyMap<string, string>;
  /**
   * True until the first read answers. Callers that would otherwise paint a
   * default over the user's real choice should wait on this: showing every
   * project for one round trip and then hiding four of them is the same
   * flicker `warm-start.ts` exists to remove, in the one place a stale value
   * would be worse than a late one.
   */
  isLoading: boolean;
  /** Write one preference, applied locally first. */
  set: (key: string, value: string) => void;
}

/**
 * The plugin's view preferences, shared by every window and device on this bb.
 *
 * Optimistic: `set` moves the local value before the round trip, because these
 * back direct manipulation — a checkbox that waited for the server to answer
 * would feel broken on a slow link. The write is not assumed to have
 * succeeded, though. The backend publishes on every accepted write and this
 * re-reads, so a rejected or lost write shows up as the value snapping back to
 * what was actually stored, rather than as a filter the user believes is set
 * and the database has never heard of.
 */
export function usePreferences(): PreferencesApi {
  const rpc = useRpc<typeof gtdSidebarRpcContract>();
  const [values, setValues] = useState<ReadonlyMap<string, string>>(EMPTY);
  const [isLoading, setIsLoading] = useState(true);

  // Same ordering hazard as the settled rows: a publish racing an in-flight
  // read would otherwise let an older snapshot land last and undo the toggle
  // the user just made.
  const requestSeq = useRef(0);
  const readPreferences = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const result = await rpc.call("readPreferences", {});
      if (seq !== requestSeq.current) return;
      setValues(new Map(result.entries.map((entry) => [entry.key, entry.value])));
      setIsLoading(false);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      throw error;
    }
  }, [rpc]);

  const refresh = useRetryingRead(readPreferences);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useRealtime("preferences", () => {
    refresh();
  });

  // A publish that lands while the socket is down is gone for good. Only a
  // RE-connection re-reads; the first connect is the mount, whose own read is
  // already in flight.
  const connectionState = useRealtimeConnectionState();
  const previousConnectionState = useRef(connectionState);
  useEffect(() => {
    const previous = previousConnectionState.current;
    previousConnectionState.current = connectionState;
    if (previous === "reconnecting" && connectionState === "connected") {
      refresh();
    }
  }, [connectionState, refresh]);

  const set = useCallback(
    (key: string, value: string) => {
      setValues((current) => {
        if (current.get(key) === value) return current;
        const next = new Map(current);
        next.set(key, value);
        return next;
      });
      void rpc.call("writePreference", { key, value }).catch(() => {
        // The publish-and-re-read above is the correction path, and it covers
        // the case this one cannot see: a write that reached the database and
        // whose response was lost. Re-reading here as well would race the
        // optimistic value on a link that is merely slow.
        refresh();
      });
    },
    [refresh, rpc],
  );

  return useMemo(() => ({ values, isLoading, set }), [isLoading, set, values]);
}
