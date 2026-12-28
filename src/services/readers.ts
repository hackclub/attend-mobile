import type {
  Event,
  PairReaderInput,
  Reader,
  ReaderSettings,
  ReaderSettingsPatch,
  ReaderUpdate,
  User,
} from '../types';

// Check-in readers paired in Attend, as staff manage them from the app: who
// may change one, what its last report means, and how a settings form becomes
// the change Attend is asked to make. Attend decides everything; this only
// keeps the app from offering what Attend has already said it will refuse,
// and from sending what nobody changed.

export const READER_NAME_MAX_LENGTH = 60;
/** How often an open reader screen asks Attend what the readers last reported. */
export const READERS_POLL_INTERVAL_MS = 10_000;
/** A reader picks up a change with its next heartbeat. */
export const READER_PICKUP_SECONDS = 15;
export const BRIGHTNESS_MAX = 10_000;
export const RESULT_SECONDS_MIN = 0.5;
export const RESULT_SECONDS_MAX = 30;

// --- Who may do what ------------------------------------------------------

/**
 * Whether Attend said, with the event, that it manages readers the way this
 * build asks it to. The answer for one reader, refusing a pairing code and
 * the scan list's reader filters all arrived together with
 * `can_manage_readers`, so an event that carries it comes from an Attend that
 * has them. Without it the app keeps to the requests every Attend with
 * readers answers.
 */
export function attendManagesReaders(event?: Pick<Event, 'can_manage_readers'> | null): boolean {
  return typeof event?.can_manage_readers === 'boolean';
}

/**
 * Whether Attend lets this person pair, change, move and unpair the event's
 * readers, and refuse a pairing code. Attend's own answer when it gave one.
 * Otherwise any role on the event but read-only; a role the app wasn't told
 * is not a refusal, and Attend answers for itself then.
 */
export function canChangeReaders(event?: Pick<Event, 'role' | 'can_manage_readers'> | null): boolean {
  if (typeof event?.can_manage_readers === 'boolean') return event.can_manage_readers;
  return event?.role !== 'read_only';
}

export type WaiverSwitch = 'allowed' | 'refused' | 'unknown';

/**
 * Whether this person may switch a reader's freedom waiver display on at this
 * event. Attend's own answer when it gave one
 * (`can_show_freedom_waiver_on_readers`). Otherwise what it allows:
 * safeguarding leads and global admins only, the same people it sends
 * safeguarding details to, which is what `can_view_sensitive_data` says.
 * `unknown` when Attend hasn't said either way; it refuses the change itself
 * then, and the app shows why.
 */
export function freedomWaiverSwitch(
  event?: Pick<Event, 'role' | 'can_view_sensitive_data' | 'can_show_freedom_waiver_on_readers'> | null,
  user?: Pick<User, 'global_admin'> | null
): WaiverSwitch {
  if (typeof event?.can_show_freedom_waiver_on_readers === 'boolean') {
    return event.can_show_freedom_waiver_on_readers ? 'allowed' : 'refused';
  }
  if (user?.global_admin === true) return 'allowed';
  if (typeof event?.can_view_sensitive_data === 'boolean') {
    return event.can_view_sensitive_data ? 'allowed' : 'refused';
  }
  if (event?.role === 'global_admin' || event?.role === 'safeguarding_lead') return 'allowed';
  return 'unknown';
}

/**
 * Whether the event uses groups, so a reader's "show groups" setting does
 * anything there. Null when Attend hasn't said.
 */
export function eventUsesGroups(event?: Pick<Event, 'groups_enabled'> | null): boolean | null {
  return typeof event?.groups_enabled === 'boolean' ? event.groups_enabled : null;
}

/**
 * Whether the event uses freedom waivers, so a reader's freedom waiver
 * display shows anything there. Null when Attend hasn't said. It says
 * nothing about any one person.
 */
export function eventUsesFreedomWaivers(
  event?: Pick<Event, 'freedom_waivers_enabled'> | null
): boolean | null {
  return typeof event?.freedom_waivers_enabled === 'boolean' ? event.freedom_waivers_enabled : null;
}

