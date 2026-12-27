import type { CreateScanResponse, Participant, ScanContext } from '../../types';
import {
  SameCodeGate,
  contextWindowStatus,
  failedResult,
  invalidTicketResult,
  orderScanContexts,
  parseQRCode,
  responseOutcome,
  resultFromResponse,
  savedResult,
} from '../scannerCore';

function participant(overrides: Partial<Participant> = {}): Participant {
  return {
    participant_id: 'person-1',
    participant_event_id: 'registration-1',
    display_name: 'Test Attendee',
    full_name: 'Test Attendee',
    email: 'attendee@example.com',
    status: 'complete',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    freedom_waiver_granted: false,
    high_support_flag: false,
    can_leave_unaccompanied: false,
    waiver_signed: true,
    ...overrides,
  };
}

const context: ScanContext = {
  id: 'context-1',
  name: 'Exit',
  checks_in: false,
  is_airport: false,
};

describe('parseQRCode', () => {
  it.each([
    ['attend://checkin/4d3d7ce6-0cbc-4717-a3ed-b0d415a4e03e', '4d3d7ce6-0cbc-4717-a3ed-b0d415a4e03e'],
    ['attend:P:legacy-id', 'legacy-id'],
    ['4d3d7ce6-0cbc-4717-a3ed-b0d415a4e03e', '4d3d7ce6-0cbc-4717-a3ed-b0d415a4e03e'],
  ])('parses %s', (raw, expectedId) => {
    expect(parseQRCode(raw)).toEqual({ type: 'participant', id: expectedId });
  });

  it('rejects unrelated qr data', () => {
    expect(parseQRCode('https://example.com')).toBeNull();
  });

  // Signed by Attend's CheckinCode with a throwaway test key; the ids are made up.
  const SIGNED = 'T.AED2VKVKVK53WTGMRXO653XO53XO5Z3XVB66Q34V2V72SPD3JRKHN4OXBNR25I7BTJUMJXLV5SVSFKINXVAFGF3TRFORE5QNYCF2XWIF6OCUGZV3LXX3WPJ5DBNJZOPQ3ZCA';

  it.each([
    `ATTEND://CHECKIN/${SIGNED}`,
    `  attend://checkin/${SIGNED.toLowerCase()}\n`,
  ])('sends a signed ticket whole, and reads its registration for the cache: %s', raw => {
    expect(parseQRCode(raw)).toMatchObject({
      type: 'participant',
      id: SIGNED,
      registrationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      ticket: { keyId: '7', registrationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    });
  });

  it.each([
    'ATTEND://CHECKIN/T.',
    `ATTEND://CHECKIN/T.${'A'.repeat(20)}`,
    `ATTEND://CHECKIN/T.${'B'.repeat(132)}`,
    `ATTEND://CHECKIN/${SIGNED}!`,
  ])('rejects something that only looks like a signed ticket: %s', raw => {
    expect(parseQRCode(raw)).toBeNull();
  });
});

describe('SameCodeGate', () => {
  it('suppresses the same camera frame but accepts a different attendee immediately', () => {
    const gate = new SameCodeGate(3000);

    expect(gate.accept('attendee-a', 1000)).toBe(true);
    expect(gate.accept('attendee-a', 1100)).toBe(false);
    expect(gate.accept('attendee-b', 1100)).toBe(true);
    expect(gate.accept('attendee-a', 4101)).toBe(true);
  });

  it('requires the same code to leave the frame before it can be scanned again', () => {
    const gate = new SameCodeGate(3000);

    expect(gate.accept('attendee-a', 1000)).toBe(true);
    expect(gate.accept('attendee-a', 3500)).toBe(false);
    expect(gate.accept('attendee-a', 5000)).toBe(false);
    expect(gate.accept('attendee-a', 8001)).toBe(true);
  });
});

describe('authoritative result mapping', () => {
  it('maps the rollout boolean when the additive outcome is absent', () => {
    expect(responseOutcome({ first_scan_in_context: false })).toBe('already_scanned');
    expect(responseOutcome({ first_scan_in_context: true })).toBe('scanned');
  });

  it('preserves cached identity fields while applying the confirmed participant', () => {
    const cached = participant({ headshot_url: 'https://images.example/headshot', allergies: 'peanuts' });
    const response = {
      success: true,
      outcome: 'already_scanned',
      first_scan_in_context: false,
      first_scanned_at: '2026-08-24T09:41:00Z',
      scan: {
        id: 'scan-1',
        participant_event_id: 'registration-1',
        scanned_at: '2026-08-24T09:45:00Z',
        created_at: '2026-08-24T09:45:00Z',
      },
      participant: participant({ display_name: 'Updated Name', headshot_url: undefined }),
    } satisfies CreateScanResponse;

    const result = resultFromResponse({
      attemptId: 'attempt-1',
      rawData: 'raw-code',
      source: 'qr',
      response,
      cachedParticipant: cached,
      scanContext: context,
    });

    expect(result.outcome).toBe('already_scanned');
    expect(result.participant).toMatchObject({
      display_name: 'Updated Name',
      headshot_url: 'https://images.example/headshot',
      allergies: 'peanuts',
    });
    expect(result.firstScannedAt).toBe('2026-08-24T09:41:00Z');
  });

  it('maps a network failure to a retryable not-scanned result', () => {
    const result = failedResult(new TypeError('Network request failed'), {
      attemptId: 'attempt-1',
      rawData: 'raw-code',
      source: 'qr',
      participant: participant(),
      scanContext: context,
    });

    expect(result.outcome).toBe('not_scanned');
    expect(result.retryable).toBe(true);
    expect(result.message).toBe('Could not reach Attend. Try again.');
  });

  // Expo's fetch (the global one since SDK 58) throws a plain Error subclass
  // with this prefix rather than a TypeError.
  it("treats Expo's fetch errors as a network failure, not a message to show", () => {
    class FetchError extends Error {}
    const result = failedResult(new FetchError('fetch failed: The Internet connection appears to be offline.'), {
      attemptId: 'attempt-2',
      rawData: 'raw-code',
      source: 'qr',
    });

    expect(result.retryable).toBe(true);
    expect(result.message).toBe('Could not reach Attend. Try again.');
    expect(failedResult(new Error('Unrecognised QR code'), { attemptId: 'a', rawData: '', source: 'qr' }).retryable).toBe(false);
  });
});

describe('scan context windows', () => {
  function scanContext(overrides: Partial<ScanContext> & { id: string }): ScanContext {
    return {
      name: overrides.id,
      checks_in: false,
      is_airport: false,
      ...overrides,
    };
  }

  const now = Date.parse('2026-08-24T15:00:00-04:00');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('puts the contexts open right now first, earliest start first, and keeps the rest', () => {
    const lunch = scanContext({
      id: 'lunch',
      starts_at: '2026-08-24T12:00:00-04:00',
      ends_at: '2026-08-24T18:00:00-04:00',
    });
    const workshop = scanContext({
      id: 'workshop',
      starts_at: '2026-08-24T09:00:00-04:00',
      ends_at: '2026-08-24T17:00:00-04:00',
    });
    const dinner = scanContext({
      id: 'dinner',
      starts_at: '2026-08-24T19:00:00-04:00',
      ends_at: '2026-08-24T21:00:00-04:00',
    });

    expect(orderScanContexts([lunch, workshop, dinner]).map(c => c.id))
      .toEqual(['workshop', 'lunch', 'dinner']);
  });

  it('never drops a context, even when exactly one is open', () => {
    // The scanner shows a single context with no way to switch, so dropping
    // the others here would strand staff on the open one.
    const breakfast = scanContext({
      id: 'breakfast',
      starts_at: '2026-08-24T14:00:00-04:00',
      ends_at: '2026-08-24T16:00:00-04:00',
    });
    const venue = scanContext({ id: 'venue' });
    const departure = scanContext({ id: 'departure', starts_at: '2026-08-26T08:00:00-04:00' });

    expect(orderScanContexts([departure, venue, breakfast]).map(c => c.id))
      .toEqual(['breakfast', 'venue', 'departure']);
  });

  it("orders today's contexts after the open ones, scheduled before unscheduled, then other days", () => {
    const registration = scanContext({
      id: 'registration',
      starts_at: '2026-08-24T08:00:00-04:00',
      ends_at: '2026-08-24T09:00:00-04:00',
    });
    const tomorrow = scanContext({
      id: 'tomorrow',
      starts_at: '2026-08-25T08:00:00-04:00',
      ends_at: '2026-08-25T09:00:00-04:00',
    });
    const anytime = scanContext({ id: 'anytime', position: 1 });
    const alsoAnytime = scanContext({ id: 'also-anytime', position: 0 });

    expect(orderScanContexts([anytime, alsoAnytime, tomorrow, registration]).map(c => c.id))
      .toEqual(['registration', 'also-anytime', 'anytime', 'tomorrow']);
  });

  it('keeps every context when none belongs to today', () => {
    const yesterday = scanContext({ id: 'yesterday', starts_at: '2026-08-23T08:00:00-04:00' });
    const tomorrow = scanContext({ id: 'tomorrow', starts_at: '2026-08-25T08:00:00-04:00' });

    expect(orderScanContexts([tomorrow, yesterday]).map(c => c.id))
      .toEqual(['yesterday', 'tomorrow']);
  });

  it.each([
    ['inside both bounds', '2026-08-24T14:00:00-04:00', '2026-08-24T16:00:00-04:00', 'open'],
    ['on the closing minute', '2026-08-24T14:00:00-04:00', '2026-08-24T15:00:00-04:00', 'open'],
    ['before it opens', '2026-08-24T16:00:00-04:00', '2026-08-24T18:00:00-04:00', 'closed'],
    ['after it closes', '2026-08-24T12:00:00-04:00', '2026-08-24T14:00:00-04:00', 'closed'],
    ['after a start with no end', '2026-08-24T12:00:00-04:00', undefined, 'open'],
    ['before a start with no end', '2026-08-24T16:00:00-04:00', undefined, 'closed'],
    ['before an end with no start', undefined, '2026-08-24T16:00:00-04:00', 'open'],
    ['after an end with no start', undefined, '2026-08-24T14:00:00-04:00', 'closed'],
    ['with no window', undefined, undefined, 'unscheduled'],
  ] as const)('reads a context %s', (_label, starts_at, ends_at, expected) => {
    expect(contextWindowStatus(scanContext({ id: 'c', starts_at, ends_at }))).toBe(expected);
  });
});

describe('offline results', () => {
  const input = { attemptId: 'attempt-3', rawData: 'raw-code', source: 'qr' as const, participant: participant(), scanContext: context };

  it('says what the device could tell about a scan it saved', () => {
    expect(savedResult('valid', input)).toMatchObject({ outcome: 'saved', retryable: false, participant: participant() });
    expect(savedResult('unverified', input).outcome).toBe('saved_unchecked');
    expect(savedResult('unverified', input).message).toMatch(/check their ticket another way/i);
    expect(savedResult('cancelled', input).outcome).toBe('saved_cancelled');
    expect(savedResult('cancelled', input).message).toMatch(/withdrawn or rejected/);
  });

  it('says when the device has already seen this person here, unless the ticket is cancelled', () => {
    const repeat = savedResult('valid', input, '2026-11-24T10:00:00Z');
    expect(repeat).toMatchObject({ outcome: 'already_scanned', firstScannedAt: '2026-11-24T10:00:00Z', retryable: false });
    expect(repeat.message).toMatch(/already scanned here/i);
    expect(savedResult('unverified', input, '2026-11-24T10:00:00Z').outcome).toBe('already_scanned');
    expect(savedResult('cancelled', input, '2026-11-24T10:00:00Z').outcome).toBe('saved_cancelled');
  });

  it('turns away a ticket whose signature fails, with nothing to retry', () => {
    expect(invalidTicketResult(input)).toMatchObject({ outcome: 'not_scanned', retryable: false });
    expect(invalidTicketResult(input).message).toMatch(/wasn't issued by Attend for this event/);
  });
});
