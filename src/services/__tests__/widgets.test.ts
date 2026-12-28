import {
  buildCheckInContent,
  buildTicketItems,
  dateCounts,
  formatTicketDate,
  INITIAL_ROSTER_TRACKER,
  parseWidgetPayload,
  publishTicketsToWidgets,
  trackRoster,
  WIDGET_COPY,
  WIDGET_SETTLE_MS,
  WIDGET_WRITE_INTERVAL_MS,
  WidgetSync,
  widgetSync,
  type DatedCounts,
  type WidgetBridge,
  type WidgetPayload,
} from '../widgets';
import { computeEventStats } from '../eventStats';
import {
  clearWidgetData,
  getWidgetData,
  setWidgetData,
} from '../../../modules/attend-widgets/src';
import type { Event, Participant, Ticket } from '../../types';

jest.mock('../../../modules/attend-widgets/src', () => ({
  setWidgetData: jest.fn().mockResolvedValue(true),
  getWidgetData: jest.fn().mockResolvedValue(null),
  clearWidgetData: jest.fn().mockResolvedValue(true),
}));

function participant(id: string, overrides: Partial<Participant> = {}): Participant {
  return {
    participant_event_id: id,
    first_name: `First-${id}`,
    last_name: `Last-${id}`,
    status: 'complete',
    checked_in_at: null,
    scans_by_context: [],
    ...overrides,
  } as Participant;
}

function ticket(overrides: Partial<Ticket> = {}, event: Partial<Event> = {}): Ticket {
  return {
    id: 'pe_private_1',
    participant_id: 'participant_private_1',
    status: 'complete',
    display_status: 'Complete',
    confirmed: true,
    checked_in: false,
    attendee_name: 'Private Attendee',
    qr_payload: 'attend://checkin/participant_private_1',
    short_code: 'SHORT1',
    apple_wallet_url: 'https://example.test/wallet/private',
    onboarding_url: 'https://example.test/onboarding/private',
    event: {
      id: 'event_private_1',
      name: 'Assemble',
      slug: 'assemble',
      starts_at: '2027-03-14T17:00:00Z',
      ends_at: '2027-03-15T17:00:00Z',
      timezone: 'America/Los_Angeles',
      location_city: 'San Francisco',
      location_address: '1 Private Street',
      location_country: 'US',
      ...event,
    },
    ...overrides,
  } as Ticket;
}

const NOW = Date.parse('2027-01-10T12:00:00Z');

describe('buildCheckInContent', () => {
  const event = { name: 'Assemble' };

  it('counts the roster the same way the event screen does', () => {
    const participants = [
      participant('a', { checked_in_at: '2027-03-14T09:00:00Z' }),
      participant('b'),
      participant('c', { status: 'withdrawn', checked_in_at: '2027-03-14T09:01:00Z' }),
      participant('d', { status: 'rejected' }),
      participant('e', { status: 'Withdrawn' }),
      participant('f', { status: 'invited', checked_in_at: '2027-03-14T09:02:00Z' }),
    ];

    const content = buildCheckInContent({
      isStaff: true,
      event,
      participants,
      canViewRoster: true,
    });

    // Withdrawn and rejected registrations are left out of both numbers.
    expect(content).toEqual({ eventName: 'Assemble', checkedIn: 2, total: 3 });
    const stats = computeEventStats(participants, []);
    expect(content.checkedIn).toBe(stats.checkedIn);
    expect(content.total).toBe(stats.total);
  });

  it('carries nothing about any one participant', () => {
    const content = buildCheckInContent({
      isStaff: true,
      event,
      participants: [participant('a'), participant('b')],
      canViewRoster: true,
    });

    expect(Object.keys(content).sort()).toEqual(['checkedIn', 'eventName', 'total']);
    expect(JSON.stringify(content)).not.toMatch(/First-|Last-/);
  });

  it('says check-in is for staff when the person is not staff', () => {
    expect(
      buildCheckInContent({
        isStaff: false,
        event,
        participants: [participant('a')],
        canViewRoster: true,
      })
    ).toEqual({ message: WIDGET_COPY.notStaff });
  });

  it('asks for an event when none is selected', () => {
    expect(
      buildCheckInContent({ isStaff: true, event: null, participants: [], canViewRoster: true })
    ).toEqual({ message: 'Open Attend to pick an event' });
    expect(
      buildCheckInContent({
        isStaff: true,
        event: { name: '   ' },
        participants: [],
        canViewRoster: true,
      })
    ).toEqual({ message: 'Open Attend to pick an event' });
  });

  it('shows no counts when the role does not include the roster', () => {
    expect(
      buildCheckInContent({
        isStaff: true,
        event,
        participants: [participant('a', { checked_in_at: '2027-03-14T09:00:00Z' })],
        canViewRoster: false,
      })
    ).toEqual({ eventName: 'Assemble', message: WIDGET_COPY.noRosterAccess });
  });

  it('shows no counts for a roster with nobody attending', () => {
    expect(
      buildCheckInContent({
        isStaff: true,
        event,
        participants: [participant('a', { status: 'withdrawn' })],
        canViewRoster: true,
      })
    ).toEqual({ eventName: 'Assemble', message: WIDGET_COPY.emptyRoster });
  });

  it('survives a missing roster and trims a long event name', () => {
    expect(
      buildCheckInContent({
        isStaff: true,
        event,
        participants: undefined as unknown as Participant[],
        canViewRoster: true,
      })
    ).toEqual({ eventName: 'Assemble', message: WIDGET_COPY.emptyRoster });

    const long = buildCheckInContent({
      isStaff: true,
      event: { name: `  ${'x'.repeat(200)}  ` },
      participants: [participant('a')],
      canViewRoster: true,
    });
    expect(long.eventName).toHaveLength(80);
    expect(long.eventName?.endsWith('…')).toBe(true);
  });
});

