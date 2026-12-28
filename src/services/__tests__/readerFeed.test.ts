import {
  FEED_STALE_AFTER_MS,
  MAX_POLL_DELAY_MS,
  POLL_INTERVAL_MS,
  compareNewestFirst,
  dropRemovedScans,
  feedFilter,
  feedFilterKey,
  feedHealth,
  formatAge,
  lateBySeconds,
  latestReaderScans,
  listReaders,
  managedReaderId,
  managedReaderKey,
  mergeReaderScans,
  nextPollDelay,
  scanIsSettled,
  scanMethodLabel,
  scanReader,
  scanStanding,
  scansForReader,
  toReaderScan,
  type FeedStatus,
  type ReaderScan,
} from '../readerFeed';
import type { Participant, ReaderRef, RemoteScan, ScanByContext, ScanContext } from '../../types';

const DOORS: ScanContext = { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false };
const LUNCH: ScanContext = { id: 'ctx-lunch', name: 'Lunch', checks_in: false, is_airport: false };

let nextId = 0;

beforeEach(() => {
  nextId = 0;
});

// `reader` is the slug in the scan's id, as a token reader sends it. `paired`
// is the reader Attend names on the scan, for one paired in Attend.
type ScanOverrides = Omit<Partial<RemoteScan>, 'reader'> & {
  reader?: string | null;
  paired?: ReaderRef | null;
};

function remote(overrides: ScanOverrides = {}): RemoteScan {
  const { reader = 'door-1', paired, ...rest } = overrides;
  nextId += 1;
  const id = `scan-${String(nextId).padStart(3, '0')}`;
  return {
    id,
    participant_id: 'person-1',
    participant_event_id: 'reg-1',
    scanned_at: '2026-12-28T10:00:00Z',
    created_at: '2026-12-28T10:00:00Z',
    scanned_by: 'Reader Token',
    client_scan_id: reader === null ? null : `pm3:${reader}:uuid-${id}`,
    source: 'nfc',
    scan_context: DOORS,
    ...(paired === undefined ? {} : { reader: paired }),
    ...rest,
  };
}

function reader(overrides: ScanOverrides = {}): ReaderScan {
  return toReaderScan(remote(overrides)) as ReaderScan;
}

function record(...contexts: Partial<ScanByContext>[]): Pick<Participant, 'scans_by_context'> {
  return {
    scans_by_context: contexts.map(context => ({
      scan_context_id: DOORS.id,
      scan_context_name: DOORS.name,
      checks_in: true,
      is_airport: false,
      scan_count: 1,
      ...context,
    })),
  };
}

describe('toReaderScan', () => {
  it('keeps what the monitor shows about a reader scan', () => {
    expect(
      toReaderScan(remote({ id: 's1', reader: 'door-2', source: 'qr', scan_context: LUNCH }))
    ).toEqual({
      id: 's1',
      reader: 'door-2',
      readerName: null,
      participantId: 'person-1',
      participantEventId: 'reg-1',
      scannedAt: '2026-12-28T10:00:00Z',
      createdAt: '2026-12-28T10:00:00Z',
      source: 'qr',
      scanContext: LUNCH,
    });
  });

  it('keeps Attend’s word on whether it was the person’s first scan there', () => {
    const first = toReaderScan(remote({ first_scan_in_context: true, first_scanned_at: '2026-12-28T10:00:00Z' }));
    expect(first).toMatchObject({ firstInContext: true, firstScannedAt: '2026-12-28T10:00:00Z' });

    const repeat = toReaderScan(remote({ first_scan_in_context: false, first_scanned_at: '2026-12-28T09:00:00Z' }));
    expect(repeat).toMatchObject({ firstInContext: false, firstScannedAt: '2026-12-28T09:00:00Z' });
  });

  it('claims neither when Attend doesn’t say', () => {
    const scan = toReaderScan(remote()) as ReaderScan;

    expect(scan.firstInContext).toBeUndefined();
    expect(scan.firstScannedAt).toBeUndefined();
    expect(toReaderScan(remote({ first_scan_in_context: 'yes' as never }))?.firstInContext).toBeUndefined();
  });

  it('is null for a scan from a phone or the web', () => {
    expect(toReaderScan(remote({ reader: null }))).toBeNull();
    expect(toReaderScan(remote({ client_scan_id: '8d3c1f52-7a0e-4b61-9f5e-2c1d0a9b8e7f' }))).toBeNull();
    expect(toReaderScan(remote({ client_scan_id: undefined }))).toBeNull();
  });
});

