import { isReaderSlug, parseReaderScanId } from './readerScans';
import type { Participant, RemoteScan, ScanContext, ScanSource } from '../types';

// The reader monitor's view of GET /events/:id/scans: which scans a reader
// made, in what order, and what can be said about each one. Everything here
// is a scan Attend has already recorded, so nothing is ever a guess; where the
// app hasn't been told something yet, these functions answer null.
//
// An Attend that manages readers narrows the list to reader scans itself,
// says of each scan whether it was the person's first at its scan point, and
// lists the scans deleted since the last request. An older one does none of
// that, and then the app sorts reader scans out of everything and works the
// rest out from what it holds.

/** How many reader scans the monitor keeps. Older ones fall off the end. */
export const READER_FEED_LIMIT = 200;
/** How often the monitor asks for new scans while everything works. */
export const POLL_INTERVAL_MS = 2_000;
export const MAX_POLL_DELAY_MS = 30_000;
/** With no answer from Attend for this long, the feed is no longer live. */
export const FEED_STALE_AFTER_MS = 10_000;
/** A scan that took longer than this to reach Attend was held on the reader. */
export const LATE_SCAN_AFTER_SECONDS = 60;

export interface ReaderScan {
  id: string;
  /** Which reader made it. See `managedReaderKey`. */
  reader: string;
  /** Attend's name for the reader when the scan was fetched, if it has one. */
  readerName?: string | null;
  participantId?: string;
  participantEventId?: string;
  /** When the badge or ticket was read. */
  scannedAt: string;
  /** When the scan reached Attend. Later than scannedAt for a reader that was offline. */
  createdAt: string;
  source?: ScanSource;
  scanContext?: ScanContext | null;
  /**
   * Attend's word on whether this was the person's first scan at its scan
   * point, as of when the scan was fetched. Undefined when it didn't say.
   */
  firstInContext?: boolean;
  /** When Attend says the person was first scanned at this scan point. */
  firstScannedAt?: string;
}