describe('trackRoster', () => {
  it('does not trust the roster until the selected event has its own', () => {
    const first: Participant[] = [];
    const second: Participant[] = [];
    const third: Participant[] = [];

    // Nothing selected yet.
    let step = trackRoster(INITIAL_ROSTER_TRACKER, null, first);
    expect(step.ready).toBe(false);

    // The event arrives first, still paired with the roster from before.
    step = trackRoster(step.tracker, 'event-1', first);
    expect(step.ready).toBe(false);

    // Then its own roster.
    step = trackRoster(step.tracker, 'event-1', second);
    expect(step.ready).toBe(true);

    // A scan replaces the roster again: still this event's.
    step = trackRoster(step.tracker, 'event-1', third);
    expect(step.ready).toBe(true);

    // Switching event: the roster on screen belongs to the previous one.
    step = trackRoster(step.tracker, 'event-2', third);
    expect(step.ready).toBe(false);
    step = trackRoster(step.tracker, 'event-2', third);
    expect(step.ready).toBe(false);

    const fourth: Participant[] = [];
    step = trackRoster(step.tracker, 'event-2', fourth);
    expect(step.ready).toBe(true);

    // No event: never ready.
    step = trackRoster(step.tracker, null, fourth);
    expect(step.ready).toBe(false);
  });

  it('waits out the emptied roster that comes with a change of event', () => {
    let step = trackRoster(INITIAL_ROSTER_TRACKER, 'event-a', []);
    step = trackRoster(step.tracker, 'event-a', [participant('a')]);
    expect(step.ready).toBe(true);

    // The app empties the roster in the same update that changes the event.
    // That is not event B having nobody.
    const emptied: Participant[] = [];
    step = trackRoster(step.tracker, 'event-b', emptied);
    expect(step.ready).toBe(false);
    // Rendering again for some other reason changes nothing.
    step = trackRoster(step.tracker, 'event-b', emptied);
    expect(step.ready).toBe(false);

    step = trackRoster(step.tracker, 'event-b', [participant('b')]);
    expect(step.ready).toBe(true);
  });

  it('accepts an event whose own roster is empty once it arrives', () => {
    let step = trackRoster(INITIAL_ROSTER_TRACKER, 'event-a', []);
    expect(step.ready).toBe(false);

    // Event A's own list, with nobody on it.
    const nobody: Participant[] = [];
    step = trackRoster(step.tracker, 'event-a', nobody);
    expect(step.ready).toBe(true);

    // A roster that was already empty is kept as it is when the event
    // changes: still not event B's.
    step = trackRoster(step.tracker, 'event-b', nobody);
    expect(step.ready).toBe(false);

    // Event B's own list, also empty.
    step = trackRoster(step.tracker, 'event-b', []);
    expect(step.ready).toBe(true);
  });
});

describe('dateCounts', () => {
  const counts = { checkedIn: 42, total: 150 };
  const synced = NOW - 3_600_000;
  const dated = (overrides: Partial<DatedCounts> = {}): DatedCounts => ({
    eventId: 'event-1',
    ...counts,
    asOf: synced,
    syncedAt: synced,
    ...overrides,
  });

  it('gives the first counts of an event the time of its last roster sync', () => {
    expect(dateCounts(null, 'event-1', counts, synced, NOW)).toBe(synced);
    // Another event's counts say nothing about this one's.
    expect(dateCounts(dated({ eventId: 'event-0', asOf: NOW }), 'event-1', counts, synced, NOW))
      .toBe(synced);
  });

  it('gives no time at all without a sync time', () => {
    expect(dateCounts(null, 'event-1', counts, undefined, NOW)).toBeUndefined();
    expect(dateCounts(dated({ eventId: 'event-0' }), 'event-1', counts, undefined, NOW))
      .toBeUndefined();
    // Not even from a snapshot the widgets already hold.
    const held = { eventId: 'event-1', eventName: 'Assemble', ...counts, asOf: NOW - 1000 };
    expect(dateCounts(null, 'event-1', counts, undefined, NOW, held)).toBeUndefined();
  });

  it('keeps a later time the widgets already hold for the very same counts', () => {
    const held = { eventId: 'event-1', eventName: 'Assemble', ...counts, asOf: NOW - 1000 };
    expect(dateCounts(null, 'event-1', counts, synced, NOW, held)).toBe(NOW - 1000);

    // Not for another event, other counts, or a time that has not happened.
    expect(dateCounts(null, 'event-2', counts, synced, NOW, held)).toBe(synced);
    expect(dateCounts(null, 'event-1', { checkedIn: 43, total: 150 }, synced, NOW, held))
      .toBe(synced);
    expect(dateCounts(null, 'event-1', counts, synced, NOW, { ...held, asOf: NOW + 1000 }))
      .toBe(synced);
    // And never an earlier one than the sync itself.
    expect(dateCounts(null, 'event-1', counts, synced, NOW, { ...held, asOf: synced - 1000 }))
      .toBe(synced);
  });

  it('moves with the server while the event stays selected', () => {
    // Nothing changed: the time stays where it was.
    expect(dateCounts(dated(), 'event-1', counts, synced, NOW)).toBe(synced);
    // A confirmed scan: now.
    expect(dateCounts(dated(), 'event-1', { checkedIn: 43, total: 150 }, synced, NOW)).toBe(NOW);
    // The roster was fetched again: the time of that fetch, changed or not.
    expect(dateCounts(dated(), 'event-1', counts, NOW - 5000, NOW)).toBe(NOW - 5000);
    expect(dateCounts(dated(), 'event-1', { checkedIn: 43, total: 150 }, NOW - 5000, NOW))
      .toBe(NOW - 5000);
  });

  it('never moves backwards', () => {
    const later = dated({ asOf: NOW - 1000 });
    // An older sync time, or none that can be read, leaves it alone.
    expect(dateCounts(later, 'event-1', counts, synced - 5000, NOW)).toBe(NOW - 1000);
    expect(dateCounts(later, 'event-1', counts, undefined, NOW)).toBe(NOW - 1000);
    // A fetch that finished before the last confirmed scan does not undo it.
    expect(dateCounts(later, 'event-1', counts, NOW - 2000, NOW)).toBe(NOW - 1000);
  });
});

