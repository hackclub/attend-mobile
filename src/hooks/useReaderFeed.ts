import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { api, ApiError } from '../services/api';
import {
  dropRemovedScans,
  feedFilter,
  feedFilterKey,
  latestReaderScans,
  managedReaderKey,
  mergeReaderScans,
  nextPollDelay,
  scanReader,
  scansForReader,
  type FeedStatus,
  type ReaderScan,
  type ScanReader,
} from '../services/readerFeed';
import type { RemoteScan } from '../types';

// A poll that hasn't answered by now counts as failed, so a hung connection
// shows as a stale feed instead of a quiet reader.
const POLL_TIMEOUT_MS = 8_000;
// After a pause this long, start from the latest scans again instead of
// paging through everything that happened in between.
const RESTART_AFTER_MS = 2 * 60 * 1000;
// Attend lists each deletion for a while, so the same id comes many times.
// Past this many remembered, forgetting them costs one needless refetch.
const MAX_REMEMBERED_REMOVALS = 1_000;

interface ReaderFeedOptions {
  eventId: string | null | undefined;
  /** Follow one scan point; null follows them all. */
  scanContextId: string | null;
  /** Follow one reader (see `managedReaderKey`); null follows them all. */
  reader?: string | null;
  /**
   * Whether this Attend narrows the scan list by reader. One that does is
   * asked for reader scans only, or the followed reader's only.
   */
  narrowed?: boolean;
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
const NO_READERS: ScanReader[] = [];

interface SeenReaders {
  eventId: string;
  list: ScanReader[];
}
const NOBODY_SEEN: SeenReaders = { eventId: '', list: NO_READERS };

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
 *
 * An Attend that narrows the list to reader scans also lists the scans
 * deleted since the cursor, and those leave the feed. A deletion can change
 * which of a person's other scans was their first, too, so one the feed
 * hasn't heard of before sends it back for the latest scans. From that
 * Attend the latest scans, asked for outright, are the current state and
 * replace what was held. An older one's latest scans are mostly not reader
 * scans, so what it sends is only ever added to what is held.
 */
export function useReaderFeed({
  eventId,
  scanContextId,
  reader = null,
  narrowed = false,
  active,
}: ReaderFeedOptions) {
  // What Attend is asked to narrow the list to. A reader Attend can't be
  // asked for by name is followed on the device instead (`scansForReader`),
  // and choosing it changes nothing here.
  const filter = feedFilter(reader, narrowed);
  const { readersOnly, readerId, readerSlug } = filter;
  const base = `${eventId ?? ''}|${scanContextId ?? ''}`;
  const key = `${base}|${feedFilterKey(filter)}`;
  const [feed, setFeed] = useState<FeedState>(() => emptyFeed(key));
  const [isConnected, setIsConnected] = useState<boolean | null>(null);
  const feedRef = useRef(feed);
  // The verbatim `synced_at` of the last page; null asks for the latest scans.
  const cursorRef = useRef<string | null>(null);
  // Every reader a scan has named since the feed opened for this event. While
  // one reader is followed the scans held are only that reader's, and the
  // others must not drop out of the picker.
  const seenRef = useRef<{ eventId: string; byKey: Map<string, string | null> }>(
    { eventId: '', byKey: new Map() }
  );
  const [seen, setSeen] = useState<SeenReaders>(NOBODY_SEEN);
  // The deletions already acted on, for one event.
  const removalsRef = useRef<{ eventId: string; ids: Set<string> }>({ eventId: '', ids: new Set() });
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

  const noteReaders = useCallback((forEvent: string, scans: RemoteScan[]) => {
    let changed = false;
    if (seenRef.current.eventId !== forEvent) {
      seenRef.current = { eventId: forEvent, byKey: new Map() };
      changed = true;
    }
    const { byKey } = seenRef.current;
    for (const scan of scans) {
      const made = scanReader(scan);
      if (!made) continue;
      const known = byKey.get(made.key);
      if (known === undefined || (made.name && made.name !== known)) {
        byKey.set(made.key, made.name ?? known ?? null);
        changed = true;
      }
    }
    if (!changed) return;
    setSeen({
      eventId: forEvent,
      list: [...byKey].map(([readerKey, name]) => ({ key: readerKey, name })),
    });
  }, []);

  useEffect(() => {
    // A different event, scan point or reader is a different feed.
    if (feedRef.current.key !== key) {
      const previous = feedRef.current;
      cursorRef.current = null;
      // The same event and scan point, following another reader: what is
      // already held for that reader shows until Attend answers, when the
      // latest scans replace it.
      const followed = readerId ? managedReaderKey(readerId) : readerSlug ?? null;
      update({
        ...emptyFeed(key),
        scans: previous.key.startsWith(`${base}|`) ? scansForReader(previous.scans, followed) : EMPTY,
      });
    }
    if (!active || !eventId) return;
    if (removalsRef.current.eventId !== eventId) removalsRef.current = { eventId, ids: new Set() };

    const last = feedRef.current.lastSuccessAt;
    if (last !== null && Date.now() - last > RESTART_AFTER_MS) cursorRef.current = null;

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = feedRef.current.consecutiveFailures;
    // Whether Attend is asked for reader scans and nothing else.
    const exact = !!(readersOnly || readerId || readerSlug);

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
          readersOnly,
          readerId,
          readerSlug,
          signal: controller.signal,
          timeoutMs: POLL_TIMEOUT_MS,
        });
        if (stopped) return;

        noteReaders(eventId, page.scans);
        let scans: ReaderScan[];
        // Whether Attend reported a deletion this feed hasn't acted on yet.
        let heardOfRemoval = false;
        if (since === null) {
          scans = exact
            ? latestReaderScans(page.scans)
            : mergeReaderScans(feedRef.current.scans, page.scans).scans;
        } else {
          const removals = removalsRef.current.ids;
          if (removals.size > MAX_REMEMBERED_REMOVALS) removals.clear();
          for (const id of page.removed_scan_ids) {
            if (!removals.has(id)) {
              removals.add(id);
              heardOfRemoval = true;
            }
          }
          scans = mergeReaderScans(dropRemovedScans(feedRef.current.scans, page.removed_scan_ids), page.scans).scans;
        }
        const advanced = !!page.synced_at && page.synced_at !== since;
        // The latest scans again, next, when a deletion may have changed what
        // the ones held say about themselves.
        cursorRef.current = heardOfRemoval ? null : page.synced_at || cursorRef.current;
        failures = 0;
        update({
          key,
          scans,
          lastSuccessAt: Date.now(),
          consecutiveFailures: 0,
          forbidden: false,
        });

        // A full page means more are waiting: fetch the rest straight away.
        // Only a cursor that moved may do that, or a stuck one would spin.
        schedule(heardOfRemoval || (page.has_more && since !== null && advanced) ? 0 : nextPollDelay(0));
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
  }, [active, base, eventId, key, noteReaders, readerId, readerSlug, readersOnly, scanContextId, update]);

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

  return {
    scans: current?.scans ?? EMPTY,
    /** Every reader a scan has named since the feed opened for this event. */
    seenReaders: seen.eventId === (eventId ?? '') ? seen.list : NO_READERS,
    status,
    retry,
  };
}
