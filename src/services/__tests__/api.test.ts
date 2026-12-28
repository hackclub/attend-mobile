jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import { api } from '../api';
import { forbiddenParticipants } from '../eventAccess';

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe('api.getScans', () => {
  it('passes the since cursor verbatim, including fractional seconds', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ scans: [], synced_at: '2026-07-08T20:16:00.000001Z', has_more: false })
    );

    await api.getScans('evt-1', '2026-07-08T20:15:30.123456Z');

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/events/evt-1/scans');
    expect(url).toContain(`since=${encodeURIComponent('2026-07-08T20:15:30.123456Z')}`);
  });

  it('omits since when no cursor is given', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ scans: [], synced_at: '2026-07-08T20:16:00Z' })
    );

    await api.getScans('evt-1');

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/events/evt-1/scans');
    expect(url).not.toContain('since=');
  });

  it('returns synced_at untouched and defaults has_more to false', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        scans: [{ id: 's1', created_at: '2026-07-08T20:15:30.123456Z' }],
        synced_at: '2026-07-08T20:15:30.123456Z',
      })
    );

    const result = await api.getScans('evt-1', '2026-07-08T20:00:00.000000Z');

    expect(result.synced_at).toBe('2026-07-08T20:15:30.123456Z');
    expect(result.has_more).toBe(false);
    expect(result.scans).toHaveLength(1);
  });

  it('surfaces has_more from the response', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ scans: [], synced_at: '2026-07-08T20:15:30.123456Z', has_more: true })
    );

    const result = await api.getScans('evt-1', '2026-07-08T20:00:00.000000Z');
    expect(result.has_more).toBe(true);
  });
});

describe('api.getScans for one scan point', () => {
  it('asks for a single scan point alongside the cursor', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c2', has_more: false }));

    await api.getScans('evt-1', '2026-07-08T20:15:30.123456Z', { scanContextId: 'ctx 1' });

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain(
      `/api/v1/events/evt-1/scans?since=${encodeURIComponent('2026-07-08T20:15:30.123456Z')}&scan_context_id=ctx%201`
    );
  });

  it('asks for a single scan point with no cursor', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c1' }));

    await api.getScans('evt-1', undefined, { scanContextId: 'ctx-1' });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/v1\/events\/evt-1\/scans\?scan_context_id=ctx-1$/);
  });

  it('leaves the scan point out when every scan point is wanted', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c1' }));

    await api.getScans('evt-1', undefined, { scanContextId: null });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/v1\/events\/evt-1\/scans$/);
  });

  it('gives up the request when the caller stops waiting', async () => {
    mockFetch.mockImplementationOnce((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        // As fetch does: at once for a signal that has already fired.
        if (init.signal?.aborted) reject(new Error('Aborted'));
        init.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      })
    );
    const controller = new AbortController();

    const pending = api.getScans('evt-1', undefined, { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toThrow('Aborted');
  });
});