describe('mergeReaderScans', () => {
  it('keeps only the scans a reader made', () => {
    const { scans, added } = mergeReaderScans([], [
      remote({ id: 'phone', reader: null }),
      remote({ id: 'reader' }),
      remote({ id: 'web', client_scan_id: 'web:abc' }),
    ]);

    expect(scans.map(scan => scan.id)).toEqual(['reader']);
    expect(added.map(scan => scan.id)).toEqual(['reader']);
  });

  it('orders newest first by when each scan happened, whatever order they arrive in', () => {
    // A `since` page is oldest first; the opening page is newest first.
    const oldestFirst = [
      remote({ id: 'a', scanned_at: '2026-12-28T10:00:01Z', created_at: '2026-12-28T10:00:01Z' }),
      remote({ id: 'b', scanned_at: '2026-12-28T10:00:05Z', created_at: '2026-12-28T10:00:05Z' }),
      remote({ id: 'c', scanned_at: '2026-12-28T10:00:09Z', created_at: '2026-12-28T10:00:09Z' }),
    ];

    expect(mergeReaderScans([], oldestFirst).scans.map(scan => scan.id)).toEqual(['c', 'b', 'a']);
    expect(mergeReaderScans([], [...oldestFirst].reverse()).scans.map(scan => scan.id))
      .toEqual(['c', 'b', 'a']);
  });

  it('puts a scan a reader sent late where it happened, not on top', () => {
    const live = mergeReaderScans([], [
      remote({ id: 'live', scanned_at: '2026-12-28T10:05:00Z', created_at: '2026-12-28T10:05:00Z' }),
    ]).scans;

    const { scans, added } = mergeReaderScans(live, [
      remote({ id: 'held', scanned_at: '2026-12-28T10:01:00Z', created_at: '2026-12-28T10:09:00Z' }),
    ]);

    expect(scans.map(scan => scan.id)).toEqual(['live', 'held']);
    expect(added.map(scan => scan.id)).toEqual(['held']);
  });

  it('breaks a tie on the time Attend recorded the scan, then on its id', () => {
    const { scans } = mergeReaderScans([], [
      remote({ id: 'b', created_at: '2026-12-28T10:00:02Z' }),
      remote({ id: 'a', created_at: '2026-12-28T10:00:02Z' }),
      remote({ id: 'c', created_at: '2026-12-28T10:00:01Z' }),
    ]);

    expect(scans.map(scan => scan.id)).toEqual(['b', 'a', 'c']);
  });

  it('keeps a scan once when a page delivers it again', () => {
    const first = mergeReaderScans([], [remote({ id: 'a' }), remote({ id: 'b' })]);
    const again = mergeReaderScans(first.scans, [
      remote({ id: 'b' }),
      remote({ id: 'c', scanned_at: '2026-12-28T10:00:30Z' }),
      remote({ id: 'c', scanned_at: '2026-12-28T10:00:30Z' }),
    ]);

    expect(again.scans.map(scan => scan.id)).toEqual(['c', 'b', 'a']);
    expect(again.added.map(scan => scan.id)).toEqual(['c']);
  });

  it('hands back the same list when a page brings nothing new', () => {
    const first = mergeReaderScans([], [remote({ id: 'a' })]);

    const empty = mergeReaderScans(first.scans, []);
    const onlyPhones = mergeReaderScans(first.scans, [remote({ reader: null })]);
    const onlyKnown = mergeReaderScans(first.scans, [remote({ id: 'a' })]);

    for (const merged of [empty, onlyPhones, onlyKnown]) {
      expect(merged.scans).toBe(first.scans);
      expect(merged.added).toEqual([]);
    }
  });

  it('drops the oldest scans past the limit', () => {
    const page = [1, 2, 3, 4, 5].map(minute =>
      remote({ id: `m${minute}`, scanned_at: `2026-12-28T10:0${minute}:00Z` })
    );

    const { scans, added } = mergeReaderScans([], page, 3);

    expect(scans.map(scan => scan.id)).toEqual(['m5', 'm4', 'm3']);
    // Still reported: they are new, even if there is no room to show them.
    expect(added).toHaveLength(5);
  });

  it('does not change the list it was given', () => {
    const current = mergeReaderScans([], [remote({ id: 'a' })]).scans;
    const snapshot = [...current];

    mergeReaderScans(current, [remote({ id: 'b', scanned_at: '2026-12-28T11:00:00Z' })]);

    expect(current).toEqual(snapshot);
  });
});

describe('compareNewestFirst', () => {
  it('sorts a scan with an unreadable time last instead of throwing', () => {
    const scans = [
      reader({ id: 'bad', scanned_at: 'not a time', created_at: 'not a time' }),
      reader({ id: 'good' }),
    ];

    expect(scans.sort(compareNewestFirst).map(scan => scan.id)).toEqual(['good', 'bad']);
  });
});