/** The other events a reader could be moved to: the ones this person can change. */
export function moveDestinations<T extends Pick<Event, 'id' | 'name' | 'role' | 'can_manage_readers'>>(
  events: T[],
  currentEventId: string
): T[] {
  return events
    .filter(event => event.id !== currentEventId && canChangeReaders(event))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

// --- What a reader last reported ------------------------------------------

export type ReaderState =
  // Attend refuses its scans until someone takes it over.
  | 'paused'
  // It reported in within the last minute.
  | 'online'
  // It has reported in before, but not in the last minute.
  | 'offline'
  // Paired, and not heard from since.
  | 'waiting';

export function readerState(reader: Pick<Reader, 'status' | 'online' | 'last_seen_at'>): ReaderState {
  if (reader.status === 'suspended') return 'paused';
  if (reader.online) return 'online';
  return reader.last_seen_at ? 'offline' : 'waiting';
}

export interface ReaderStatus {
  state: ReaderState;
  tone: 'success' | 'warning' | 'stopped' | 'pending';
  label: string;
}

export function readerStatus(reader: Pick<Reader, 'status' | 'online' | 'last_seen_at'>): ReaderStatus {
  const state = readerState(reader);
  switch (state) {
    case 'paused':
      return { state, tone: 'warning', label: 'Paused' };
    case 'online':
      return { state, tone: 'success', label: 'Online' };
    case 'offline':
      return { state, tone: 'stopped', label: 'Offline' };
    case 'waiting':
      return { state, tone: 'pending', label: 'Not heard from yet' };
  }
}

/** Whether the reader said it was holding scans it hadn't sent. */
export function hasQueuedScans(reader: Pick<Reader, 'queued_scans'>): boolean {
  return (reader.queued_scans ?? 0) > 0;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "4 min ago", worded for the middle of a sentence. */
export function agoInWords(iso: string | null | undefined, now: number): string | null {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return null;
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return 'under a minute ago';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${plural(Math.floor(seconds / 86_400), 'day')} ago`;
}

/**
 * What to say before a reader that reported unsent scans is moved or
 * unpaired, or null when it reported none. The count is the reader's own,
 * from the last time it reported, so it may have sent them since.
 */
export function queuedScansWarning(
  reader: Pick<Reader, 'queued_scans' | 'online' | 'last_seen_at'>,
  action: 'move' | 'unpair',
  now: number
): string | null {
  if (!hasQueuedScans(reader)) return null;
  const when = reader.online ? 'just now' : agoInWords(reader.last_seen_at, now);
  const reported = `It last reported ${plural(reader.queued_scans ?? 0, 'scan')} waiting to be sent${when ? ` (${when})` : ''}.`;
  return action === 'move'
    ? `${reported} They were made for this event, so Attend will refuse them at the other one. Let the reader send them first.`
    : `${reported} Unpairing loses them. Let the reader send them first.`;
}

/** The reader's NFC badge reader, in words. */
export function nfcLabel(nfc: Reader['nfc']): string {
  switch (nfc) {
    case 'ready':
      return 'Ready';
    case 'starting':
      return 'Starting';
    case 'offline':
      return 'Not responding';
    default:
      return 'Not reported';
  }
}

/** "3 h 12 min", "40 min", "under a minute". */
export function formatUptime(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds < 0) return null;
  if (seconds < 60) return 'under a minute';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${plural(days, 'day')} ${hours % 24} h` : plural(days, 'day');
}

/**
 * The line under a reader's name in the list: what most needs saying about
 * it, most pressing first.
 */
export function readerSummary(reader: Reader, now: number): string {
  const parts: string[] = [];
  const state = readerState(reader);
  if (state === 'offline') {
    const ago = agoInWords(reader.last_seen_at, now);
    if (ago) parts.push(`Last seen ${ago}`);
  }
  if (!reader.scan_context) parts.push('No scan point');
  else parts.push(reader.scan_context.name);
  if (hasQueuedScans(reader)) parts.push(`${plural(reader.queued_scans ?? 0, 'scan')} waiting to be sent`);
  if (reader.nfc === 'offline') parts.push('Badge reader not responding');
  return parts.join(' · ');
}

// --- Settings -------------------------------------------------------------

/** A setting nobody has set: the reader keeps its own default. */
export const READER_DEFAULT = 'default';

/**
 * A reader's settings as a form holds them. An empty field or
 * `READER_DEFAULT` is a setting nobody set, which is not the same as off or
 * zero.
 */
export interface ReaderSettingsDraft {
  /** Digits, or empty for the reader's default. */
  brightness: string;
  beep: typeof READER_DEFAULT | 'on' | 'off';
  offline: typeof READER_DEFAULT | 'queue' | 'reject';
  /** Attend shows groups unless this is switched off. */
  showGroup: boolean;
  /** Attend shows nothing about freedom waivers unless this is switched on. */
  showFreedomWaiver: boolean;
  /** A number, or empty for the reader's default. */
  resultSeconds: string;
}

export function settingsDraft(settings?: ReaderSettings | null): ReaderSettingsDraft {
  return {
    brightness: typeof settings?.brightness === 'number' ? String(settings.brightness) : '',
    beep: typeof settings?.beep === 'boolean' ? (settings.beep ? 'on' : 'off') : READER_DEFAULT,
    offline: settings?.offline === 'queue' || settings?.offline === 'reject' ? settings.offline : READER_DEFAULT,
    showGroup: settings?.show_group !== false,
    showFreedomWaiver: settings?.show_freedom_waiver === true,
    resultSeconds: typeof settings?.result_seconds === 'number' ? String(settings.result_seconds) : '',
  };
}

export interface SettingsErrors {
  brightness?: string;
  resultSeconds?: string;
}

function parseBrightness(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value <= BRIGHTNESS_MAX ? value : undefined;
}

function parseResultSeconds(text: string): number | null | undefined {
  // People in much of the world type a decimal comma.
  const trimmed = text.trim().replace(',', '.');
  if (!trimmed) return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value >= RESULT_SECONDS_MIN && value <= RESULT_SECONDS_MAX ? value : undefined;
}

/** What Attend would refuse in a draft, said before it is sent. */
export function settingsErrors(draft: ReaderSettingsDraft): SettingsErrors {
  const errors: SettingsErrors = {};
  if (parseBrightness(draft.brightness) === undefined) {
    errors.brightness = `A whole number from 0 to ${BRIGHTNESS_MAX}, or empty for the reader’s default.`;
  }
  if (parseResultSeconds(draft.resultSeconds) === undefined) {
    errors.resultSeconds = `From ${RESULT_SECONDS_MIN} to ${RESULT_SECONDS_MAX} seconds, or empty for the reader’s default.`;
  }
  return errors;
}

function draftValues(draft: ReaderSettingsDraft): Required<ReaderSettingsPatch> {
  return {
    brightness: parseBrightness(draft.brightness) ?? null,
    beep: draft.beep === READER_DEFAULT ? null : draft.beep === 'on',
    offline: draft.offline === READER_DEFAULT ? null : draft.offline,
    show_group: draft.showGroup,
    show_freedom_waiver: draft.showFreedomWaiver,
    result_seconds: parseResultSeconds(draft.resultSeconds) ?? null,
  };
}

/**
 * The settings to send with a new pairing: only what staff set. The two
 * switches are left out at the value Attend gives them anyway, so a pairing
 * never asks for the freedom waiver display unless someone switched it on.
 */
export function settingsForPairing(draft: ReaderSettingsDraft): ReaderSettings | undefined {
  const values = draftValues(draft);
  const settings: ReaderSettings = {};
  if (values.brightness !== null) settings.brightness = values.brightness;
  if (values.beep !== null) settings.beep = values.beep;
  if (values.offline !== null) settings.offline = values.offline;
  if (values.show_group === false) settings.show_group = false;
  if (values.show_freedom_waiver === true) settings.show_freedom_waiver = true;
  if (values.result_seconds !== null) settings.result_seconds = values.result_seconds;
  return Object.keys(settings).length > 0 ? settings : undefined;
}

/**
 * The settings change that turns what a reader has into the draft: only the
 * keys that differ, with null for one given back to the reader's default.
 * Null when nothing differs. A switch nobody touched is not sent, so saving a
 * rename never switches the freedom waiver display on or off.
 */
export function settingsPatch(
  current: ReaderSettings | null | undefined,
  draft: ReaderSettingsDraft
): ReaderSettingsPatch | null {
  const before = draftValues(settingsDraft(current));
  const after = draftValues(draft);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof ReaderSettings)[]) {
    if (after[key] !== before[key]) patch[key] = after[key];
  }
  return Object.keys(patch).length > 0 ? (patch as ReaderSettingsPatch) : null;
}

