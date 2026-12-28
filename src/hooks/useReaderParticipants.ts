import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { api, ApiError } from '../services/api';
import { ParticipantIndex } from '../services/participantIndex';
import { scanIsSettled, type ReaderScan } from '../services/readerFeed';
import { syncService } from '../services/sync';
import type { Participant } from '../types';

// How often one scan may send the app back to Attend for its person.
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 3_000;
// People the roster doesn't list are fetched one at a time, so only for the
// newest few scans.
const SINGLE_LOOKUP_LIMIT = 8;
const NO_ATTEMPTS: Record<string, number> = {};

interface ReaderParticipantsOptions {
  eventId: string | null | undefined;
  /** Every scan in the feed, for telling a first scan from a repeat. */
  scans: ReaderScan[];
  /** The scans on screen: the only ones worth fetching anyone for. */
  visible: ReaderScan[];
  /** Fetch only while this is true. */
  active: boolean;
}

function sameRecord(a: Participant | undefined, b: Participant): boolean {
  return (
    !!a
    && a.updated_at === b.updated_at
    && JSON.stringify(a.scans_by_context ?? null) === JSON.stringify(b.scans_by_context ?? null)
  );
}

/**
 * The person behind each reader scan.
 *
 * A scan in the feed names a registration and little else, so the person
 * comes from the roster the app already holds. A first scan changes that
 * person's record in Attend, so a record that doesn't mention it was fetched
 * before it, and what it tells staff (safety alerts, groups, a freedom
 * waiver status) may be out of date as well. On an Attend that doesn't say
 * so with the scan, the record is also what says whether the scan was the
 * person's first. So each batch of new scans is followed by one incremental
 * roster refresh. Someone the roster still doesn't list is asked for by id.
 */
export function useReaderParticipants({ eventId, scans, visible, active }: ReaderParticipantsOptions) {
  const { state, updateParticipant } = useApp();
  const index = useMemo(() => new ParticipantIndex(state.participants), [state.participants]);
  // People fetched by id because the roster doesn't list them.
  const [fetched, setFetched] = useState<{ eventId: string; byRegistration: Record<string, Participant> }>(
    { eventId: '', byRegistration: {} }
  );
  const [running, setRunning] = useState(false);
  // How many times each scan has sent the app to Attend, for one event.
  const [tried, setTried] = useState<{ eventId: string; counts: Record<string, number> }>(
    { eventId: '', counts: {} }
  );
  const attempts = tried.eventId === eventId ? tried.counts : NO_ATTEMPTS;
  const eventIdRef = useRef(eventId);
  useEffect(() => {
    eventIdRef.current = eventId;
  }, [eventId]);

  const find = useCallback(
    (scan: ReaderScan): Participant | undefined => {
      const listed = (scan.participantEventId ? index.find(scan.participantEventId) : undefined)
        ?? (scan.participantId ? index.find(scan.participantId) : undefined);
      if (listed) return listed;
      if (!scan.participantEventId || fetched.eventId !== eventId) return undefined;
      return fetched.byRegistration[scan.participantEventId];
    },
    [eventId, fetched, index]
  );

  const findRef = useRef(find);
  useEffect(() => {
    findRef.current = find;
  }, [find]);

  const run = useCallback(
    async (forEvent: string, pending: ReaderScan[]) => {
      setRunning(true);
      setTried(current => {
        const counts = { ...(current.eventId === forEvent ? current.counts : {}) };
        for (const scan of pending) counts[scan.id] = (counts[scan.id] ?? 0) + 1;
        return { eventId: forEvent, counts };
      });
      try {
        // Never throws: offline, it answers with the cached roster.
        const roster = await syncService.refreshParticipants(forEvent);
        if (eventIdRef.current !== forEvent) return;
        const byRegistration = new Map(roster.map(person => [person.participant_event_id, person]));

        const unlisted: string[] = [];
        const seen = new Set<string>();
        for (const scan of pending) {
          const registration = scan.participantEventId;
          if (!registration || seen.has(registration)) continue;
          seen.add(registration);
          const fresh = byRegistration.get(registration);
          if (!fresh) {
            unlisted.push(registration);
          } else if (!sameRecord(findRef.current(scan), fresh)) {
            updateParticipant(fresh, forEvent);
          }
        }

        for (const registration of unlisted.slice(0, SINGLE_LOOKUP_LIMIT)) {
          try {
            const person = await api.getParticipant(forEvent, registration);
            if (eventIdRef.current !== forEvent) return;
            setFetched(current => ({
              eventId: forEvent,
              byRegistration: {
                ...(current.eventId === forEvent ? current.byRegistration : {}),
                [registration]: person,
              },
            }));
          } catch (error) {
            // A role Attend refuses gets the same answer for everyone.
            if (error instanceof ApiError && error.isForbidden) break;
          }
        }
      } finally {
        setRunning(false);
      }
    },
    [updateParticipant]
  );

  useEffect(() => {
    if (!active || !eventId || running) return;
    const pending = visible.filter(
      scan => (attempts[scan.id] ?? 0) < MAX_ATTEMPTS && !scanIsSettled(scan, find(scan), scans)
    );
    if (pending.length === 0) return;
    // A scan nobody has asked about yet goes now; a second try waits a moment.
    const isNew = pending.some(scan => !(scan.id in attempts));
    const timer = setTimeout(() => void run(eventId, pending), isNew ? 0 : RETRY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [active, attempts, eventId, find, run, running, scans, visible]);

  /** Whether the app is still trying to find out more about this scan. */
  const isLookingUp = useCallback(
    (scan: ReaderScan): boolean =>
      active
      && (attempts[scan.id] ?? 0) < MAX_ATTEMPTS
      && !scanIsSettled(scan, find(scan), scans),
    [active, attempts, find, scans]
  );

  return { find, isLookingUp };
}