describe('listReaders', () => {
  it('lists each reader in the feed with its count and latest scan', () => {
    const scans = mergeReaderScans([], [
      remote({ reader: 'door-2', scanned_at: '2026-12-28T10:00:00Z' }),
      remote({ reader: 'door-1', scanned_at: '2026-12-28T10:01:00Z' }),
      remote({ reader: 'door-1', scanned_at: '2026-12-28T10:03:00Z' }),
      remote({ reader: 'door-1', scanned_at: '2026-12-28T10:02:00Z' }),
      remote({ reader: null, scanned_at: '2026-12-28T10:09:00Z' }),
    ]).scans;

    expect(listReaders(scans)).toEqual([
      { key: 'door-1', name: null, label: 'door-1', managed: false, scanCount: 3, lastScannedAt: '2026-12-28T10:03:00Z' },
      { key: 'door-2', name: null, label: 'door-2', managed: false, scanCount: 1, lastScannedAt: '2026-12-28T10:00:00Z' },
    ]);
  });

  it('shows the name staff gave a reader in place of its slug', () => {
    const scans = [reader({ reader: 'door-1' })];

    expect(listReaders(scans, { 'door-1': 'Door 1' })[0]).toMatchObject({
      key: 'door-1',
      name: 'Door 1',
      label: 'Door 1',
      scanCount: 1,
    });
  });

  it('includes a reader set up here that has not scanned anyone yet', () => {
    expect(listReaders([], { 'side-gate': 'Side gate' })).toEqual([
      { key: 'side-gate', name: 'Side gate', label: 'Side gate', managed: false, scanCount: 0, lastScannedAt: null },
    ]);
  });

  it('lists a reader paired in Attend under the name Attend has for it', () => {
    const scans = [reader({ paired: { id: 'r-1', name: 'Front door' } })];

    expect(listReaders(scans)).toEqual([
      {
        key: 'id:r-1',
        name: 'Front door',
        label: 'Front door',
        managed: true,
        scanCount: 1,
        lastScannedAt: '2026-12-28T10:00:00Z',
      },
    ]);
  });

  it('includes a paired reader that has not scanned anyone yet', () => {
    expect(listReaders([], {}, null, [{ id: 'r-2', name: 'Lunch line' }])).toEqual([
      { key: 'id:r-2', name: 'Lunch line', label: 'Lunch line', managed: true, scanCount: 0, lastScannedAt: null },
    ]);
  });

  it('prefers the name Attend has now to the one on an older scan', () => {
    const scans = [reader({ paired: { id: 'r-1', name: 'Door 1' } })];

    const [option] = listReaders(scans, {}, null, [{ id: 'r-1', name: 'Front door' }]);

    expect(option).toMatchObject({ key: 'id:r-1', label: 'Front door', scanCount: 1 });
  });

  it('counts a renamed paired reader once, under its newest name', () => {
    const scans = [
      reader({ paired: { id: 'r-1', name: 'Front door' }, scanned_at: '2026-12-28T10:05:00Z' }),
      reader({ paired: { id: 'r-1', name: 'Door 1' }, scanned_at: '2026-12-28T10:00:00Z' }),
    ];

    expect(listReaders(scans)).toEqual([
      expect.objectContaining({ key: 'id:r-1', label: 'Front door', scanCount: 2 }),
    ]);
  });

  it('never gives a paired reader the name a token reader was given on this device', () => {
    const scans = [reader({ reader: 'door-1', paired: { id: 'door-1', name: '' } })];

    expect(listReaders(scans, { 'door-1': 'Door 1', 'id:door-1': 'Mine' })).toEqual([
      expect.objectContaining({ key: 'door-1', label: 'Door 1', managed: false, scanCount: 0 }),
      expect.objectContaining({ key: 'id:door-1', label: 'Unnamed reader', managed: true, scanCount: 1 }),
    ]);
  });

  it('keeps a reader seen in an earlier feed, under the name its scans gave it', () => {
    const id = managedReaderKey('r-9');
    const readers = listReaders([reader({ reader: 'door-1' })], {}, 'door-1', [], [
      { key: id, name: 'Lunch line' },
      { key: 'side-door', name: null },
      { key: 'door-1', name: null },
    ]);

    expect(readers.map(option => [option.key, option.label, option.scanCount])).toEqual([
      ['door-1', 'door-1', 1],
      [id, 'Lunch line', 0],
      ['side-door', 'side-door', 0],
    ]);
  });

  it('prefers the name Attend has now to the one a seen reader scanned under', () => {
    const readers = listReaders([], {}, null, [{ id: 'r-9', name: 'Front door' }], [
      { key: managedReaderKey('r-9'), name: 'Door 1' },
    ]);

    expect(readers.map(option => option.label)).toEqual(['Front door']);
  });

  it('keeps a paired reader being followed after it is unpaired', () => {
    expect(listReaders([], {}, 'id:gone')).toEqual([
      expect.objectContaining({ key: 'id:gone', label: 'Unnamed reader', managed: true }),
    ]);
  });

  it('keeps the reader being followed even when nothing else knows it', () => {
    expect(listReaders([], {}, 'door-9').map(option => option.key)).toEqual(['door-9']);
    expect(listReaders([], {}, null)).toEqual([]);
  });

  it('lists a reader once however it is known', () => {
    const scans = [reader({ reader: 'door-1' })];

    expect(listReaders(scans, { 'door-1': 'Door 1' }, 'door-1')).toHaveLength(1);
  });

  it('orders by what staff read, with Door 2 before Door 10', () => {
    const names = { 'door-10': 'Door 10', 'door-2': 'Door 2', 'annex': 'annex' };
    const scans = [reader({ reader: 'zebra' })];

    expect(listReaders(scans, names).map(option => option.label))
      .toEqual(['annex', 'Door 2', 'Door 10', 'zebra']);
  });
});