describe('api.getScans for check-in readers', () => {
  it('asks for reader scans only, alongside the cursor and the scan point', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c2' }));

    await api.getScans('evt-1', 'c1', { scanContextId: 'ctx-1', readersOnly: true });

    expect(mockFetch.mock.calls[0][0]).toMatch(
      /\/api\/v1\/events\/evt-1\/scans\?since=c1&scan_context_id=ctx-1&readers_only=true$/
    );
  });

  it('asks for one paired reader by id, or one token reader by slug', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ scans: [], synced_at: 'c1' }));

    await api.getScans('evt-1', undefined, { readerId: '11111111-2222-4333-8444-555555555555' });
    await api.getScans('evt-1', undefined, { readerSlug: 'side-door' });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/scans\?reader_id=11111111-2222-4333-8444-555555555555$/);
    expect(mockFetch.mock.calls[1][0]).toMatch(/\/scans\?reader_slug=side-door$/);
  });

  it('sends none of them unless asked, so an older Attend is asked what it always was', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c1' }));

    await api.getScans('evt-1', undefined, { readersOnly: false, readerId: undefined, readerSlug: '' });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/v1\/events\/evt-1\/scans$/);
  });

  it('never lets a reader’s name change what else is asked', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c1' }));

    await api.getScans('evt-1', undefined, { readerSlug: 'door&readers_only=false#' });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/scans\?reader_slug=door%26readers_only%3Dfalse%23$/);
  });

  it('passes on the scans Attend says were deleted, and none when it doesn’t say', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c2', removed_scan_ids: ['s1', 's2'] }))
      .mockResolvedValueOnce(jsonResponse({ scans: [], synced_at: 'c3' }));

    expect((await api.getScans('evt-1', 'c1')).removed_scan_ids).toEqual(['s1', 's2']);
    expect((await api.getScans('evt-1', 'c2')).removed_scan_ids).toEqual([]);
  });

  it('reports Attend’s refusal of a filter it won’t take', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(422, { error: 'reader_id must be a reader’s id' }));

    await expect(api.getScans('evt-1', undefined, { readerId: 'nope' })).rejects.toMatchObject({
      status: 422,
      message: 'reader_id must be a reader’s id',
    });
  });
});

describe('api.createScan', () => {
  it('sends the stable attempt id, source, context, and timestamp', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        outcome: 'scanned',
        first_scan_in_context: true,
        first_scanned_at: '2026-08-24T09:41:00Z',
        deduplicated: false,
        scan: {
          id: 'scan-1',
          participant_event_id: 'participant-1',
          scanned_at: '2026-08-24T09:41:00Z',
          created_at: '2026-08-24T09:41:00Z',
        },
        scan_context: {
          id: 'context-1',
          name: 'Exit',
          checks_in: false,
          is_airport: false,
          position: 1,
        },
        participant: {
          participant_id: 'person-1',
          participant_event_id: 'participant-1',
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
        },
      })
    );

    const response = await api.createScan('event-1', 'participant-1', {
      scanContextId: 'context-1',
      clientScanId: 'attempt-1',
      source: 'qr',
      scannedAt: '2026-08-24T09:41:00Z',
    });

    expect(response.outcome).toBe('scanned');
    expect(JSON.parse(mockFetch.mock.calls[0][1].body as string)).toEqual({
      participant_id: 'participant-1',
      scan_context_id: 'context-1',
      client_scan_id: 'attempt-1',
      source: 'qr',
      scanned_at: '2026-08-24T09:41:00Z',
    });
  });

  it('times out as an unconfirmed network failure', async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));

    const request = api.createScan('event-1', 'participant-1', {
      scanContextId: 'context-1',
      clientScanId: 'attempt-timeout',
      source: 'qr',
      scannedAt: '2026-08-24T09:41:00Z',
    });
    const expectation = expect(request).rejects.toMatchObject({
      status: 0,
      message: 'Request timed out. No scan was confirmed.',
    });

    await jest.advanceTimersByTimeAsync(8_000);
    await expectation;
    jest.useRealTimers();
  });

  it('aborts an in-flight scan when its event is retired', async () => {
    mockFetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      if (options?.signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const controller = new AbortController();
    const request = api.createScan('event-1', 'participant-1', {
      scanContextId: 'context-1',
      clientScanId: 'attempt-aborted',
      source: 'qr',
      scannedAt: '2026-08-24T09:41:00Z',
      signal: controller.signal,
    });

    controller.abort();

    await expect(request).rejects.toThrow('aborted');
  });
});

describe('api.getParticipants', () => {
  it('sends the delta cursor and returns the server sync cursor', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ participants: [], synced_at: '2026-08-24T09:45:00Z' })
    );

    const page = await api.getParticipants('event-1', '2026-08-24T09:40:00Z');

    expect(mockFetch.mock.calls[0][0]).toContain(
      `updated_since=${encodeURIComponent('2026-08-24T09:40:00Z')}`
    );
    expect(page).toEqual({ participants: [], synced_at: '2026-08-24T09:45:00Z' });
  });
});