describe('formatTicketDate', () => {
  it('is empty without a usable date', () => {
    expect(formatTicketDate(undefined, 'UTC')).toBe('');
    expect(formatTicketDate('', 'UTC')).toBe('');
    expect(formatTicketDate('not a date', 'UTC')).toBe('');
  });

  it('uses the event timezone and falls back when it is unknown', () => {
    const inTokyo = formatTicketDate('2027-03-14T20:00:00Z', 'Asia/Tokyo');
    const inLosAngeles = formatTicketDate('2027-03-14T20:00:00Z', 'America/Los_Angeles');
    expect(inTokyo).toMatch(/15/);
    expect(inLosAngeles).toMatch(/14/);
    expect(formatTicketDate('2027-03-14T20:00:00Z', 'Not/AZone')).not.toBe('');
  });
});

describe('buildTicketItems', () => {
  it('copies only the event name, date, venue and check-in state', () => {
    const items = buildTicketItems([ticket()], NOW);

    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]).sort()).toEqual([
      'checkedIn',
      'dateLabel',
      'eventName',
      'expiresAt',
      'status',
      'venue',
    ]);
    expect(items[0]).toMatchObject({
      eventName: 'Assemble',
      venue: 'San Francisco',
      status: 'Not checked in yet',
      checkedIn: false,
      expiresAt: Date.parse('2027-03-15T17:00:00Z'),
    });

    // No QR payload, ticket code, name, link or id of any kind.
    const json = JSON.stringify(items);
    for (const secret of [
      'attend://checkin',
      'SHORT1',
      'Private Attendee',
      'private',
      'pe_private_1',
      'participant_private_1',
      'event_private_1',
      '1 Private Street',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it('describes the check-in state in words', () => {
    expect(buildTicketItems([ticket({ checked_in: true })], NOW)[0]).toMatchObject({
      status: 'Checked in',
      checkedIn: true,
    });
    expect(buildTicketItems([ticket({ confirmed: false })], NOW)[0]).toMatchObject({
      status: 'Finish registration in Attend',
      checkedIn: false,
    });
  });

  it('leaves out withdrawn and rejected registrations and events that are over', () => {
    const items = buildTicketItems(
      [
        ticket({ status: 'withdrawn' }, { name: 'Withdrawn' }),
        ticket({ status: 'rejected' }, { name: 'Rejected' }),
        ticket({}, { name: 'Over', starts_at: '2026-12-01T10:00:00Z', ends_at: '2026-12-02T10:00:00Z' }),
        ticket({}, { name: 'Started yesterday', starts_at: '2027-01-09T11:00:00Z', ends_at: undefined }),
        ticket({}, { name: 'Under way', starts_at: '2027-01-10T11:00:00Z', ends_at: undefined }),
      ],
      NOW
    );

    expect(items.map(item => item.eventName)).toEqual(['Under way']);
    // Without an end time the event counts as over a day after it starts.
    expect(items[0].expiresAt).toBe(Date.parse('2027-01-11T11:00:00Z'));
  });

  it('sorts soonest first, keeps undated events last and stops at three', () => {
    const items = buildTicketItems(
      [
        ticket({}, { name: 'Undated', starts_at: undefined, ends_at: undefined }),
        ticket({}, { name: 'Fourth', starts_at: '2027-06-01T10:00:00Z', ends_at: '2027-06-02T10:00:00Z' }),
        ticket({}, { name: 'Second', starts_at: '2027-03-01T10:00:00Z', ends_at: '2027-03-02T10:00:00Z' }),
        ticket({}, { name: 'Third', starts_at: '2027-04-01T10:00:00Z', ends_at: '2027-04-02T10:00:00Z' }),
        ticket({}, { name: 'First', starts_at: '2027-02-01T10:00:00Z', ends_at: '2027-02-02T10:00:00Z' }),
      ],
      NOW
    );

    expect(items.map(item => item.eventName)).toEqual(['First', 'Second', 'Third']);
  });

  it('tolerates tickets with missing pieces', () => {
    const bare = buildTicketItems(
      [
        ticket({}, {
          name: 'Bare',
          starts_at: undefined,
          ends_at: undefined,
          timezone: undefined,
          location_city: undefined,
          location_address: undefined,
          location_country: undefined,
        }),
      ],
      NOW
    );
    expect(bare).toEqual([{ eventName: 'Bare', status: 'Not checked in yet', checkedIn: false }]);

    const broken = [
      null,
      undefined,
      {},
      { event: null },
      { event: { name: '' }, status: 'complete' },
    ] as unknown as Ticket[];
    expect(buildTicketItems(broken, NOW)).toEqual([]);
    expect(buildTicketItems(undefined as unknown as Ticket[], NOW)).toEqual([]);
  });

  it('falls back from the city to the address, then the country', () => {
    expect(
      buildTicketItems([ticket({}, { location_city: ' ' })], NOW)[0].venue
    ).toBe('1 Private Street');
    expect(
      buildTicketItems([ticket({}, { location_city: undefined, location_address: undefined })], NOW)[0]
        .venue
    ).toBe('US');
  });
});

describe('parseWidgetPayload', () => {
  it('reads back a document it wrote', () => {
    const payload: WidgetPayload = {
      v: 1,
      owner: 'user-1',
      checkIn: { eventId: 'event-1', eventName: 'Assemble', checkedIn: 1, total: 2, asOf: 5 },
      tickets: {
        asOf: 6,
        items: [
          {
            eventName: 'Assemble',
            dateLabel: 'Sun, Mar 14',
            venue: 'San Francisco',
            status: 'Checked in',
            checkedIn: true,
            expiresAt: 7,
          },
        ],
        message: 'No upcoming tickets',
      },
    };
    const json = JSON.stringify(payload);
    expect(parseWidgetPayload(json)).toEqual(payload);
    // Field for field, in the same order: an unchanged document is told
    // apart from a changed one by its text.
    expect(JSON.stringify(parseWidgetPayload(json))).toBe(json);
  });

  it('treats anything else as no document', () => {
    expect(parseWidgetPayload(null)).toBeNull();
    expect(parseWidgetPayload('')).toBeNull();
    expect(parseWidgetPayload('{not json')).toBeNull();
    expect(parseWidgetPayload('[]')).toBeNull();
    expect(parseWidgetPayload('"text"')).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ v: 2, owner: 'user-1', checkIn: {} }))).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ v: '1', owner: 'user-1', checkIn: {} }))).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ owner: 'user-1', checkIn: {} }))).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ v: 1, checkIn: {} }))).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ v: 1, owner: '', checkIn: {} }))).toBeNull();
    expect(parseWidgetPayload(JSON.stringify({ v: 1, owner: 7, checkIn: {} }))).toBeNull();
  });

  it('fills in what is missing and drops a ticket list it cannot use', () => {
    expect(parseWidgetPayload(JSON.stringify({ v: 1, owner: 'user-1' }))).toEqual({
      v: 1,
      owner: 'user-1',
      checkIn: {},
    });
    expect(
      parseWidgetPayload(
        JSON.stringify({ v: 1, owner: 'user-1', checkIn: [], tickets: { items: 'nope' }, extra: true })
      )
    ).toEqual({ v: 1, owner: 'user-1', checkIn: {} });
    // A list with no time it was loaded cannot be dated, so it is not kept.
    expect(
      parseWidgetPayload(JSON.stringify({ v: 1, owner: 'user-1', tickets: { items: [] } }))
    ).toEqual({ v: 1, owner: 'user-1', checkIn: {} });
  });

  it('keeps only the fields this version writes', () => {
    const parsed = parseWidgetPayload(
      JSON.stringify({
        v: 1,
        owner: 'user-1',
        extra: { name: 'Private Person' },
        checkIn: {
          eventName: 'Assemble',
          message: 'No participants yet',
          participants: [{ name: 'Private Person' }],
          note: 'Private note',
        },
        tickets: {
          asOf: 6,
          items: [
            {
              eventName: 'Assemble',
              status: 'Checked in',
              checkedIn: true,
              qr_payload: 'attend://checkin/private',
              attendee_name: 'Private Person',
            },
            'not a ticket',
            { status: 'No event name' },
          ],
          message: 'No upcoming tickets',
          holder: 'Private Person',
        },
      })
    );

    expect(parsed).toEqual({
      v: 1,
      owner: 'user-1',
      checkIn: { eventName: 'Assemble', message: 'No participants yet' },
      tickets: {
        asOf: 6,
        items: [{ eventName: 'Assemble', status: 'Checked in', checkedIn: true }],
        message: 'No upcoming tickets',
      },
    });
    expect(JSON.stringify(parsed)).not.toMatch(/Private|private|attend:\/\//);
  });

  it('keeps counts only when they are whole, dated and tied to an event', () => {
    const read = (checkIn: unknown) =>
      parseWidgetPayload(JSON.stringify({ v: 1, owner: 'user-1', checkIn }))?.checkIn;
    const good = { eventId: 'event-1', eventName: 'Assemble', checkedIn: 1, total: 2, asOf: 5 };

    expect(read(good)).toEqual(good);
    for (const bad of [
      { ...good, eventId: undefined },
      { ...good, eventId: 7 },
      { ...good, checkedIn: '1' },
      { ...good, checkedIn: 1.5 },
      { ...good, total: -2 },
      { ...good, asOf: 0 },
      { ...good, asOf: '5' },
      { ...good, asOf: undefined },
    ]) {
      // The name may stay; the numbers do not.
      expect(read(bad)).toEqual({ eventName: 'Assemble' });
    }
  });

  it('reads tickets strictly and never more than three', () => {
    const item = { eventName: 'Assemble', status: 'Checked in', checkedIn: true };
    const parsed = parseWidgetPayload(
      JSON.stringify({
        v: 1,
        owner: 'user-1',
        tickets: {
          asOf: 6,
          items: [
            { eventName: 'Odd', status: { text: 'Checked in' }, checkedIn: 'yes', expiresAt: 'soon' },
            item,
            item,
            item,
          ],
        },
      })
    );

    expect(parsed?.tickets).toEqual({
      asOf: 6,
      items: [{ eventName: 'Odd', status: '', checkedIn: false }, item, item],
      message: 'No upcoming tickets',
    });
  });
});