describe('scansForReader', () => {
  const scans = [reader({ id: 'a', reader: 'door-1' }), reader({ id: 'b', reader: 'door-2' })];

  it('keeps one reader', () => {
    expect(scansForReader(scans, 'door-2').map(scan => scan.id)).toEqual(['b']);
    expect(scansForReader(scans, 'door-3')).toEqual([]);
  });

  it('keeps every reader when none is chosen', () => {
    expect(scansForReader(scans, null)).toBe(scans);
    expect(scansForReader(scans)).toBe(scans);
  });
});

describe('scanStanding', () => {
  const scan = reader({ id: 'now', scanned_at: '2026-12-28T10:30:00Z', created_at: '2026-12-28T10:30:00Z' });

  it('is a first scan when the record puts the first scan at this one', () => {
    const fresh = record({ first_scanned_at: '2026-12-28T10:30:00Z', last_scanned_at: '2026-12-28T10:30:00Z' });

    expect(scanStanding(scan, fresh, [scan])).toEqual({ ordinal: 'first' });
  });

  it('compares times to the second, whatever offset Attend writes them in', () => {
    const fresh = record({ first_scanned_at: '2026-12-28T05:30:00-05:00' });

    expect(scanStanding(scan, fresh, [scan])).toEqual({ ordinal: 'first' });
  });

  it('is a repeat when the record has an earlier first scan, and says when', () => {
    const fresh = record({
      first_scanned_at: '2026-12-28T09:02:11Z',
      last_scanned_at: '2026-12-28T10:30:00Z',
      scan_count: 2,
    });

    expect(scanStanding(scan, fresh, [scan])).toEqual({
      ordinal: 'repeat',
      firstScannedAt: '2026-12-28T09:02:11Z',
    });
  });

  it('is a repeat on an older record too: an earlier scan stays earlier', () => {
    // Fetched before this scan, so it doesn't list it, but it does list one before.
    const stale = record({ first_scanned_at: '2026-12-28T09:02:11Z', last_scanned_at: '2026-12-28T09:02:11Z' });

    expect(scanStanding(scan, stale, [scan]).ordinal).toBe('repeat');
  });

  it('is not known when the record predates the scan and lists nothing at that scan point', () => {
    expect(scanStanding(scan, record(), [scan])).toEqual({ ordinal: null });
    expect(scanStanding(scan, { scans_by_context: [] }, [scan])).toEqual({ ordinal: null });
    expect(scanStanding(scan, {}, [scan])).toEqual({ ordinal: null });
  });

  it('is not known for someone the app has no record of', () => {
    expect(scanStanding(scan, undefined, [scan])).toEqual({ ordinal: null });
  });

  it('is not known when the record only lists a later first scan', () => {
    // The record doesn't cover this scan, so it can't call it the first.
    const other = record({ first_scanned_at: '2026-12-28T10:45:00Z' });

    expect(scanStanding(scan, other, [scan])).toEqual({ ordinal: null });
  });

  it('only reads the record at the scan point the scan was made at', () => {
    const lunchOnly = record({
      scan_context_id: LUNCH.id,
      scan_context_name: LUNCH.name,
      first_scanned_at: '2026-12-28T09:00:00Z',
    });

    expect(scanStanding(scan, lunchOnly, [scan])).toEqual({ ordinal: null });
  });

  it('is a repeat when the feed itself holds an earlier scan of the same person there', () => {
    const earlier = reader({ id: 'before', reader: 'door-2', scanned_at: '2026-12-28T10:10:00Z' });
    const earliest = reader({ id: 'first', scanned_at: '2026-12-28T10:05:00Z' });

    // Whatever order the list is in.
    for (const scans of [[scan, earlier, earliest], [earliest, scan, earlier]]) {
      expect(scanStanding(scan, undefined, scans)).toEqual({
        ordinal: 'repeat',
        firstScannedAt: '2026-12-28T10:05:00Z',
      });
    }
  });

  it('reports the earliest first scan the record and the feed know between them', () => {
    const inFeed = reader({ id: 'before', scanned_at: '2026-12-28T10:10:00Z' });
    const older = record({ first_scanned_at: '2026-12-28T08:00:00Z', scan_count: 3 });

    expect(scanStanding(scan, older, [scan, inFeed]).firstScannedAt).toBe('2026-12-28T08:00:00Z');
  });

  it('ignores scans of other people, at other scan points, and later ones', () => {
    const scans = [
      scan,
      reader({ id: 'someone-else', participant_event_id: 'reg-2', scanned_at: '2026-12-28T10:00:00Z' }),
      reader({ id: 'lunch', scan_context: LUNCH, scanned_at: '2026-12-28T10:00:00Z' }),
      reader({ id: 'later', scanned_at: '2026-12-28T10:40:00Z' }),
    ];

    expect(scanStanding(scan, undefined, scans)).toEqual({ ordinal: null });
  });

  it('calls exactly one of two scans in the same second the first', () => {
    const one = reader({ id: 'one', scanned_at: '2026-12-28T10:30:00Z', created_at: '2026-12-28T10:30:00Z' });
    const two = reader({ id: 'two', scanned_at: '2026-12-28T10:30:00Z', created_at: '2026-12-28T10:30:01Z' });
    const fresh = record({ first_scanned_at: '2026-12-28T10:30:00Z', scan_count: 2 });

    expect(scanStanding(one, fresh, [two, one]).ordinal).toBe('first');
    expect(scanStanding(two, fresh, [two, one]).ordinal).toBe('repeat');
  });

  it('is not known for a scan with no scan point or no registration', () => {
    const fresh = record({ first_scanned_at: '2026-12-28T10:30:00Z' });

    expect(scanStanding(reader({ scan_context: null }), fresh, [])).toEqual({ ordinal: null });
    expect(scanStanding(reader({ participant_event_id: undefined }), fresh, [])).toEqual({ ordinal: null });
  });
});