function errorResponse(status: number, body: unknown) {
  return {
    ok: false,
    status,
    text: async () => JSON.stringify(body),
  };
}

describe('api.getTravelCalendar', () => {
  it('strips the address-hidden sentinel instead of passing it off as a route', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        dates: ['2026-07-15'],
        entries: [
          { id: 'a', mode: 'car', route: 'Address hidden' },
          { id: 'b', mode: 'car', route: '  Address hidden  ' },
        ],
      })
    );

    const data = await api.getTravelCalendar('evt-1');

    expect(data.entries.map(entry => entry.route)).toEqual([null, null]);
    expect(data.entries.every(entry => entry.routeRedacted)).toBe(true);
  });

  it('leaves a real route alone', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        dates: [],
        entries: [{ id: 'a', mode: 'plane', route: 'LHR → JFK' }],
      })
    );

    const [entry] = (await api.getTravelCalendar('evt-1')).entries;

    expect(entry.route).toBe('LHR → JFK');
    expect(entry.routeRedacted).toBeUndefined();
  });

  it('tolerates a payload with no entries', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ dates: [] }));

    await expect(api.getTravelCalendar('evt-1')).resolves.toMatchObject({ entries: [] });
  });
});

describe('participant access tracking', () => {
  beforeEach(() => {
    forbiddenParticipants.reset();
  });

  it('records the refusal when the participants API answers 403', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(403, { error: 'Forbidden' }));

    await expect(api.getParticipants('evt-1')).rejects.toThrow('Forbidden');
    expect(forbiddenParticipants.has('evt-1')).toBe(true);
  });

  it('records it for search and for a single participant too', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(403, { error: 'Forbidden' }));
    await expect(api.searchParticipants('evt-1', 'ada')).rejects.toThrow();
    expect(forbiddenParticipants.has('evt-1')).toBe(true);

    forbiddenParticipants.reset();
    mockFetch.mockResolvedValueOnce(errorResponse(403, { error: 'Forbidden' }));
    await expect(api.getParticipant('evt-1', 'pe-1')).rejects.toThrow();
    expect(forbiddenParticipants.has('evt-1')).toBe(true);
  });

  it('leaves the flag alone for failures that are not a refusal', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(500, { error: 'Boom' }));

    await expect(api.getParticipants('evt-1')).rejects.toThrow();
    expect(forbiddenParticipants.has('evt-1')).toBe(false);
  });

  it('clears the flag once a request succeeds again', async () => {
    forbiddenParticipants.mark('evt-1');
    mockFetch.mockResolvedValueOnce(jsonResponse({ participants: [], synced_at: '' }));

    await api.getParticipants('evt-1');

    expect(forbiddenParticipants.has('evt-1')).toBe(false);
  });

  it('pre-marks events whose role the events payload reports as read-only', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        events: [
          { id: 'evt-ro', name: 'A', slug: 'a', role: 'read_only' },
          { id: 'evt-limited', name: 'B', slug: 'b', role: 'limited' },
        ],
      })
    );

    await api.getEvents();

    expect(forbiddenParticipants.has('evt-ro')).toBe(true);
    expect(forbiddenParticipants.has('evt-limited')).toBe(false);
  });
});

describe('api.submitIncidentReport', () => {
  it('posts multipart without forcing a JSON content type', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ incident_report: { id: 'r1', priority: 's0' } }));

    const result = await api.submitIncidentReport({
      reporter_name: 'Sam',
      reporter_email: 'sam@example.com',
      reporter_phone: '+14155550150',
      reporter_role: 'participant',
      incident_type: 'medical_emergency',
      emergency_services_called: true,
      priority: 's1',
      summary: 'Fell',
      details: 'At lunch',
      event_choice: 'event-1',
      attachments: [],
    });

    expect(result).toEqual({ id: 'r1', priority: 's0' });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/incident_reports$/);
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('incident_report[emergency_services_called]')).toBe('1');
    expect((init.body as FormData).get('event_choice')).toBe('event-1');
    expect(init.headers['Content-Type']).toBeUndefined();
  });
});