describe('WidgetSync', () => {
  // A stand-in for the native store: one string, or nothing. `calls` lists
  // what was asked of it, in order.
  interface FakeBridge {
    json: string | null;
    calls: string[];
    set: jest.MockedFunction<WidgetBridge['set']>;
    get: jest.MockedFunction<WidgetBridge['get']>;
    clear: jest.MockedFunction<WidgetBridge['clear']>;
  }

  function fakeBridge(initial: string | null = null): FakeBridge {
    const bridge: FakeBridge = {
      json: initial,
      calls: [],
      set: jest.fn(async (json: string) => {
        bridge.calls.push('set');
        bridge.json = json;
        return true;
      }),
      get: jest.fn(async () => {
        bridge.calls.push('get');
        return bridge.json;
      }),
      clear: jest.fn(async () => {
        bridge.calls.push('clear');
        bridge.json = null;
        return true;
      }),
    };
    return bridge;
  }

  const stored = (bridge: { json: string | null }): WidgetPayload =>
    JSON.parse(bridge.json as string);
  const settle = () => jest.advanceTimersByTimeAsync(0);
  const counts = (checkedIn: number, total = 150) => ({ eventName: 'Assemble', checkedIn, total });
  // When Attend last answered with the event's roster.
  const SYNCED = NOW - 60_000;
  const from = (syncedAt: number | null, eventId = 'event-1') => ({
    eventId,
    rosterSyncedAt: syncedAt === null ? null : new Date(syncedAt).toISOString(),
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('writes nothing while nobody is signed in', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.setCheckIn(counts(1), from(SYNCED));
    sync.setTickets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS * 2);

    expect(bridge.set).not.toHaveBeenCalled();
    expect(bridge.json).toBeNull();
  });

  it('writes once the first burst of changes has settled', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn({ eventName: 'Assemble', message: WIDGET_COPY.emptyRoster });
    sync.setCheckIn(counts(42), from(SYNCED));
    sync.setCheckIn(counts(42), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS - 1);
    expect(bridge.set).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-1',
      checkIn: {
        eventId: 'event-1',
        eventName: 'Assemble',
        checkedIn: 42,
        total: 150,
        asOf: SYNCED,
      },
    });
  });

  it('does not write the same document twice', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).toHaveBeenCalledTimes(1);

    sync.setCheckIn(counts(42), from(SYNCED));
    sync.setCheckIn({ ...counts(42) }, from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS * 2);
    await sync.flush();

    expect(bridge.set).toHaveBeenCalledTimes(1);
    // Unchanged numbers keep the time Attend last gave them.
    expect(stored(bridge).checkIn.asOf).toBe(SYNCED);
  });

  it('spaces writes out and sends only the latest', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).toHaveBeenCalledTimes(1);

    // A busy door: a scan confirmed every second.
    for (let checkedIn = 2; checkedIn <= 10; checkedIn += 1) {
      sync.setCheckIn(counts(checkedIn), from(SYNCED));
      await jest.advanceTimersByTimeAsync(1000);
    }
    expect(bridge.set).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS - 9000);
    expect(bridge.set).toHaveBeenCalledTimes(2);
    expect(stored(bridge).checkIn).toMatchObject({ checkedIn: 10, total: 150 });
    // Dated when the last scan was confirmed, not when it was written.
    expect(stored(bridge).checkIn.asOf).toBe(NOW + WIDGET_SETTLE_MS + 8000);
  });

  it('writes straight away when the app is left', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    sync.setCheckIn(counts(2), from(SYNCED));

    await sync.flush();
    expect(bridge.set).toHaveBeenCalledTimes(2);
    expect(stored(bridge).checkIn.checkedIn).toBe(2);

    // Nothing left waiting.
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS * 2);
    await sync.flush();
    expect(bridge.set).toHaveBeenCalledTimes(2);
  });

  it('keeps yesterday’s time on a roster cached yesterday and opened today', async () => {
    const yesterday = NOW - 26 * 3_600_000;
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), from(yesterday));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(stored(bridge).checkIn.asOf).toBe(yesterday);

    // However long the app stays open, and however often it renders, numbers
    // nobody has confirmed since do not get any newer.
    await jest.advanceTimersByTimeAsync(3_600_000);
    sync.setCheckIn(counts(42), from(yesterday));
    await sync.flush();
    expect(stored(bridge).checkIn.asOf).toBe(yesterday);
    expect(bridge.set).toHaveBeenCalledTimes(1);
  });

  it('does not carry one event’s sync time over to the next', async () => {
    const lastWeek = NOW - 7 * 24 * 3_600_000;
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    // Event A, fetched a moment ago and scanned since.
    sync.setCheckIn(counts(42), from(NOW - 1000, 'event-a'));
    sync.setCheckIn(counts(43), from(NOW - 1000, 'event-a'));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(stored(bridge).checkIn).toMatchObject({ eventId: 'event-a', asOf: NOW });

    // Event B, whose roster was last fetched a week ago.
    sync.setCheckIn({ eventName: 'Other event', checkedIn: 43, total: 150 }, from(lastWeek, 'event-b'));
    await sync.flush();
    expect(stored(bridge).checkIn).toEqual({
      eventId: 'event-b',
      eventName: 'Other event',
      checkedIn: 43,
      total: 150,
      asOf: lastWeek,
    });

    // Event C, never fetched: its counts cannot be dated, so they are not shown.
    sync.setCheckIn({ eventName: 'Third event', checkedIn: 43, total: 150 }, from(null, 'event-c'));
    await sync.flush();
    expect(stored(bridge).checkIn).toEqual({
      eventName: 'Third event',
      message: 'Open Attend to update',
    });
  });

  it('shows no counts without a sync time it can believe', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);
    const undated = { eventName: 'Assemble', message: WIDGET_COPY.needsSync };

    sync.startSession('user-1');
    for (const source of [
      undefined,
      from(null),
      { eventId: 'event-1', rosterSyncedAt: 'not a date' },
      { eventId: 'event-1', rosterSyncedAt: '' },
      // A clock an hour ahead of this phone's is not believed.
      from(NOW + 3_600_000),
    ]) {
      sync.setCheckIn(counts(42), source);
      await sync.flush();
      expect(stored(bridge).checkIn).toEqual(undated);
    }
    expect(bridge.json).not.toContain('asOf');
  });

  it('never dates counts ahead of this phone’s clock', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    // The server's clock runs a minute fast.
    sync.setCheckIn(counts(42), from(NOW + 60_000));
    await sync.flush();
    expect(stored(bridge).checkIn.asOf).toBe(NOW);
  });

  it('reads the microsecond times Attend sends', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), {
      eventId: 'event-1',
      rosterSyncedAt: '2027-01-10T11:59:00.654321Z',
    });
    await sync.flush();
    expect(stored(bridge).checkIn.asOf).toBe(Date.parse('2027-01-10T11:59:00.654Z'));
  });

  it('moves the time to now for a confirmed scan and to the fetch for a new roster', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(stored(bridge).checkIn.asOf).toBe(SYNCED);

    // A scan the server confirmed.
    await jest.advanceTimersByTimeAsync(30_000);
    const scannedAt = Date.now();
    sync.setCheckIn(counts(43), from(SYNCED));
    await sync.flush();
    expect(stored(bridge).checkIn).toMatchObject({ checkedIn: 43, asOf: scannedAt });

    // The roster fetched again, with nothing new in it.
    await jest.advanceTimersByTimeAsync(30_000);
    const fetchedAt = Date.now() - 2000;
    sync.setCheckIn(counts(43), from(fetchedAt));
    await sync.flush();
    expect(stored(bridge).checkIn).toMatchObject({ checkedIn: 43, asOf: fetchedAt });

    // An older sync time turning up afterwards does not move it back.
    sync.setCheckIn(counts(43), from(SYNCED));
    await sync.flush();
    expect(stored(bridge).checkIn.asOf).toBe(fetchedAt);
  });

  it('drops the counts and their time together', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    sync.setCheckIn({ eventName: 'Assemble', message: WIDGET_COPY.noRosterAccess });
    await sync.flush();
    expect(stored(bridge).checkIn).toEqual({
      eventName: 'Assemble',
      message: WIDGET_COPY.noRosterAccess,
    });

    sync.setCheckIn({ message: WIDGET_COPY.noEvent });
    await sync.flush();
    expect(stored(bridge).checkIn).toEqual({ message: 'Open Attend to pick an event' });
  });

  it('stores the ticket list with the time it was loaded and nothing private', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn({ message: WIDGET_COPY.notStaff });
    sync.setTickets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-1',
      checkIn: { message: 'Check-in is for event staff' },
      tickets: {
        asOf: NOW,
        items: [
          expect.objectContaining({ eventName: 'Assemble', status: 'Not checked in yet' }),
        ],
        message: 'No upcoming tickets',
      },
    });
    for (const secret of ['attend://checkin', 'SHORT1', 'Private Attendee', 'private']) {
      expect(bridge.json).not.toContain(secret);
    }

    sync.setTickets([], 'user-1');
    await sync.flush();
    expect(stored(bridge).tickets).toEqual({
      asOf: NOW + WIDGET_SETTLE_MS,
      items: [],
      message: 'No upcoming tickets',
    });
  });

  it('ignores a ticket list that was loaded for someone else', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    // A opens their tickets; the request is still out when A signs out and
    // B signs in on the same phone.
    sync.startSession('user-a');
    await settle();
    await sync.endSession();
    sync.startSession('user-b');
    sync.setCheckIn({ message: WIDGET_COPY.notStaff });

    // A's answer arrives now.
    sync.setTickets([ticket({}, { name: 'Event only A attends' })], 'user-a');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    await sync.flush();

    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-b',
      checkIn: { message: 'Check-in is for event staff' },
    });
    for (const [json] of bridge.set.mock.calls) {
      expect(json).not.toContain('Event only A attends');
    }

    // B's own list is taken.
    sync.setTickets([ticket({}, { name: 'Event B attends' })], 'user-b');
    await sync.flush();
    expect(stored(bridge).tickets?.items.map(item => item.eventName)).toEqual(['Event B attends']);
  });

  it('clears everything at once on sign-out, ahead of a waiting write', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    sync.setTickets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.json).not.toBeNull();

    sync.setCheckIn(counts(2), from(SYNCED));
    await sync.endSession();
    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();

    // The write that was waiting never happens, and nothing new is accepted.
    sync.setCheckIn(counts(3), from(SYNCED));
    sync.setTickets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS * 2);
    await sync.flush();
    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();
  });

  it('clears after a write that was still in flight at sign-out', async () => {
    const bridge = fakeBridge();
    let finishWrite: (() => void) | undefined;
    bridge.set.mockImplementationOnce(
      (json: string) =>
        new Promise<boolean>(resolve => {
          finishWrite = () => {
            bridge.json = json;
            resolve(true);
          };
        })
    );
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(finishWrite).toBeDefined();

    const ended = sync.endSession();
    finishWrite?.();
    await ended;

    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();
  });

  it('clears on every sign-out, whatever it believes is stored', async () => {
    const bridge = fakeBridge();
    // A write that reports failure although the document did land.
    bridge.set.mockImplementationOnce(async (json: string) => {
      bridge.json = json;
      return false;
    });
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    // As far as the writer knows nothing is stored, but the widgets show it.
    expect(bridge.json).toContain('Assemble');

    await sync.endSession();
    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();

    // Signed out at launch, with a document left by an earlier run.
    const leftover = fakeBridge(JSON.stringify({ v: 1, owner: 'user-1', checkIn: {} }));
    const fresh = new WidgetSync(leftover);
    await fresh.endSession();
    expect(leftover.clear).toHaveBeenCalledTimes(1);
    expect(leftover.json).toBeNull();

    // Leaving the app while signed out has nothing left to do.
    await fresh.flush();
    expect(leftover.clear).toHaveBeenCalledTimes(1);
  });

  it('keeps trying to clear until it has worked', async () => {
    const bridge = fakeBridge('{"v":1,"owner":"user-1","checkIn":{}}');
    bridge.clear.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('store unavailable'));
    const sync = new WidgetSync(bridge);

    await sync.endSession();
    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).not.toBeNull();

    // Leaving the app tries again; a failure there is not fatal either.
    await sync.flush();
    expect(bridge.clear).toHaveBeenCalledTimes(2);

    await sync.flush();
    expect(bridge.clear).toHaveBeenCalledTimes(3);
    expect(bridge.json).toBeNull();

    await sync.flush();
    expect(bridge.clear).toHaveBeenCalledTimes(3);
  });

  it('clears for sign-out before the next person’s first read', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-a');
    sync.setCheckIn(counts(42), from(SYNCED));
    sync.setTickets([ticket()], 'user-a');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(stored(bridge).owner).toBe('user-a');
    bridge.calls.length = 0;

    // Sign-out and the next sign-in with nothing awaited in between.
    void sync.endSession();
    sync.startSession('user-b');
    sync.setCheckIn({ message: WIDGET_COPY.notStaff });
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    // B's first read finds nothing of A's to pick up.
    expect(bridge.calls).toEqual(['clear', 'get', 'set']);
    await expect(bridge.get.mock.results[1].value).resolves.toBeNull();
    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-b',
      checkIn: { message: 'Check-in is for event staff' },
    });
  });

  it('clears first when one person replaces another with no sign-out between', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-a');
    sync.setTickets([ticket({}, { name: 'Event only A attends' })], 'user-a');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.json).toContain('Event only A attends');
    bridge.calls.length = 0;

    sync.startSession('user-b');
    await settle();

    expect(bridge.calls).toEqual(['clear', 'get']);
    expect(bridge.json).toBeNull();
  });

  it('drops work queued for one person once another is signed in', async () => {
    const bridge = fakeBridge();
    // A's first read of the store hangs, so A's write queues up behind it.
    let finishRead: (() => void) | undefined;
    bridge.get.mockImplementationOnce(
      () =>
        new Promise<string | null>(resolve => {
          finishRead = () => {
            bridge.calls.push('get');
            resolve(null);
          };
        })
    );
    const sync = new WidgetSync(bridge);

    sync.startSession('user-a');
    sync.setCheckIn(counts(42), from(SYNCED));
    sync.setTickets([ticket({}, { name: 'Event only A attends' })], 'user-a');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).not.toHaveBeenCalled();

    // A signs out and B signs in while that write is still waiting.
    const ended = sync.endSession();
    sync.startSession('user-b');
    sync.setCheckIn({ message: WIDGET_COPY.notStaff });
    finishRead?.();
    await ended;
    await settle();

    // A's write did not run on B's behalf, ahead of B's own first read.
    expect(bridge.calls).toEqual(['get', 'clear', 'get']);
    expect(bridge.set).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-b',
      checkIn: { message: 'Check-in is for event staff' },
    });
  });

  it('picks up what the widgets already show for the same person', async () => {
    const earlier = NOW - 3_600_000;
    const previous: WidgetPayload = {
      v: 1,
      owner: 'user-1',
      checkIn: { eventId: 'event-1', ...counts(42), asOf: earlier },
      tickets: {
        asOf: earlier,
        items: [{ eventName: 'Assemble', status: 'Checked in', checkedIn: true }],
        message: 'No upcoming tickets',
      },
    };
    const bridge = fakeBridge(JSON.stringify(previous));
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    // The same cached roster as last time. Its last full fetch was earlier
    // still; the time on the widget came from a scan confirmed after it.
    // Nothing to write, and the numbers look neither newer nor older.
    sync.setCheckIn(counts(42), from(earlier - 600_000));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.clear).not.toHaveBeenCalled();
    expect(bridge.set).not.toHaveBeenCalled();

    // New numbers are dated now, and the ticket list is kept until the
    // tickets screen loads it again.
    sync.setCheckIn(counts(43), from(earlier - 600_000));
    await sync.flush();
    expect(stored(bridge)).toEqual({
      ...previous,
      checkIn: { eventId: 'event-1', ...counts(43), asOf: NOW + WIDGET_SETTLE_MS },
    });
  });

  it('does not let a stored snapshot vouch for different numbers', async () => {
    const earlier = NOW - 3_600_000;
    const bridge = fakeBridge(
      JSON.stringify({
        v: 1,
        owner: 'user-1',
        checkIn: { eventId: 'event-1', ...counts(42), asOf: earlier },
      })
    );
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    await settle();
    // The cache holds other numbers than the widget shows: they are only as
    // recent as the roster they came from.
    sync.setCheckIn(counts(40), from(earlier - 600_000));
    await sync.flush();
    expect(stored(bridge).checkIn).toMatchObject({ checkedIn: 40, asOf: earlier - 600_000 });
  });

  it('removes a snapshot that belongs to someone else before writing', async () => {
    const previous: WidgetPayload = {
      v: 1,
      owner: 'user-1',
      checkIn: { eventId: 'event-1', ...counts(42), asOf: NOW - 1000 },
      tickets: {
        asOf: NOW - 1000,
        items: [{ eventName: 'Their event', status: 'Checked in', checkedIn: true }],
        message: 'No upcoming tickets',
      },
    };
    const bridge = fakeBridge(JSON.stringify(previous));
    const sync = new WidgetSync(bridge);

    sync.startSession('user-2');
    await settle();
    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();

    // Their numbers do not date this person's either.
    sync.setCheckIn(counts(42), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-2',
      checkIn: { eventId: 'event-1', ...counts(42), asOf: SYNCED },
    });
    expect(bridge.json).not.toContain('Their event');
  });

  it('removes a stored document it cannot read', async () => {
    const bridge = fakeBridge('{"v":99,"owner":"user-1"}');
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    await settle();

    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();
  });

  it('clears a store it could not read before writing to it', async () => {
    const theirs = JSON.stringify({
      v: 1,
      owner: 'user-a',
      checkIn: {},
      tickets: {
        asOf: NOW - 1000,
        items: [{ eventName: 'Their event', status: 'Checked in', checkedIn: true }],
        message: 'No upcoming tickets',
      },
    });
    const bridge = fakeBridge(theirs);
    bridge.get.mockImplementationOnce(async () => {
      bridge.calls.push('get');
      throw new Error('store unavailable');
    });
    const sync = new WidgetSync(bridge);

    // It may hold anyone's snapshot, so it is emptied without waiting for
    // something to write.
    sync.startSession('user-b');
    await settle();
    expect(bridge.calls).toEqual(['get', 'clear']);
    expect(bridge.json).toBeNull();

    sync.setCheckIn({ message: WIDGET_COPY.notStaff });
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.calls).toEqual(['get', 'clear', 'set']);
    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-b',
      checkIn: { message: 'Check-in is for event staff' },
    });
  });

  it('tries the clear again before writing when it did not work the first time', async () => {
    const bridge = fakeBridge(JSON.stringify({ v: 1, owner: 'user-a', checkIn: {} }));
    bridge.get.mockRejectedValueOnce(new Error('store unavailable'));
    bridge.clear.mockImplementationOnce(async () => {
      bridge.calls.push('clear');
      return false;
    });
    const sync = new WidgetSync(bridge);

    sync.startSession('user-b');
    await settle();
    expect(bridge.calls).toEqual(['clear']);
    expect(stored(bridge).owner).toBe('user-a');

    sync.setCheckIn({ message: WIDGET_COPY.notStaff });
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.calls).toEqual(['clear', 'clear', 'set']);
    expect(stored(bridge).owner).toBe('user-b');

    // Once a write has replaced the document there is nothing left to clear.
    sync.setCheckIn({ message: WIDGET_COPY.noEvent });
    await sync.flush();
    expect(bridge.calls).toEqual(['clear', 'clear', 'set', 'set']);
  });

  it('switches person without carrying anything across', async () => {
    const bridge = fakeBridge();
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(42), from(SYNCED));
    sync.setTickets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    await sync.endSession();
    sync.startSession('user-2');
    sync.setCheckIn({ message: WIDGET_COPY.noEvent });
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    expect(stored(bridge)).toEqual({
      v: 1,
      owner: 'user-2',
      checkIn: { message: 'Open Attend to pick an event' },
    });
  });

  it('tries again later when a write is refused or fails', async () => {
    const bridge = fakeBridge();
    bridge.set.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('store unavailable'));
    const sync = new WidgetSync(bridge);

    sync.startSession('user-1');
    sync.setCheckIn(counts(1), from(SYNCED));
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);
    expect(bridge.set).toHaveBeenCalledTimes(1);
    expect(bridge.json).toBeNull();

    sync.setCheckIn(counts(1), from(SYNCED));
    await sync.flush();
    expect(bridge.set).toHaveBeenCalledTimes(2);
    expect(bridge.json).toBeNull();

    sync.setCheckIn(counts(1), from(SYNCED));
    await sync.flush();
    expect(bridge.set).toHaveBeenCalledTimes(3);
    expect(stored(bridge).checkIn).toMatchObject({ checkedIn: 1, total: 150, asOf: SYNCED });
  });
});

