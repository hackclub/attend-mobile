import { computeEventStats } from './eventStats';
import { isActiveParticipant } from './participantStatus';
import {
  clearWidgetData,
  getWidgetData,
  setWidgetData,
} from '../../modules/attend-widgets/src';
import type { Event, Participant, Ticket } from '../types';

// What the home-screen widgets show, and when it is written.
//
// A widget sits on a home or lock screen, in front of anyone holding the
// phone, and Attend's participants are under 18. So the document below is the
// whole of what leaves the app:
//
//   - the check-in widget gets an event's name and two totals, never a
//     participant's name, photo, alert, note or anything else about one person;
//   - the ticket widget gets the signed-in person's own event name, date,
//     venue and check-in state, never a QR code, ticket code or ID.
//
// Both are snapshots. Attendance is decided by the server, so every count
// carries the time Attend's server last stood behind it and a widget never
// presents itself as live.
//
// ── The document (schema version 1) ────────────────────────────────────────
//
// One JSON object, stored as a string by modules/attend-widgets: in the app
// group's UserDefaults on iOS ("attend.widgets.v1") and in SharedPreferences
// on Android ("payload_v1"). No document at all means signed out.
//
//   {
//     "v": 1,                     readers show nothing for any other version
//     "owner": "<user id>",       never shown; lets the app refuse a snapshot
//                                 that belongs to someone else
//     "checkIn": {
//       "eventId": "<event id>",  never shown; present with the counts
//       "eventName": "Assemble",  absent: no event to show, see `message`
//       "checkedIn": 42,          absent (always together with `total`):
//       "total": 150,             no counts to show, see `message`
//       "asOf": 1767000000000,    whole ms since 1970; present whenever counts
//                                 are, and counts are not shown without it.
//                                 When Attend's server last gave the app this
//                                 event's roster or confirmed a scan in it:
//                                 never merely when the app was opened.
//       "message": "…"            what to say instead of counts
//     },
//     "tickets": {                absent: tickets have not been loaded yet
//       "asOf": 1767000000000,    when the list last came from Attend. A
//                                 check-in state is not shown without it.
//       "items": [                upcoming, soonest first, at most three
//         {
//           "eventName": "Assemble",
//           "dateLabel": "Sat, Mar 14",   already in the event's timezone
//           "venue": "San Francisco",
//           "status": "Not checked in yet",
//           "checkedIn": false,
//           "expiresAt": 1767000000000    ms; the widget skips the ticket
//         }                               after this. Absent: never.
//       ],
//       "message": "No upcoming tickets"  shown when no item is current
//     }
//   }
//
// Rules for both readers (targets/widget/WidgetData.swift and the providers
// in modules/attend-widgets/android): `v` must be 1, every other field is
// optional, a field holding the wrong kind of value is never coerced into the
// right one, unknown fields are ignored, and a document that cannot be read
// is treated as no document. New fields may be added under version 1. A change
// that an old reader would misread needs a new version, which old readers
// show as signed out.

export const WIDGET_SCHEMA_VERSION = 1;

export interface WidgetCheckIn {
  eventId?: string;
  eventName?: string;
  checkedIn?: number;
  total?: number;
  asOf?: number;
  message?: string;
}

export interface WidgetTicket {
  eventName: string;
  dateLabel?: string;
  venue?: string;
  status: string;
  checkedIn: boolean;
  expiresAt?: number;
}

export interface WidgetTickets {
  asOf: number;
  items: WidgetTicket[];
  message: string;
}

export interface WidgetPayload {
  v: number;
  owner: string;
  checkIn: WidgetCheckIn;
  tickets?: WidgetTickets;
}

// The check-in widget's content before it is dated.
export type CheckInContent = Omit<WidgetCheckIn, 'asOf' | 'eventId'>;

export const WIDGET_COPY = {
  notStaff: 'Check-in is for event staff',
  noEvent: 'Open Attend to pick an event',
  noRosterAccess: 'Your role doesn’t include check-in counts',
  emptyRoster: 'No participants yet',
  // There are people to count, but nothing says when Attend last vouched for
  // them, and a count is never shown undated.
  needsSync: 'Open Attend to update',
  noTickets: 'No upcoming tickets',
  checkedIn: 'Checked in',
  notCheckedIn: 'Not checked in yet',
  unconfirmed: 'Finish registration in Attend',
} as const;