function time(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

// Attend sends scan times to the second.
function second(iso: string): number {
  return Math.floor(time(iso) / 1000);
}

// Which reader made a scan (`scanReader`) and which readers there are
// (`listReaders`) are decided in this file and nowhere else.
//
// A reader paired in Attend is named on each of its scans (`reader`) and
// listed by the event's readers endpoint, so both come from there. A reader
// set up with a token is unknown to Attend: all it says about the device is
// the scan's client_scan_id, `pm3:<reader>:<uuid>`, so for those, and for a
// server that doesn't name readers yet, both come from that prefix.

/**
 * How the monitor refers to a reader: `id:<Attend's id>` for one paired in
 * Attend, and otherwise the slug in its scans. A slug is only ever lower-case
 * letters, digits and dashes, so the two can't be mistaken for each other.
 */
export function managedReaderKey(id: string): string {
  return `id:${id}`;
}

/** Attend's id for a reader paired in Attend, or null for a key that is a slug. */
export function managedReaderId(key: string | null | undefined): string | null {
  return key?.startsWith('id:') && key.length > 3 ? key.slice(3) : null;
}

export interface ScanReader {
  key: string;
  /** Attend's name for it. Null for a token reader, which Attend has no name for. */
  name: string | null;
}

/** The reader that made a scan, or null for a scan no reader made. */
export function scanReader(scan: Pick<RemoteScan, 'client_scan_id' | 'reader'>): ScanReader | null {
  if (scan.reader?.id) {
    return { key: managedReaderKey(scan.reader.id), name: scan.reader.name?.trim() || null };
  }
  const slug = parseReaderScanId(scan.client_scan_id)?.reader;
  return slug ? { key: slug, name: null } : null;
}

/** The scan as the monitor keeps it, or null for one a reader didn't make. */
export function toReaderScan(scan: RemoteScan): ReaderScan | null {
  const reader = scanReader(scan);
  if (!reader) return null;
  return {
    id: scan.id,
    reader: reader.key,
    readerName: reader.name,
    participantId: scan.participant_id,
    participantEventId: scan.participant_event_id,
    scannedAt: scan.scanned_at,
    createdAt: scan.created_at,
    source: scan.source,
    scanContext: scan.scan_context,
    firstInContext: typeof scan.first_scan_in_context === 'boolean' ? scan.first_scan_in_context : undefined,
    firstScannedAt: scan.first_scanned_at || undefined,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FeedFilter {
  readersOnly?: true;
  /** One reader paired in Attend. */
  readerId?: string;
  /** One reader set up with a token. */
  readerSlug?: string;
}

/**
 * What to ask Attend's scan list for when following `reader` (null: every
 * reader). `narrowed` is whether this Attend narrows the list by reader at
 * all; one that doesn't is asked for everything, as before.
 *
 * Attend refuses an id that isn't one and a slug that isn't one, so a reader
 * this can't name to Attend is asked for with every reader's scans, and
 * picked out of them on the device as `scansForReader` does anyway.
 */
export function feedFilter(reader: string | null | undefined, narrowed: boolean): FeedFilter {
  if (!narrowed) return {};
  const id = managedReaderId(reader);
  if (id && UUID.test(id)) return { readerId: id };
  if (reader && !id && isReaderSlug(reader)) return { readerSlug: reader };
  return { readersOnly: true };
}

/** One string per distinct filter, for telling two feeds apart. */
export function feedFilterKey(filter: FeedFilter): string {
  if (filter.readerId) return `id:${filter.readerId}`;
  if (filter.readerSlug) return `slug:${filter.readerSlug}`;
  return filter.readersOnly ? 'readers' : '';
}

/**
 * Newest first, by when the badge or ticket was read. A reader that was
 * offline sends its scans late; they belong where they happened, not on top
 * of people who scanned after them. The rest only breaks ties, so the order
 * never depends on which request brought a scan.
 */
export function compareNewestFirst(a: ReaderScan, b: ReaderScan): number {
  return (
    time(b.scannedAt) - time(a.scannedAt)
    || time(b.createdAt) - time(a.createdAt)
    || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

export interface MergedReaderScans {
  scans: ReaderScan[];
  /** The reader scans in `incoming` that weren't already known. */
  added: ReaderScan[];
}

/**
 * Adds a page of scans to the ones already known. Scans a reader didn't make
 * are dropped, a scan delivered twice is kept once, and the result is newest
 * first and no longer than `limit`.
 */
export function mergeReaderScans(
  current: ReaderScan[],
  incoming: RemoteScan[],
  limit = READER_FEED_LIMIT
): MergedReaderScans {
  const known = new Set(current.map(scan => scan.id));
  const added: ReaderScan[] = [];
  for (const remote of incoming) {
    const scan = toReaderScan(remote);
    if (!scan || known.has(scan.id)) continue;
    known.add(scan.id);
    added.push(scan);
  }
  if (added.length === 0) return { scans: current, added };
  const scans = [...current, ...added].sort(compareNewestFirst).slice(0, limit);
  return { scans, added };
}

/**
 * The scans to hold after Attend listed the latest ones outright (a request
 * without `since`). That list is the current state, so it replaces what was
 * held: a scan undone while nobody was asking is simply not in it.
 */
export function latestReaderScans(incoming: RemoteScan[], limit = READER_FEED_LIMIT): ReaderScan[] {
  return mergeReaderScans([], incoming, limit).scans;
}

/**
 * Drops the scans Attend says were deleted. The same array when none of the
 * ones held were: the ids cover the whole event, and most are someone else's.
 */
export function dropRemovedScans(scans: ReaderScan[], removedIds: readonly string[]): ReaderScan[] {
  if (removedIds.length === 0 || scans.length === 0) return scans;
  const removed = new Set(removedIds);
  const kept = scans.filter(scan => !removed.has(scan.id));
  return kept.length === scans.length ? scans : kept;
}

export interface ReaderOption {
  /** See `managedReaderKey`. */
  key: string;
  /** Attend's name for it, or the one staff gave it on this device. */
  name: string | null;
  /** What to call it: the name, or else the slug. */
  label: string;
  /** Whether it is paired in Attend, as opposed to set up with a token. */
  managed: boolean;
  scanCount: number;
  lastScannedAt: string | null;
}

/**
 * The readers to offer in the monitor's picker: every reader paired to the
 * event in Attend (`paired`), every reader with a scan in the feed or seen in
 * one since the monitor opened (`seen`: while one reader is followed, the
 * feed holds only that reader's scans), every reader set up from this device
 * (it may not have scanned anyone yet), and the one being followed, so it
 * never drops out of its own picker.
 *
 * A paired reader goes by the name Attend has for it now, and failing that
 * the name on its newest scan. A token reader goes by the name staff gave it
 * on this device (`names`, by slug), and failing that its slug.
 */
export function listReaders(
  scans: ReaderScan[],
  names: Record<string, string> = {},
  selected?: string | null,
  paired: { id: string; name: string }[] = [],
  seen: ScanReader[] = []
): ReaderOption[] {
  const readers = new Map<string, ReaderOption>();
  const ensure = (key: string, attendName?: string | null): ReaderOption => {
    let reader = readers.get(key);
    if (!reader) {
      const managed = managedReaderId(key) !== null;
      const name = (managed ? attendName?.trim() : names[key]) || null;
      reader = {
        key,
        name,
        label: name ?? (managed ? 'Unnamed reader' : key),
        managed,
        scanCount: 0,
        lastScannedAt: null,
      };
      readers.set(key, reader);
    } else if (!reader.name && reader.managed && attendName?.trim()) {
      reader.name = attendName.trim();
      reader.label = reader.name;
    }
    return reader;
  };

  for (const reader of paired) ensure(managedReaderKey(reader.id), reader.name);
  for (const slug of Object.keys(names)) ensure(slug);
  if (selected) ensure(selected);
  for (const reader of seen) ensure(reader.key, reader.name);
  for (const scan of scans) {
    const reader = ensure(scan.reader, scan.readerName);
    reader.scanCount += 1;
    if (!reader.lastScannedAt || time(scan.scannedAt) > time(reader.lastScannedAt)) {
      reader.lastScannedAt = scan.scannedAt;
    }
  }

  return [...readers.values()].sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' })
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

/** The scans one reader made, or all of them when no reader is chosen. */
export function scansForReader(scans: ReaderScan[], reader?: string | null): ReaderScan[] {
  return reader ? scans.filter(scan => scan.reader === reader) : scans;
}

export type ScanOrdinal = 'first' | 'repeat';

export interface ScanStanding {
  /** Null while the app hasn't been told enough to say. */
  ordinal: ScanOrdinal | null;
  /** For a repeat, when the person was first scanned at this scan point. */
  firstScannedAt?: string;
}

/**
 * Whether a scan was the person's first at its scan point or a repeat.
 *
 * Attend calls a scan the first when nothing at that scan point is earlier,
 * going by when each scan happened.
 *
 * An Attend that manages readers says which it was with the scan
 * (`firstInContext`), as of when the scan was fetched. An earlier scan of the
 * same person that reached the feed after that, from a reader that was
 * offline, makes it a repeat all the same, so the other scans held are read
 * too. (A scan undone since can make a repeat the first again; the feed
 * fetches the list afresh when Attend reports a deletion.)
 *
 * An older Attend doesn't say, and then this reads it off what Attend has
 * said elsewhere: the person's record, which lists their first scan at each
 * scan point, and the other scans in the feed. A record fetched before the
 * scan was made doesn't mention it, and then the answer is null, not a guess.
 */
export function scanStanding(
  scan: ReaderScan,
  participant: Pick<Participant, 'scans_by_context'> | undefined,
  scans: ReaderScan[]
): ScanStanding {
  const contextId = scan.scanContext?.id;
  const told = typeof scan.firstInContext === 'boolean';
  if (!contextId || !scan.participantEventId) {
    // Nothing to compare it with, but Attend's own word still stands.
    if (!told) return { ordinal: null };
    return scan.firstInContext
      ? { ordinal: 'first' }
      : { ordinal: 'repeat', firstScannedAt: scan.firstScannedAt };
  }

  // The earliest other scan of this person at this scan point that came
  // before this one.
  let earlier: ReaderScan | undefined;
  for (const other of scans) {
    if (
      other.id !== scan.id
      && other.participantEventId === scan.participantEventId
      && other.scanContext?.id === contextId
      && compareNewestFirst(scan, other) < 0
      && (!earlier || compareNewestFirst(earlier, other) < 0)
    ) {
      earlier = other;
    }
  }
  let earliest = earlier?.scannedAt;

  if (told) {
    const said = scan.firstInContext ? undefined : scan.firstScannedAt;
    if (said && (!earliest || time(said) < time(earliest))) earliest = said;
    if (earliest || !scan.firstInContext) return { ordinal: 'repeat', firstScannedAt: earliest };
    return { ordinal: 'first' };
  }

  const first = participant?.scans_by_context
    ?.find(context => context.scan_context_id === contextId)
    ?.first_scanned_at;
  if (first && second(first) < second(scan.scannedAt)) {
    if (!earliest || time(first) < time(earliest)) earliest = first;
  }

  if (earliest) return { ordinal: 'repeat', firstScannedAt: earliest };
  if (first && second(first) === second(scan.scannedAt)) return { ordinal: 'first' };
  return { ordinal: null };
}

/**
 * Whether the app has everything it can show for a scan: the person, whether
 * this was their first scan at the scan point, and a record of them that has
 * caught up with it. Until then the person's record is worth fetching again.
 *
 * A first scan is written into the person's record, so a record that doesn't
 * mention it was fetched before it. Attend may already have said the scan was
 * the first, but the card also shows what the record says about the person,
 * and that is as old as the record.
 */
export function scanIsSettled(
  scan: ReaderScan,
  participant: Pick<Participant, 'scans_by_context'> | undefined,
  scans: ReaderScan[]
): boolean {
  if (!scan.participantEventId) return true;
  if (!participant) return false;
  const contextId = scan.scanContext?.id;
  if (!contextId) return true;
  const { ordinal } = scanStanding(scan, participant, scans);
  if (ordinal !== 'first') return ordinal !== null;
  const recorded = participant.scans_by_context
    ?.find(context => context.scan_context_id === contextId)
    ?.first_scanned_at;
  return !!recorded && second(recorded) <= second(scan.scannedAt);
}

/** Seconds a scan waited on its reader before Attend had it, if it was held. */
export function lateBySeconds(scan: ReaderScan): number | null {
  const seconds = Math.round((time(scan.createdAt) - time(scan.scannedAt)) / 1000);
  return seconds > LATE_SCAN_AFTER_SECONDS ? seconds : null;
}

/** How a reader read the person: their NFC badge, or the QR code on their ticket. */
export function scanMethodLabel(source?: ScanSource | null): string | null {
  switch (source) {
    case 'nfc':
      return 'Badge';
    case 'qr':
      return 'Ticket';
    case 'manual':
      return 'Manual';
    default:
      return null;
  }
}

/** How long to wait before asking again, backing off while requests fail. */
export function nextPollDelay(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return POLL_INTERVAL_MS;
  return Math.min(POLL_INTERVAL_MS * 2 ** Math.min(consecutiveFailures, 10), MAX_POLL_DELAY_MS);
}

export type FeedHealth =
  // Nothing has come back yet.
  | 'connecting'
  // Attend answered a moment ago: no new scan means nobody has scanned.
  | 'live'
  // This device has no connection.
  | 'offline'
  // This device is connected, but Attend isn't answering.
  | 'stale'
  // Attend refuses to list scans for this role.
  | 'forbidden';

export interface FeedStatus {
  /** When Attend last answered, as Date.now(). */
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  forbidden: boolean;
  /** What the device says about its own connection. Null when it can't tell. */
  isConnected: boolean | null;
}

/**
 * What staff can rely on right now. Only `live` means a quiet screen is a
 * quiet reader; every other state says the screen itself may be behind.
 */
export function feedHealth(status: FeedStatus, now: number): FeedHealth {
  if (status.forbidden) return 'forbidden';
  if (status.isConnected === false) return 'offline';
  if (status.lastSuccessAt !== null && now - status.lastSuccessAt <= FEED_STALE_AFTER_MS) {
    return 'live';
  }
  if (status.lastSuccessAt === null && status.consecutiveFailures === 0) return 'connecting';
  return 'stale';
}

/** "just now", "12 s ago", "4 min ago", "2 h ago", then the day. */
export function formatAge(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
