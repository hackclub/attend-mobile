import type {
  CreateScanResponse,
  Participant,
  QRCodeData,
  ScanContext,
  ScanOutcome,
  ScanSource,
} from '../types';
import { mergeParticipant } from './participantIndex';
import { decodeSignedTicket } from './signedTicket';

// The saved_* outcomes are scans kept on the device to send later (see
// services/offlineScans), split by what the device could tell about the code.
export type ScannerOutcome =
  | 'confirming'
  | ScanOutcome
  | 'not_scanned'
  | 'saved'
  | 'saved_unchecked'
  | 'saved_cancelled';

export interface ScannerResult {
  attemptId: string;
  rawData: string;
  source: ScanSource;
  outcome: ScannerOutcome;
  participant?: Participant;
  scanContext?: ScanContext;
  firstScannedAt?: string;
  message?: string;
  retryable: boolean;
}

// A signed ticket from Attend: `ATTEND://CHECKIN/T.<base32>` (see
// services/signedTicket). The whole token goes to the server as the id, which
// checks the signature too.
const SIGNED_TICKET = /^attend:\/\/checkin\/(T\.[A-Z2-7]+)$/i;

export function parseQRCode(data: string): QRCodeData | null {
  const trimmed = data.trim();
  const signedMatch = trimmed.match(SIGNED_TICKET);
  if (signedMatch) {
    const token = signedMatch[1].toUpperCase();
    const ticket = decodeSignedTicket(token);
    return ticket ? { type: 'participant', id: token, registrationId: ticket.registrationId, ticket } : null;
  }

  const checkinUrlMatch = trimmed.match(/^attend:\/\/checkin\/([0-9a-f-]+)$/i);
  if (checkinUrlMatch) {
    return { type: 'participant', id: checkinUrlMatch[1] };
  }

  if (trimmed.startsWith('attend:P:')) {
    const id = trimmed.slice('attend:P:'.length);
    return id ? { type: 'participant', id } : null;
  }

  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return { type: 'participant', id: trimmed };
  }

  return null;
}

export function responseOutcome(
  response: Pick<CreateScanResponse, 'outcome' | 'first_scan_in_context'>
): ScanOutcome {
  return response.outcome ?? (
    response.first_scan_in_context ? 'scanned' : 'already_scanned'
  );
}

function isOnContextDay(context: ScanContext): boolean {
  if (!context.starts_at) return true;
  const offset = context.starts_at.match(/(Z|([+-])(\d{2}):(\d{2}))$/);
  if (!offset) return true;
  const offsetMinutes = offset[1] === 'Z'
    ? 0
    : (offset[2] === '-' ? -1 : 1) * (Number(offset[3]) * 60 + Number(offset[4]));
  const nowAtContext = new Date(Date.now() + offsetMinutes * 60_000);
  const today = nowAtContext.toISOString().slice(0, 10);
  return context.starts_at.slice(0, 10) === today;
}

export type ContextWindowStatus = 'open' | 'closed' | 'unscheduled';

// Where now falls against a context's scanning window. Attend never enforces
// the window, so this only labels and orders contexts; any of them can be
// scanned into. A context with one bound set is open on that side of it.
export function contextWindowStatus(context: ScanContext, now = Date.now()): ContextWindowStatus {
  const startsAt = context.starts_at ? Date.parse(context.starts_at) : NaN;
  const endsAt = context.ends_at ? Date.parse(context.ends_at) : NaN;
  if (Number.isNaN(startsAt) && Number.isNaN(endsAt)) return 'unscheduled';
  if (!Number.isNaN(startsAt) && now < startsAt) return 'closed';
  if (!Number.isNaN(endsAt) && now > endsAt) return 'closed';
  return 'open';
}

function startTime(context: ScanContext): number | null {
  if (!context.starts_at) return null;
  const parsed = Date.parse(context.starts_at);
  return Number.isNaN(parsed) ? null : parsed;
}

// The order Attend's admin list and web scanner use: scheduled contexts by
// start time, unscheduled ones after, then by manual position. Sorting is
// stable, so contexts that tie keep the order the server sent them in.
function bySchedule(contexts: ScanContext[]): ScanContext[] {
  return [...contexts].sort((a, b) => {
    const aStart = startTime(a);
    const bStart = startTime(b);
    if (aStart !== bStart) {
      if (aStart === null) return 1;
      if (bStart === null) return -1;
      return aStart - bStart;
    }
    return (a.position ?? 0) - (b.position ?? 0);
  });
}