const MAX_TEXT_LENGTH = 80;
const MAX_TICKETS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// Long enough for the burst of state changes at launch, or on switching
// event, to settle into one write.
export const WIDGET_SETTLE_MS = 1000;
// A widget is only looked at once the app is out of sight, and leaving the
// app flushes straight away (see `flush`), so writes in between can be rare.
// It also keeps a busy door from asking the system to redraw on every scan.
export const WIDGET_WRITE_INTERVAL_MS = 15000;

function clip(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH - 1)}…` : text;
}

function parseTime(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  // Attend sends microseconds, and not every JavaScript engine reads more
  // than three decimal places.
  const time = Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(time) ? undefined : time;
}

// How far ahead of this phone's clock a time from the server may be and
// still be believed: the two clocks never agree exactly.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * A time from the server, as this phone can show it. A widget never claims a
 * time that has not happened yet: a little ahead becomes now, and anything
 * further ahead is not believed at all.
 */
function believableTime(value: unknown, now: number): number | undefined {
  const time = parseTime(value);
  if (time === undefined || time <= 0 || time > now + CLOCK_SKEW_MS) return undefined;
  return Math.min(time, now);
}

// ── Check-in widget ────────────────────────────────────────────────────────

export interface CheckInInput {
  // Organizers and global admins: the people who get the scanner.
  isStaff: boolean;
  event: Pick<Event, 'name'> | null;
  participants: Participant[];
  // False when the role on this event does not include the roster.
  canViewRoster: boolean;
}

/**
 * What the check-in widget says for the app's current state. The totals come
 * from `computeEventStats`, the same function behind the event screen, so
 * withdrawn and rejected registrations are left out here exactly as there.
 */
export function buildCheckInContent(input: CheckInInput): CheckInContent {
  if (!input.isStaff) return { message: WIDGET_COPY.notStaff };

  const eventName = clip(input.event?.name);
  if (!input.event || !eventName) return { message: WIDGET_COPY.noEvent };
  if (!input.canViewRoster) return { eventName, message: WIDGET_COPY.noRosterAccess };

  const { checkedIn, total } = computeEventStats(input.participants ?? [], []);
  if (total === 0) return { eventName, message: WIDGET_COPY.emptyRoster };
  return { eventName, checkedIn, total };
}

/**
 * Tells whether the roster in app state belongs to the selected event yet.
 *
 * Selecting an event changes `currentEvent` first; that event's participants
 * follow a moment later, read from the cache or fetched. Until then the state
 * pairs the new event with whatever roster was there at that moment: nobody,
 * or the previous event's people. Counting that would put the wrong numbers
 * under the new name, or call an event empty that is not. So after the event
 * changes, the roster is not trusted until it has been replaced. An event
 * that really has nobody is still replaced, by its own empty list.
 */
export interface RosterTracker {
  eventId: string | null;
  // The roster that was in state when this event was selected.
  stale: unknown;
}

export const INITIAL_ROSTER_TRACKER: RosterTracker = {
  eventId: null,
  stale: undefined,
};

export function trackRoster(
  previous: RosterTracker,
  eventId: string | null,
  roster: unknown
): { tracker: RosterTracker; ready: boolean } {
  const stale = eventId === previous.eventId ? previous.stale : roster;
  return {
    tracker: { eventId, stale },
    ready: eventId !== null && roster !== stale,
  };
}

/**
 * Where a set of counts came from: which event, and the server's `synced_at`
 * from the last time Attend answered with that event's roster
 * (`syncService.getParticipantsSyncedAt`).
 */
export interface CheckInSource {
  eventId: string;
  rosterSyncedAt: string | null;
}

// The counts last dated, and how.
export interface DatedCounts {
  eventId: string;
  checkedIn: number;
  total: number;
  asOf: number;
  // The roster's sync time when these were dated.
  syncedAt: number;
}

/**
 * The time the widgets already carry for exactly these counts of this event,
 * if they hold them: a time Attend gave them in an earlier run of the app.
 */
function heldTime(
  held: WidgetCheckIn | undefined,
  eventId: string,
  counts: { checkedIn: number; total: number },
  now: number
): number | undefined {
  if (
    !held
    || held.eventId !== eventId
    || held.checkedIn !== counts.checkedIn
    || held.total !== counts.total
    || typeof held.asOf !== 'number'
    || held.asOf > now
  ) {
    return undefined;
  }
  return held.asOf;
}

/**
 * When Attend's server last stood behind these counts, or undefined when
 * nothing says so, in which case they are not shown.
 *
 * - The first counts seen for an event take the time of that event's last
 *   roster sync. They may have come from the phone's cache, so the moment the
 *   app happened to read them means nothing. With no sync time there is no
 *   date, and so no counts.
 * - The same snapshot the widgets already hold (`held`) keeps the time it
 *   was given, if that is later: a scan the server confirmed after the last
 *   full sync.
 * - After that, while the event stays selected, every change comes from the
 *   server: a roster sync moves the time to that sync, and a confirmed scan
 *   moves it to now.
 *
 * `syncedAt` and `held.asOf` must already be believable (`believableTime`).
 */
export function dateCounts(
  previous: DatedCounts | null,
  eventId: string,
  counts: { checkedIn: number; total: number },
  syncedAt: number | undefined,
  now: number,
  held?: WidgetCheckIn
): number | undefined {
  if (!previous || previous.eventId !== eventId) {
    if (syncedAt === undefined) return undefined;
    const heldAsOf = heldTime(held, eventId, counts, now);
    return heldAsOf === undefined ? syncedAt : Math.max(syncedAt, heldAsOf);
  }

  if (syncedAt !== undefined && syncedAt > previous.syncedAt) {
    return Math.max(previous.asOf, syncedAt);
  }
  const changed = previous.checkedIn !== counts.checkedIn || previous.total !== counts.total;
  return changed ? Math.max(previous.asOf, now) : previous.asOf;
}

// ── Ticket widget ──────────────────────────────────────────────────────────

/**
 * The day an event starts, in the event's own timezone so it reads the same
 * wherever the phone is. Empty when there is no usable date.
 */
export function formatTicketDate(startsAt?: string, timezone?: string): string {
  const time = parseTime(startsAt);
  if (time === undefined) return '';
  const date = new Date(time);
  const options = { weekday: 'short', month: 'short', day: 'numeric' } as const;
  try {
    return date.toLocaleDateString(undefined, { ...options, timeZone: timezone || undefined });
  } catch {
    // An unknown timezone identifier throws: fall back to the device's.
    try {
      return date.toLocaleDateString(undefined, options);
    } catch {
      return '';
    }
  }
}

function ticketStatus(ticket: Ticket): string {
  if (ticket.checked_in) return WIDGET_COPY.checkedIn;
  return ticket.confirmed ? WIDGET_COPY.notCheckedIn : WIDGET_COPY.unconfirmed;
}

/**
 * The tickets worth showing: for events that have not ended, soonest first.
 * A withdrawn or rejected registration is not a ticket. Only the event's
 * name, date and venue and the check-in state are copied out; the QR payload,
 * the short code, the attendee's name and every id stay behind.
 */
export function buildTicketItems(tickets: Ticket[], now: number): WidgetTicket[] {
  const upcoming: { startsAt: number; item: WidgetTicket }[] = [];

  for (const ticket of tickets ?? []) {
    const event = ticket?.event;
    const eventName = clip(event?.name);
    if (!event || !eventName) continue;
    if (!isActiveParticipant({ status: ticket.status })) continue;

    const startsAt = parseTime(event.starts_at);
    const endsAt = parseTime(event.ends_at);
    // Without an end time, an event counts as over a day after it starts.
    const expiresAt = endsAt ?? (startsAt === undefined ? undefined : startsAt + DAY_MS);
    if (expiresAt !== undefined && expiresAt <= now) continue;

    const dateLabel = formatTicketDate(event.starts_at, event.timezone) || undefined;
    // The city first: it is what the tickets list shows, and a street address
    // is more than a home screen needs.
    const venue = clip(event.location_city)
      ?? clip(event.location_address)
      ?? clip(event.location_country);

    upcoming.push({
      startsAt: startsAt ?? Number.POSITIVE_INFINITY,
      item: {
        eventName,
        ...(dateLabel ? { dateLabel } : {}),
        ...(venue ? { venue } : {}),
        status: ticketStatus(ticket),
        checkedIn: !!ticket.checked_in,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      },
    });
  }

  return upcoming
    .sort((a, b) => a.startsAt - b.startsAt || a.item.eventName.localeCompare(b.item.eventName))
    .slice(0, MAX_TICKETS)
    .map(entry => entry.item);
}

// ── The stored document ────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

// Each reader below copies out the fields this version writes, one by one,
// in the order it writes them. Whatever else was stored is left behind.

function readCheckIn(raw: unknown): WidgetCheckIn {
  if (!isRecord(raw)) return {};
  const eventId = typeof raw.eventId === 'string' && raw.eventId ? raw.eventId : undefined;
  const eventName = clip(raw.eventName);
  const message = clip(raw.message);
  const { checkedIn, total, asOf } = raw;
  const counts = eventId !== undefined
    && eventName !== undefined
    && isCount(checkedIn)
    && isCount(total)
    && isTime(asOf)
    ? { eventId, eventName, checkedIn, total, asOf }
    : null;
  if (counts) return counts;
  return { ...(eventName ? { eventName } : {}), ...(message ? { message } : {}) };
}

function readTicket(raw: unknown): WidgetTicket | null {
  if (!isRecord(raw)) return null;
  const eventName = clip(raw.eventName);
  if (!eventName) return null;
  const dateLabel = clip(raw.dateLabel);
  const venue = clip(raw.venue);
  return {
    eventName,
    ...(dateLabel ? { dateLabel } : {}),
    ...(venue ? { venue } : {}),
    status: clip(raw.status) ?? '',
    checkedIn: raw.checkedIn === true,
    ...(isTime(raw.expiresAt) ? { expiresAt: raw.expiresAt } : {}),
  };
}

function readTickets(raw: unknown): WidgetTickets | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || !isTime(raw.asOf)) return null;
  const items: WidgetTicket[] = [];
  for (const entry of raw.items) {
    const item = readTicket(entry);
    if (item && items.length < MAX_TICKETS) items.push(item);
  }
  return { asOf: raw.asOf, items, message: clip(raw.message) ?? WIDGET_COPY.noTickets };
}

/**
 * Reads back a stored document. Anything that is not a document this version
 * understands comes back as null, and is then removed. What does come back is
 * rebuilt from the fields this version writes: nothing else that was stored
 * is carried into the next write.
 */
export function parseWidgetPayload(json: string | null): WidgetPayload | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (
    !isRecord(raw)
    || raw.v !== WIDGET_SCHEMA_VERSION
    || typeof raw.owner !== 'string'
    || !raw.owner
  ) {
    return null;
  }

  const tickets = readTickets(raw.tickets);
  return {
    v: WIDGET_SCHEMA_VERSION,
    owner: raw.owner,
    checkIn: readCheckIn(raw.checkIn),
    ...(tickets ? { tickets } : {}),
  };
}

// ── Writing ────────────────────────────────────────────────────────────────

export interface WidgetBridge {
  /** False when nothing was stored. */
  set(json: string): Promise<boolean>;
  /** Null when nothing is stored. Rejects when the store could not be read. */
  get(): Promise<string | null>;
  /** False when the data may still be there. */
  clear(): Promise<boolean>;
}

const nativeBridge: WidgetBridge = {
  set: setWidgetData,
  get: getWidgetData,
  clear: clearWidgetData,
};

/**
 * Keeps the stored document in step with the app.
 *
 * Callers say what is true now (`setCheckIn`, `setTickets`); this decides
 * when to write. Identical documents are not written twice, writes are spaced
 * out, and `flush` sends the latest straight away when the app is left.
 *
 * Everything that touches the store runs in one queue, in the order it was
 * asked for, and work asked for on behalf of one person is dropped if they
 * are no longer the one signed in by the time its turn comes. Signing out
 * (`endSession`) always removes the document, ahead of the next person's
 * first read.
 */
export class WidgetSync {
  private owner: string | null = null;
  private checkIn: WidgetCheckIn | null = null;
  private dated: DatedCounts | null = null;
  private tickets: WidgetTickets | null = null;

  // What the widgets hold, as far as this session knows.
  private stored: WidgetPayload | null = null;
  private storedJson: string | null = null;
  // True while the store may hold something that is not the signed-in
  // person's own document: left by an earlier run, unreadable, or not yet
  // cleared. It is cleared before anything is written over it.
  private unclean = true;

  // Bumped whenever the person changes, so work begun for one never lands
  // in the next one's session.
  private session = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastWriteAt = 0;
  // Native calls run one at a time, in the order they were asked for.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly bridge: WidgetBridge = nativeBridge) {}

  /** Someone is signed in. Safe to call again with the same person. */
  startSession(owner: string): void {
    if (this.owner === owner) return;
    const replacesSomeone = this.owner !== null;
    this.reset();
    this.owner = owner;

    // One person straight after another, with no sign-out in between: the
    // first one's document goes before anything is read for the second.
    if (replacesSomeone) void this.enqueue(() => this.clearStore());

    // Pick up what the widgets already show. The ticket list is loaded by
    // the tickets screen, not kept in app state, so this is the only copy
    // until that screen is next opened.
    void this.enqueueForSession(session => this.hydrate(owner, session));
  }

  /** Nobody is signed in: remove everything the widgets hold, now. */
  endSession(): Promise<void> {
    this.reset();
    return this.enqueue(() => this.clearStore());
  }

  /**
   * What the check-in widget should say. Counts need their `source`: they
   * are dated by `dateCounts`, and shown only if that gives them a date.
   */
  setCheckIn(content: CheckInContent, source?: CheckInSource): void {
    if (!this.owner) return;
    const { eventName, checkedIn, total, message } = content;

    if (!eventName || checkedIn === undefined || total === undefined) {
      this.dated = null;
      this.checkIn = { ...(eventName ? { eventName } : {}), ...(message ? { message } : {}) };
      this.schedule();
      return;
    }

    const now = Date.now();
    const syncedAt = source ? believableTime(source.rosterSyncedAt, now) : undefined;
    const asOf = source
      ? dateCounts(
        this.dated,
        source.eventId,
        { checkedIn, total },
        syncedAt,
        now,
        this.stored?.checkIn
      )
      : undefined;
    if (!source || asOf === undefined) {
      // Counts with nothing to date them by are not shown.
      this.dated = null;
      this.checkIn = { eventName, message: WIDGET_COPY.needsSync };
    } else {
      this.dated = {
        eventId: source.eventId,
        checkedIn,
        total,
        asOf,
        syncedAt: syncedAt ?? this.dated?.syncedAt ?? asOf,
      };
      this.checkIn = { eventId: source.eventId, eventName, checkedIn, total, asOf };
    }
    this.schedule();
  }

  /**
   * The tickets of `ownerId`, as just loaded from Attend. A list for anyone
   * but the person signed in now is ignored: a request can outlive the
   * session that made it.
   */
  setTickets(tickets: Ticket[], ownerId: string): void {
    if (!this.owner || ownerId !== this.owner) return;
    const now = Date.now();
    this.tickets = {
      asOf: now,
      items: buildTicketItems(tickets, now),
      message: WIDGET_COPY.noTickets,
    };
    this.schedule();
  }

  /**
   * Writes anything still waiting. Called when the app leaves the foreground,
   * which is the moment the widgets come into view.
   */
  flush(): Promise<void> {
    if (!this.owner) {
      // Signed out, and an earlier clear did not work: try again.
      return this.enqueue(async () => {
        if (!this.owner && this.unclean) await this.clearStore();
      });
    }
    if (!this.timer) return this.enqueue(async () => {});
    clearTimeout(this.timer);
    this.timer = null;
    return this.enqueueForSession(session => this.write(session));
  }

  private reset(): void {
    this.session += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.owner = null;
    this.checkIn = null;
    this.dated = null;
    this.tickets = null;
    this.stored = null;
    this.storedJson = null;
    this.lastWriteAt = 0;
  }

  // Never throws: whatever happens, what is queued behind it still runs.
  private async clearStore(): Promise<void> {
    let cleared = false;
    try {
      cleared = await this.bridge.clear();
    } catch (error) {
      console.warn('[Widgets] Failed to clear the widgets:', error);
    }
    this.unclean = !cleared;
  }

  private async hydrate(owner: string, session: number): Promise<void> {
    let json: string | null = null;
    let readable = true;
    try {
      json = await this.bridge.get();
    } catch {
      readable = false;
    }
    if (session !== this.session) return;

    const stored = readable ? parseWidgetPayload(json) : null;
    if (stored && stored.owner === owner) {
      this.stored = stored;
      this.storedJson = json;
      this.unclean = false;
      this.keepHeldTime(stored.checkIn);
    } else if (readable && json === null) {
      this.unclean = false;
    } else {
      // Someone else's snapshot, one this version cannot read, or a store
      // that could not be read at all and so may hold either.
      await this.clearStore();
    }
  }

  // Counts that were dated before the stored snapshot had been read get the
  // time `dateCounts` would have given them had it been read first.
  private keepHeldTime(held: WidgetCheckIn): void {
    const dated = this.dated;
    if (!dated || !this.checkIn) return;
    const asOf = heldTime(held, dated.eventId, dated, Date.now());
    if (asOf === undefined || asOf <= dated.asOf) return;
    this.dated = { ...dated, asOf };
    this.checkIn = { ...this.checkIn, asOf };
  }

  private schedule(): void {
    if (this.timer) return;
    const wait = Math.max(
      WIDGET_SETTLE_MS,
      this.lastWriteAt + WIDGET_WRITE_INTERVAL_MS - Date.now()
    );
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.enqueueForSession(session => this.write(session));
    }, wait);
  }

  private compose(owner: string): WidgetPayload {
    const checkIn = this.checkIn ?? this.stored?.checkIn ?? {};
    const tickets = this.tickets ?? this.stored?.tickets;
    return {
      v: WIDGET_SCHEMA_VERSION,
      owner,
      checkIn,
      ...(tickets ? { tickets } : {}),
    };
  }

  private async write(session: number): Promise<void> {
    const owner = this.owner;
    if (!owner) return;

    const payload = this.compose(owner);
    const json = JSON.stringify(payload);
    if (json === this.storedJson) return;

    // Whatever may be left of someone else's goes first. If that fails the
    // write still goes ahead: it replaces the whole document.
    if (this.unclean) {
      await this.clearStore();
      if (session !== this.session) return;
    }

    const written = await this.bridge.set(json);
    if (session !== this.session) return;
    this.lastWriteAt = Date.now();
    if (written) {
      this.stored = payload;
      this.storedJson = json;
      this.unclean = false;
    }
  }

  // Runs `task` after everything asked for before it, whoever is signed in
  // by then.
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run.catch(error => {
      console.warn('[Widgets] Widget update failed:', error);
    });
  }

  // Runs `task` in its turn, but only if the person signed in when it was
  // asked for is still the one signed in.
  private enqueueForSession(task: (session: number) => Promise<void>): Promise<void> {
    const session = this.session;
    return this.enqueue(async () => {
      if (session === this.session) await task(session);
    });
  }
}

export const widgetSync = new WidgetSync();

/**
 * For the tickets screen: call with the list each time it loads from Attend,
 * and the id of the person it was loaded for. This is how the ticket widget
 * gets its data; nothing is fetched for it.
 */
export function publishTicketsToWidgets(tickets: Ticket[], ownerId: string): void {
  widgetSync.setTickets(tickets, ownerId);
}