describe('scanStanding, told by Attend', () => {
  const at = '2026-12-28T10:30:00Z';
  const first = reader({ id: 'now', scanned_at: at, created_at: at, first_scan_in_context: true, first_scanned_at: at });
  const repeat = reader({
    id: 'now',
    scanned_at: at,
    created_at: at,
    first_scan_in_context: false,
    first_scanned_at: '2026-12-28T09:00:00Z',
  });

  it('is what Attend said, with no record of the person at all', () => {
    expect(scanStanding(first, undefined, [first])).toEqual({ ordinal: 'first' });
    expect(scanStanding(repeat, undefined, [repeat])).toEqual({
      ordinal: 'repeat',
      firstScannedAt: '2026-12-28T09:00:00Z',
    });
  });

  it('takes Attend’s word over a record fetched before the scan', () => {
    // The record lists nothing at this scan point: it predates the scan.
    expect(scanStanding(first, record(), [first])).toEqual({ ordinal: 'first' });
    // An older record still names a first scan that has since been undone.
    const stale = record({ first_scanned_at: '2026-12-28T08:00:00Z' });
    expect(scanStanding(first, stale, [first])).toEqual({ ordinal: 'first' });
  });

  it('is a repeat all the same once the feed holds an earlier scan of the person there', () => {
    // A reader that was offline sent this one late, after `first` was fetched.
    const late = reader({ id: 'late', scanned_at: '2026-12-28T10:10:00Z', created_at: '2026-12-28T10:45:00Z' });

    expect(scanStanding(first, undefined, [first, late])).toEqual({
      ordinal: 'repeat',
      firstScannedAt: '2026-12-28T10:10:00Z',
    });
  });

  it('reports the earliest first scan Attend and the feed know between them', () => {
    const earlier = reader({ id: 'earlier', scanned_at: '2026-12-28T08:30:00Z' });
    const later = reader({ id: 'later', scanned_at: '2026-12-28T09:30:00Z' });

    expect(scanStanding(repeat, undefined, [repeat, earlier]).firstScannedAt).toBe('2026-12-28T08:30:00Z');
    expect(scanStanding(repeat, undefined, [repeat, later]).firstScannedAt).toBe('2026-12-28T09:00:00Z');
  });

  it('is a repeat without a time when Attend gives none', () => {
    const bare = reader({ scanned_at: at, first_scan_in_context: false });

    expect(scanStanding(bare, undefined, [bare])).toEqual({ ordinal: 'repeat', firstScannedAt: undefined });
  });

  it('stands for a scan with no scan point or registration to compare', () => {
    const nowhere = reader({ scan_context: null, first_scan_in_context: true });
    const anonymous = reader({ participant_event_id: undefined, first_scan_in_context: false });

    expect(scanStanding(nowhere, undefined, [nowhere])).toEqual({ ordinal: 'first' });
    expect(scanStanding(anonymous, undefined, [anonymous]).ordinal).toBe('repeat');
  });
});