describe('the shared widgetSync', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await widgetSync.endSession();
    jest.useRealTimers();
  });

  it('hands the tickets screen list to the native module', async () => {
    widgetSync.startSession('user-1');
    publishTicketsToWidgets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_SETTLE_MS);

    expect(getWidgetData).toHaveBeenCalledTimes(1);
    expect(setWidgetData).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(jest.mocked(setWidgetData).mock.calls[0][0]);
    expect(payload).toMatchObject({
      v: 1,
      owner: 'user-1',
      checkIn: {},
      tickets: { asOf: NOW, message: 'No upcoming tickets' },
    });
    expect(payload.tickets.items).toHaveLength(1);

    await widgetSync.endSession();
    expect(clearWidgetData).toHaveBeenCalledTimes(1);
  });

  it('ignores tickets published while nobody is signed in', async () => {
    publishTicketsToWidgets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS);

    expect(setWidgetData).not.toHaveBeenCalled();
  });

  it('ignores tickets published for anyone but the person signed in', async () => {
    widgetSync.startSession('user-2');
    publishTicketsToWidgets([ticket()], 'user-1');
    await jest.advanceTimersByTimeAsync(WIDGET_WRITE_INTERVAL_MS);

    expect(setWidgetData).not.toHaveBeenCalled();
  });
});