// --- Pairing and editing --------------------------------------------------

export function normalizeReaderDisplayName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, READER_NAME_MAX_LENGTH);
}

export function pairReaderInput(form: {
  code: string;
  name: string;
  /** Null leaves the choice to Attend: the event's check-in scan point. */
  scanContextId: string | null;
  settings: ReaderSettingsDraft;
}): PairReaderInput {
  const input: PairReaderInput = { user_code: form.code, name: normalizeReaderDisplayName(form.name) };
  if (form.scanContextId) input.scan_context_id = form.scanContextId;
  const settings = settingsForPairing(form.settings);
  if (settings) input.settings = settings;
  return input;
}

/**
 * The change that turns a reader into what the form holds, or null when the
 * form changes nothing.
 */
export function readerUpdate(
  reader: Pick<Reader, 'name' | 'scan_context' | 'settings'>,
  form: { name: string; scanContextId: string | null; settings: ReaderSettingsDraft }
): ReaderUpdate | null {
  const update: ReaderUpdate = {};
  const name = normalizeReaderDisplayName(form.name);
  if (name && name !== reader.name) update.name = name;
  if (form.scanContextId && form.scanContextId !== reader.scan_context?.id) {
    update.scan_context_id = form.scanContextId;
  }
  const settings = settingsPatch(reader.settings, form.settings);
  if (settings) update.settings = settings;
  return Object.keys(update).length > 0 ? update : null;
}