describe('feedFilter', () => {
  const id = '11111111-2222-4333-8444-555555555555';

  it('asks an Attend that can’t narrow the list for nothing', () => {
    expect(feedFilter(null, false)).toEqual({});
    expect(feedFilter('door-1', false)).toEqual({});
    expect(feedFilter(managedReaderKey(id), false)).toEqual({});
  });

  it('asks for reader scans only when no reader is followed', () => {
    expect(feedFilter(null, true)).toEqual({ readersOnly: true });
    expect(feedFilter(undefined, true)).toEqual({ readersOnly: true });
    expect(feedFilter('', true)).toEqual({ readersOnly: true });
  });

  it('asks for a paired reader by Attend’s id and a token reader by its slug', () => {
    expect(feedFilter(managedReaderKey(id), true)).toEqual({ readerId: id });
    expect(feedFilter('side-door', true)).toEqual({ readerSlug: 'side-door' });
  });

  it('never sends Attend an id or a slug it would refuse', () => {
    for (const reader of ['id:not-an-id', 'id:', 'Side Door', 'door_1', '-door', 'a'.repeat(33), 'door 1']) {
      expect(feedFilter(reader, true)).toEqual({ readersOnly: true });
    }
  });

  it('gives each distinct filter its own key', () => {
    const keys = [
      feedFilterKey(feedFilter(null, false)),
      feedFilterKey(feedFilter(null, true)),
      feedFilterKey(feedFilter(managedReaderKey(id), true)),
      feedFilterKey(feedFilter('side-door', true)),
      // A token reader whose slug happens to be Attend's id for another.
      feedFilterKey({ readerSlug: id }),
    ];

    expect(new Set(keys).size).toBe(keys.length);
    expect(feedFilterKey(feedFilter('Side Door', true))).toBe(feedFilterKey(feedFilter(null, true)));
  });
});

describe('latestReaderScans', () => {
  it('is the reader scans in the list, newest first, and nothing held before', () => {
    const older = remote({ scanned_at: '2026-12-28T09:00:00Z' });
    const newer = remote({ scanned_at: '2026-12-28T10:00:00Z' });

    expect(latestReaderScans([older, remote({ reader: null }), newer]).map(scan => scan.id))
      .toEqual([newer.id, older.id]);
    expect(latestReaderScans([])).toEqual([]);
  });
});

describe('dropRemovedScans', () => {
  it('takes out the scans Attend says were deleted', () => {
    const [a, b, c] = [reader(), reader(), reader()];

    expect(dropRemovedScans([a, b, c], [b.id])).toEqual([a, c]);
    expect(dropRemovedScans([a, b, c], [a.id, c.id, 'never-held'])).toEqual([b]);
  });

  it('hands back the same list when none of the deleted scans were held', () => {
    const scans = [reader(), reader()];

    expect(dropRemovedScans(scans, [])).toBe(scans);
    expect(dropRemovedScans(scans, ['someone-elses', 'another'])).toBe(scans);
  });

  it('does not change the list it was given', () => {
    const [a, b] = [reader(), reader()];
    const scans = [a, b];

    dropRemovedScans(scans, [a.id]);

    expect(scans).toEqual([a, b]);
  });
});

describe('scanReader', () => {
  it('reads the reader off the scan id a reader sends', () => {
    expect(scanReader({ client_scan_id: 'pm3:door-1:5f0c' })).toEqual({ key: 'door-1', name: null });
  });

  it('answers null for a scan a phone or the web made', () => {
    expect(scanReader({ client_scan_id: 'a3b1-phone' })).toBeNull();
    expect(scanReader({ client_scan_id: null })).toBeNull();
    expect(scanReader({})).toBeNull();
    expect(scanReader({ client_scan_id: 'a3b1-phone', reader: null })).toBeNull();
  });

  it('prefers the reader Attend names to the one in the scan id', () => {
    expect(
      scanReader({ client_scan_id: 'pm3:door-1:5f0c', reader: { id: 'r-1', name: 'Front door' } })
    ).toEqual({ key: 'id:r-1', name: 'Front door' });
  });

  it('knows a paired reader whose scan id says nothing', () => {
    expect(scanReader({ client_scan_id: null, reader: { id: 'r-1', name: ' Front door ' } })).toEqual({
      key: 'id:r-1',
      name: 'Front door',
    });
  });

  it('falls back to the scan id when Attend names no reader', () => {
    expect(scanReader({ client_scan_id: 'pm3:door-1:5f0c', reader: null })).toEqual({
      key: 'door-1',
      name: null,
    });
  });
});