describe('api.getInbox', () => {
  it('sends only the filters that are set', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ messages: [], unread_count: 2, events: [] }));

    const page = await api.getInbox({ eventId: 'e1' });

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/v1\/messages\?event_id=e1$/);
    expect(page.unread_count).toBe(2);
  });
});

describe('reader pairing and management', () => {
  function errorResponse(status: number, body: unknown) {
    return { ok: false, status, text: async () => JSON.stringify(body) };
  }

  it('looks a pairing code up as part of the path', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ pairing: { user_code: 'KQ7M-2XWP', hardware: 'proxmobil3', serial: null, expires_in: 840 } })
    );

    const pairing = await api.getReaderPairing('KQ7M2XWP');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/reader_pairings\/KQ7M2XWP$/);
    expect(init.method).toBeUndefined();
    expect(pairing).toEqual({ user_code: 'KQ7M-2XWP', hardware: 'proxmobil3', serial: null, expires_in: 840 });
  });

  it('never lets a code change which endpoint is asked', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ pairing: { user_code: 'X' } }));

    await api.getReaderPairing('../events/evt-1/readers?x=1#');

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/reader_pairings/..%2Fevents%2Fevt-1%2Freaders%3Fx%3D1%23');
  });

  it('reports Attend’s answer for a code no reader is waiting with', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(404, { error: 'No reader is waiting with that code' }));

    await expect(api.getReaderPairing('KQ7M2XWP')).rejects.toMatchObject({
      status: 404,
      message: 'No reader is waiting with that code',
    });
  });

  it('refuses a pairing code with a post that carries nothing but the code', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    await api.denyReaderPairing('KQ7M2XWP');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/reader_pairings\/KQ7M2XWP\/deny$/);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
  });

  it('never lets a code being refused change which endpoint is asked', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    await api.denyReaderPairing('../../events/evt-1/readers/r-1?x=');

    expect(mockFetch.mock.calls[0][0]).toContain(
      '/api/v1/reader_pairings/..%2F..%2Fevents%2Fevt-1%2Freaders%2Fr-1%3Fx%3D/deny'
    );
  });

  it('reports that nothing was waiting with a code it was asked to refuse', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(404, { error: 'No reader is waiting with that code' }));

    await expect(api.denyReaderPairing('KQ7M2XWP')).rejects.toMatchObject({ status: 404 });
  });

  it('passes on the readers a pairing’s serial is already paired as', async () => {
    const already = [{ id: 'r-1', name: 'Front door', event_id: 'evt-1', event_name: 'Parthenon' }];
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ pairing: { user_code: 'KQ7M-2XWP', serial: 'PM3-0042', already_paired: already } })
    );

    expect((await api.getReaderPairing('KQ7M2XWP')).already_paired).toEqual(already);
  });

  it('asks for one reader', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ reader: { id: 'r-1', name: 'Front door', event_id: 'evt-1' } }));

    const reader = await api.getReader('evt-1', 'r-1');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/events\/evt-1\/readers\/r-1$/);
    expect(init.method).toBeUndefined();
    expect(reader).toEqual({ id: 'r-1', name: 'Front door', event_id: 'evt-1' });
  });

  it('reports a reader that is no longer the event’s as not found, not as an empty one', async () => {
    mockFetch
      .mockResolvedValueOnce(errorResponse(404, { error: 'Not found' }))
      .mockResolvedValueOnce(jsonResponse({}));

    await expect(api.getReader('evt-1', 'r-1')).rejects.toMatchObject({ status: 404 });
    await expect(api.getReader('evt-1', 'r-1')).rejects.toThrow('Attend didn’t describe that reader.');
  });

  it('lists an event’s readers', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ readers: [{ id: 'r-1', name: 'Front door', event_id: 'evt-1' }] }));

    const readers = await api.getReaders('evt-1');

    expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/v1\/events\/evt-1\/readers$/);
    expect(readers).toEqual([{ id: 'r-1', name: 'Front door', event_id: 'evt-1' }]);
  });

  it('answers an empty list when Attend sends none', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    expect(await api.getReaders('evt-1')).toEqual([]);
  });

  it('approves a pairing with the fields at the top level, as the spec has them', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ reader: { id: 'r-1', name: 'Front door', event_id: 'evt-1' } }));

    const reader = await api.pairReader('evt-1', {
      user_code: 'KQ7M2XWP',
      name: 'Front door',
      scan_context_id: 'ctx-doors',
      settings: { show_group: false },
    });

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/events\/evt-1\/readers$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      user_code: 'KQ7M2XWP',
      name: 'Front door',
      scan_context_id: 'ctx-doors',
      settings: { show_group: false },
    });
    expect(reader.id).toBe('r-1');
  });

  it('passes on why Attend refused a pairing', async () => {
    mockFetch.mockResolvedValueOnce(
      errorResponse(422, { error: 'Only a safeguarding lead or a global admin can show freedom waivers' })
    );

    await expect(api.pairReader('evt-1', { user_code: 'KQ7M2XWP', name: 'Front door' })).rejects.toMatchObject({
      status: 422,
      message: 'Only a safeguarding lead or a global admin can show freedom waivers',
    });
  });

  it('does not call a pairing done when Attend sends no reader back', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    await expect(api.pairReader('evt-1', { user_code: 'KQ7M2XWP', name: 'Front door' })).rejects.toThrow(
      'Attend didn’t confirm the pairing.'
    );
  });

  it('sends only what changes, keeping null for a setting given back to the reader', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ reader: { id: 'r-1', name: 'Door 1', event_id: 'evt-1' } }));

    await api.updateReader('evt-1', 'r-1', { name: 'Door 1', settings: { brightness: null, beep: false } });

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/events\/evt-1\/readers\/r-1$/);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ name: 'Door 1', settings: { brightness: null, beep: false } });
  });

  it('takes a reader over and moves it with the same call', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ reader: { id: 'r-1', name: 'Door 1', event_id: 'evt-1' } }))
      .mockResolvedValueOnce(jsonResponse({ reader: { id: 'r-1', name: 'Door 1', event_id: 'evt-2' } }));

    await api.updateReader('evt-1', 'r-1', { take_over: true });
    const moved = await api.updateReader('evt-1', 'r-1', { move_to_event_id: 'evt-2' });

    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ take_over: true });
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ move_to_event_id: 'evt-2' });
    expect(moved.event_id).toBe('evt-2');
  });

  it('unpairs a reader', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    await api.unpairReader('evt-1', 'r-1');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/events\/evt-1\/readers\/r-1$/);
    expect(init.method).toBe('DELETE');
  });
});

describe('api.recordIdCheck', () => {
  it('posts the outcome under id_check to the participant id_checks endpoint', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ note_id: 'note-1' }));
    const payload = {
      verdict: 'confirmed' as const,
      result: 'green' as const,
      document_type: 'P',
      issuing_state: 'GBR',
      data_integrity: 'valid' as const,
      issuer: 'valid' as const,
      active_auth: 'passed' as const,
      chip_auth: 'unsupported' as const,
      access_protocol: 'PACE' as const,
      name_match: 'exact' as const,
      dob_match: true,
      expired: false,
    };

    const result = await api.recordIdCheck('evt-1', 'pe-1', payload);

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toContain('/api/v1/events/evt-1/participants/pe-1/id_checks');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ id_check: payload });
    expect(result.note_id).toBe('note-1');
  });
});