// --- What went wrong ------------------------------------------------------

interface ErrorLike {
  message?: unknown;
  status?: unknown;
}

/**
 * What to tell staff when a reader request fails. Attend's own words when it
 * answered, since it explains refusals itself; the app's when it didn't.
 *
 * A change that got no answer may still have been made, so `change` says so
 * instead of inviting a blind retry.
 */
export function readerErrorMessage(
  error: unknown,
  action: string,
  kind: 'read' | 'change' = 'read'
): string {
  const { message, status } = (error ?? {}) as ErrorLike;
  const said = typeof message === 'string' && message && !message.startsWith('API Error') ? message : null;
  if (typeof status === 'number' && status >= 400) {
    if (said) return said;
    if (status === 403) return `Your role on this event can’t ${action}.`;
    return `Attend couldn’t ${action} (error ${status}).`;
  }
  if (status === 0 || error instanceof TypeError) {
    return kind === 'change'
      ? `Attend didn’t answer, so the app can’t tell whether it did ${action}. Check the reader list before trying again.`
      : `Couldn’t reach Attend to ${action}. Check the connection and try again.`;
  }
  return said ?? `Couldn’t ${action}.`;
}

function errorStatus(error: unknown): number | null {
  const status = (error as ErrorLike | null)?.status;
  return typeof status === 'number' ? status : null;
}

export function isNotFound(error: unknown): boolean {
  return errorStatus(error) === 404;
}

export function isForbidden(error: unknown): boolean {
  return errorStatus(error) === 403;
}