describe('managedReaderKey', () => {
  it('can never be a slug, and a slug can never be one', () => {
    expect(managedReaderKey('8d3c1f52')).toBe('id:8d3c1f52');
    expect(managedReaderId('id:8d3c1f52')).toBe('8d3c1f52');
    expect(managedReaderId('door-1')).toBeNull();
    expect(managedReaderId('id')).toBeNull();
    expect(managedReaderId('id:')).toBeNull();
    expect(managedReaderId(null)).toBeNull();
  });
});

describe('a paired reader in the feed', () => {
  it('keeps its scans together and apart from a token reader with the same slug', () => {
    const paired = { id: 'r-1', name: 'Door 1' };
    const { scans } = mergeReaderScans([], [
      remote({ id: 'a', reader: 'door-1', paired }),
      remote({ id: 'b', reader: 'door-1' }),
      remote({ id: 'c', reader: null, paired }),
    ]);

    expect(scansForReader(scans, 'id:r-1').map(scan => scan.id).sort()).toEqual(['a', 'c']);
    expect(scansForReader(scans, 'door-1').map(scan => scan.id)).toEqual(['b']);
    expect(scans.find(scan => scan.id === 'a')).toMatchObject({ reader: 'id:r-1', readerName: 'Door 1' });
  });
});

describe('scanIsSettled', () => {
  it('is not settled while the person is unknown', () => {
    const scan = reader();
    expect(scanIsSettled(scan, undefined, [scan])).toBe(false);
  });

  it('is not settled while the record predates the scan', () => {
    const scan = reader({ scanned_at: '2026-12-28T10:00:00Z' });
    expect(scanIsSettled(scan, record(), [scan])).toBe(false);
    expect(scanIsSettled(scan, {}, [scan])).toBe(false);
  });

  it('is settled once the record says whether it was the first scan', () => {
    const scan = reader({ scanned_at: '2026-12-28T10:00:00Z' });
    expect(scanIsSettled(scan, record({ first_scanned_at: '2026-12-28T10:00:00Z' }), [scan])).toBe(true);
    expect(scanIsSettled(scan, record({ first_scanned_at: '2026-12-28T09:00:00Z' }), [scan])).toBe(true);
  });

  it('is settled by an earlier scan in the feed, whatever the record says', () => {
    const earlier = reader({ scanned_at: '2026-12-28T09:00:00Z' });
    const scan = reader({ scanned_at: '2026-12-28T10:00:00Z' });
    expect(scanIsSettled(scan, record(), [scan, earlier])).toBe(true);
  });

  it('waits for the record to catch up with a scan Attend calls the first', () => {
    const at = '2026-12-28T10:00:00Z';
    const scan = reader({ scanned_at: at, first_scan_in_context: true, first_scanned_at: at });

    // Fetched before the scan: what it says about the person may be old too.
    expect(scanIsSettled(scan, record(), [scan])).toBe(false);
    expect(scanIsSettled(scan, {}, [scan])).toBe(false);
    expect(scanIsSettled(scan, record({ first_scanned_at: at }), [scan])).toBe(true);
  });

  it('is settled at once for a scan Attend calls a repeat', () => {
    const scan = reader({
      scanned_at: '2026-12-28T10:00:00Z',
      first_scan_in_context: false,
      first_scanned_at: '2026-12-28T09:00:00Z',
    });

    expect(scanIsSettled(scan, record(), [scan])).toBe(true);
    expect(scanIsSettled(scan, {}, [scan])).toBe(true);
    expect(scanIsSettled(scan, undefined, [scan])).toBe(false);
  });

  it('has nothing to wait for when the scan names no registration or scan point', () => {
    const anonymous = reader({ participant_event_id: undefined });
    expect(scanIsSettled(anonymous, undefined, [anonymous])).toBe(true);
    const nowhere = reader({ scan_context: null });
    expect(scanIsSettled(nowhere, {}, [nowhere])).toBe(true);
    expect(scanIsSettled(nowhere, undefined, [nowhere])).toBe(false);
  });
});

describe('lateBySeconds', () => {
  it('is null for a scan that reached Attend straight away', () => {
    expect(lateBySeconds(reader())).toBeNull();
    expect(
      lateBySeconds(reader({ scanned_at: '2026-12-28T10:00:00Z', created_at: '2026-12-28T10:01:00Z' }))
    ).toBeNull();
  });

  it('says how long a reader held a scan while it was offline', () => {
    expect(
      lateBySeconds(reader({ scanned_at: '2026-12-28T10:00:00Z', created_at: '2026-12-28T10:09:30Z' }))
    ).toBe(570);
  });

  it('is null when a reader clock runs ahead of Attend', () => {
    expect(
      lateBySeconds(reader({ scanned_at: '2026-12-28T10:05:00Z', created_at: '2026-12-28T10:00:00Z' }))
    ).toBeNull();
  });
});

