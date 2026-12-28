import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { api, ApiError } from '../services/api';
import {
  mergeReaderScans,
  nextPollDelay,
  type FeedStatus,
  type ReaderScan,
} from '../services/readerFeed';

// A poll that hasn't answered by now counts as failed, so a hung connection
// shows as a stale feed instead of a quiet reader.
const POLL_TIMEOUT_MS = 8_000;
// After a pause this long, start from the latest scans again instead of
// paging through everything that happened in between.
const RESTART_AFTER_MS = 2 * 60 * 1000;

interface ReaderFeedOptions {
  eventId: string | null | undefined;
  /** Follow one scan point; null follows them all. */
  scanContextId: string | null;
  /** Poll only while this is true: screen focused, app in the foreground. */
  active: boolean;
}

interface FeedState {
  key: string;
  scans: ReaderScan[];
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  forbidden: boolean;
}

const EMPTY: ReaderScan[] = [];

function emptyFeed(key: string): FeedState {
  return { key, scans: EMPTY, lastSuccessAt: null, consecutiveFailures: 0, forbidden: false };
}

/**
 * The scans an event's check-in readers have made, kept up to date by asking
 * Attend for new ones every couple of seconds.
 *
 * It opens with the latest scans, then follows the `synced_at` cursor so each
 * request brings only what came after the last. Requests stop the moment
 * `active` turns false and back off while they fail. Every scan here is one
 * Attend has recorded.
 */
export function useReaderFeed({ eventId, scanContextId, active }: ReaderFeedOptions) {
  const key = `${eventId ?? ''}|${scanContextId ?? ''}`;
  const [feed, setFeed] = useState<FeedState>(() => emptyFeed(key));
  const [isConnected, setIsConnected] = useState<boolean | null>(null);
  const feedRef = useRef(feed);
  // The verbatim `synced_at` of the last page; null asks for the latest scans.
  const cursorRef = useRef<string | null>(null);
  const kickRef = useRef<(() => void) | null>(null);
  const connectedRef = useRef<boolean | null>(null);

  const update = useCallback((next: FeedState) => {
    feedRef.current = next;
    setFeed(next);
  }, []);

  useEffect(() => {
    if (!active) return;
    const unsubscribe = NetInfo.addEventListener(network => {
      const wasOffline = connectedRef.current === false;
      connectedRef.current = network.isConnected;
      setIsConnected(network.isConnected);
      // Back online: ask now instead of waiting out a backed-off retry.
      if (wasOffline && network.isConnected) kickRef.current?.();
    });
    return unsubscribe;
  }, [active]);

  useEffect(() => {
    // A different event or scan point is a different feed.
    if (feedRef.current.key !== key) {
      cursorRef.current = null;
      update(emptyFeed(key));
    }
    if (!active || !eventId) return;

    const last = feedRef.current.lastSuccessAt;
    if (last !== null && Date.now() - last > RESTART_AFTER_MS) cursorRef.current = null;

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = feedRef.current.consecutiveFailures;

    const schedule = (delay: number) => {
      if (stopped) return;
      timer = setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      timer = null;
      inFlight = true;
      controller = new AbortController();
      const since = cursorRef.current;
      try {
        const page = await api.getScans(eventId, since ?? undefined, {
          scanContextId,
          signal: controller.signal,
          timeoutMs: POLL_TIMEOUT_MS,
        });
        if (stopped) return;

        const merged = mergeReaderScans(feedRef.current.scans, page.scans);
        const advanced = !!page.synced_at && page.synced_at !== since;
        if (page.synced_at) cursorRef.current = page.synced_at;
        failures = 0;
        update({
          key,
          scans: merged.scans,
          lastSuccessAt: Date.now(),
          consecutiveFailures: 0,
          forbidden: false,
        });

        // A full page means more are waiting: fetch the rest straight away.
        // Only a cursor that moved may do that, or a stuck one would spin.
        schedule(page.has_more && since !== null && advanced ? 0 : nextPollDelay(0));
      } catch (error) {
        if (stopped) return;
        failures += 1;
        update({
          ...feedRef.current,
          consecutiveFailures: failures,
          forbidden: error instanceof ApiError && error.isForbidden,
        });
        schedule(nextPollDelay(failures));
      } finally {
        inFlight = false;
      }
    };

    kickRef.current = () => {
      if (stopped || inFlight) return;
      if (timer) clearTimeout(timer);
      void poll();
    };
    void poll();

    return () => {
      stopped = true;
      kickRef.current = null;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [active, eventId, key, scanContextId, update]);

  /** Ask now, without waiting for the next poll. */
  const retry = useCallback(() => kickRef.current?.(), []);

  // A feed for another event or scan point is never shown, not even for the
  // one render before it is cleared.
  const current = feed.key === key ? feed : null;
  const status: FeedStatus = useMemo(
    () => ({
      lastSuccessAt: current?.lastSuccessAt ?? null,
      consecutiveFailures: current?.consecutiveFailures ?? 0,
      forbidden: current?.forbidden ?? false,
      isConnected,
    }),
    [current?.lastSuccessAt, current?.consecutiveFailures, current?.forbidden, isConnected]
  );

  return { scans: current?.scans ?? EMPTY, status, retry };
}