// Every context, in the order worth offering them: the ones open at this
// moment, then the rest of today's (unscheduled ones count as today's), then
// those on other days. Nothing is left out — staff must always be able to
// reach a context whose window has closed or not yet opened.
export function orderScanContexts(contexts: ScanContext[]): ScanContext[] {
  const now = Date.now();
  const openNow: ScanContext[] = [];
  const today: ScanContext[] = [];
  const otherDays: ScanContext[] = [];
  for (const context of contexts) {
    if (contextWindowStatus(context, now) === 'open') openNow.push(context);
    else if (isOnContextDay(context)) today.push(context);
    else otherDays.push(context);
  }
  return [...bySchedule(openNow), ...bySchedule(today), ...bySchedule(otherDays)];
}

export class SameCodeGate {
  private lastCode: string | null = null;
  private lastSeenAt = 0;

  constructor(private readonly suppressionMs: number) {}

  accept(code: string, now = Date.now()): boolean {
    if (code !== this.lastCode) {
      this.lastCode = code;
      this.lastSeenAt = now;
      return true;
    }

    const wasAbsentLongEnough = now - this.lastSeenAt >= this.suppressionMs;
    this.lastSeenAt = now;
    return wasAbsentLongEnough;
  }

  reset(): void {
    this.lastCode = null;
    this.lastSeenAt = 0;
  }
}

interface BaseResultInput {
  attemptId: string;
  rawData: string;
  source: ScanSource;
  participant?: Participant;
  scanContext?: ScanContext;
}

export function confirmingResult(input: BaseResultInput): ScannerResult {
  return {
    ...input,
    outcome: 'confirming',
    retryable: false,
  };
}

export function resultFromResponse(input: {
  attemptId: string;
  rawData: string;
  source: ScanSource;
  response: CreateScanResponse;
  cachedParticipant?: Participant;
  scanContext?: ScanContext;
}): ScannerResult {
  const participant = mergeParticipant(
    input.cachedParticipant,
    input.response.participant
  );

  return {
    attemptId: input.attemptId,
    rawData: input.rawData,
    source: input.source,
    outcome: responseOutcome(input.response),
    participant,
    scanContext: input.response.scan_context ?? input.scanContext,
    firstScannedAt: input.response.first_scanned_at,
    retryable: false,
  };
}

// A request that never got an answer. React Native's fetch throws a TypeError;
// Expo's (the global fetch since SDK 58) throws a FetchError instead, whose
// message ("fetch failed: The Internet connection appears to be offline.")
// is no use to staff. FetchError doesn't set a name and minification renames
// the class, so its message prefix is the one reliable sign.
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return error instanceof Error && error.message.startsWith('fetch failed');
}

export function retryableFailure(error: unknown): boolean {
  if (isNetworkFailure(error)) return true;
  if (!error || typeof error !== 'object' || !('status' in error)) return false;

  const status = Number(error.status);
  return status === 0 || status === 429 || status >= 500;
}

export function failedResult(error: unknown, input: BaseResultInput): ScannerResult {
  const retryable = retryableFailure(error);
  const message = retryable
    ? 'Could not reach Attend. Try again.'
    : error instanceof Error
      ? error.message
      : 'Scan could not be confirmed.';

  return {
    ...input,
    outcome: 'not_scanned',
    message,
    retryable,
  };
}

export function createAttemptId(now = Date.now()): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const SAVED: Record<'valid' | 'cancelled' | 'unverified', { outcome: ScannerOutcome; message: string }> = {
  valid: {
    outcome: 'saved',
    message: 'No connection. Saved on this device and will be sent automatically.',
  },
  unverified: {
    outcome: 'saved_unchecked',
    message: "No connection, and this code can't be checked offline. Check their ticket another way. Saved and will be sent automatically.",
  },
  cancelled: {
    outcome: 'saved_cancelled',
    message: 'This registration was withdrawn or rejected. Check with the event team before letting them in. Saved and will be sent automatically.',
  },
};

// A scan kept on the device because Attend couldn't be reached. `earlierAt`
// is when the device last saw this person at this scan point, if it has: the
// same ticket twice, or a copy of it. A cancelled ticket says so first.
export function savedResult(
  verdict: 'valid' | 'cancelled' | 'unverified',
  input: BaseResultInput,
  earlierAt?: string
): ScannerResult {
  if (earlierAt && verdict !== 'cancelled') {
    return {
      ...input,
      outcome: 'already_scanned',
      firstScannedAt: earlierAt,
      message: 'Already scanned here. No connection, so this one is saved on this device and will be sent automatically.',
      retryable: false,
    };
  }
  return { ...input, ...SAVED[verdict], retryable: false };
}

// A signed ticket whose signature fails for this event: forged, edited, or
// another event's. Never sent.
export function invalidTicketResult(input: BaseResultInput): ScannerResult {
  return {
    ...input,
    outcome: 'not_scanned',
    message: "This ticket wasn't issued by Attend for this event. It may be fake, or for a different event.",
    retryable: false,
  };
}