describe('scanMethodLabel', () => {
  it('names how the reader read the person', () => {
    expect(scanMethodLabel('nfc')).toBe('Badge');
    expect(scanMethodLabel('qr')).toBe('Ticket');
    expect(scanMethodLabel('manual')).toBe('Manual');
  });

  it('says nothing when Attend does not', () => {
    expect(scanMethodLabel(undefined)).toBeNull();
    expect(scanMethodLabel(null)).toBeNull();
  });
});

describe('nextPollDelay', () => {
  it('asks every two seconds while requests succeed', () => {
    expect(nextPollDelay(0)).toBe(POLL_INTERVAL_MS);
    expect(POLL_INTERVAL_MS).toBe(2_000);
  });

  it('backs off as requests keep failing, up to a ceiling', () => {
    expect([1, 2, 3, 4, 5, 50].map(nextPollDelay)).toEqual([
      4_000,
      8_000,
      16_000,
      MAX_POLL_DELAY_MS,
      MAX_POLL_DELAY_MS,
      MAX_POLL_DELAY_MS,
    ]);
  });
});

describe('feedHealth', () => {
  const NOW = 1_800_000_000_000;
  const status = (overrides: Partial<FeedStatus> = {}): FeedStatus => ({
    lastSuccessAt: NOW - 1_000,
    consecutiveFailures: 0,
    forbidden: false,
    isConnected: true,
    ...overrides,
  });

  it('is live while Attend answered a moment ago', () => {
    expect(feedHealth(status(), NOW)).toBe('live');
    expect(feedHealth(status({ lastSuccessAt: NOW - FEED_STALE_AFTER_MS }), NOW)).toBe('live');
  });

  it('stays live through one failed request', () => {
    expect(feedHealth(status({ consecutiveFailures: 1, lastSuccessAt: NOW - 4_000 }), NOW)).toBe('live');
  });

  it('is connecting before the first answer', () => {
    expect(feedHealth(status({ lastSuccessAt: null }), NOW)).toBe('connecting');
    expect(feedHealth(status({ lastSuccessAt: null, isConnected: null }), NOW)).toBe('connecting');
  });

  it('is stale once Attend has been silent too long, even with nothing failing yet', () => {
    expect(feedHealth(status({ lastSuccessAt: NOW - FEED_STALE_AFTER_MS - 1 }), NOW)).toBe('stale');
    expect(
      feedHealth(status({ lastSuccessAt: NOW - 60_000, consecutiveFailures: 5 }), NOW)
    ).toBe('stale');
  });

  it('is stale when the first requests fail on a device that is connected', () => {
    expect(feedHealth(status({ lastSuccessAt: null, consecutiveFailures: 1 }), NOW)).toBe('stale');
  });

  it('is offline the moment the device loses its connection', () => {
    expect(feedHealth(status({ isConnected: false }), NOW)).toBe('offline');
    expect(feedHealth(status({ isConnected: false, lastSuccessAt: null }), NOW)).toBe('offline');
  });

  it('does not call an unknown connection offline', () => {
    expect(feedHealth(status({ isConnected: null }), NOW)).toBe('live');
  });

  it('says so when the role may not list scans, whatever else is true', () => {
    expect(feedHealth(status({ forbidden: true }), NOW)).toBe('forbidden');
    expect(feedHealth(status({ forbidden: true, isConnected: false }), NOW)).toBe('forbidden');
  });
});

describe('formatAge', () => {
  const NOW = Date.parse('2026-12-28T12:00:00Z');
  const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

  it.each([
    [0, 'just now'],
    [4, 'just now'],
    [5, '5 s ago'],
    [59, '59 s ago'],
    [60, '1 min ago'],
    [119, '1 min ago'],
    [3_599, '59 min ago'],
    [3_600, '1 h ago'],
    [86_399, '23 h ago'],
  ])('%i seconds ago reads %p', (seconds, text) => {
    expect(formatAge(ago(seconds), NOW)).toBe(text);
  });

  it('gives the day once it is more than a day old', () => {
    expect(formatAge(ago(3 * 86_400), NOW)).toMatch(/25/);
  });

  it('calls a scan from a clock running ahead "just now"', () => {
    expect(formatAge(ago(-30), NOW)).toBe('just now');
  });

  it('is empty for a time it cannot read', () => {
    expect(formatAge('not a time', NOW)).toBe('');
  });
});
