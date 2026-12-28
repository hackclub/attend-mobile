import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mockApp = {
  state: { participants: [] as Participant[] },
  updateParticipant: jest.fn(),
};

jest.mock('../../context/AppContext', () => ({ useApp: () => mockApp }));

jest.mock('../../services/sync', () => ({
  syncService: { refreshParticipants: jest.fn() },
}));

jest.mock('../../services/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
    get isForbidden() {
      return this.status === 403;
    }
  }
  return { api: { getParticipant: jest.fn() }, ApiError };
});

import { api, ApiError } from '../../services/api';
import { syncService } from '../../services/sync';
import { useReaderParticipants } from '../useReaderParticipants';
import type { ReaderScan } from '../../services/readerFeed';
import type { Participant } from '../../types';

const refreshParticipants = jest.mocked(syncService.refreshParticipants);
const getParticipant = jest.mocked(api.getParticipant);

type Hook = ReturnType<typeof useReaderParticipants>;
interface Props {
  eventId?: string | null;
  scans: ReaderScan[];
  active?: boolean;
}

let read: () => Hook;

async function render(props: Props) {
  let current: Hook | undefined;
  function Probe({ eventId = 'evt-1', scans, active = true }: Props) {
    current = useReaderParticipants({ eventId, scans, visible: scans, active });
    return null;
  }
  read = () => current as Hook;
  let root!: renderer.ReactTestRenderer;
  await act(async () => {
    root = renderer.create(<Probe {...props} />);
  });
  return {
    update: (next: Props) => act(async () => root.update(<Probe {...next} />)),
  };
}

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

function scan(id: string, registration = `reg-${id}`, at = '2026-12-28T10:00:00Z'): ReaderScan {
  return {
    id,
    reader: 'door-1',
    participantId: `person-${registration}`,
    participantEventId: registration,
    scannedAt: at,
    createdAt: at,
    source: 'nfc',
    scanContext: { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false },
  };
}

/** A record; `firstScan` is what it says about the doors, if anything. */
function person(registration: string, firstScan?: string, updatedAt = '2026-12-28T09:00:00Z'): Participant {
  return {
    participant_id: `person-${registration}`,
    participant_event_id: registration,
    display_name: `Name ${registration}`,
    full_name: `Name ${registration}`,
    email: '',
    status: 'registered',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    waiver_signed: true,
    updated_at: updatedAt,
    scans_by_context: firstScan
      ? [{
          scan_context_id: 'ctx-doors',
          scan_context_name: 'Doors',
          checks_in: true,
          is_airport: false,
          scan_count: 1,
          first_scanned_at: firstScan,
          last_scanned_at: firstScan,
        }]
      : [],
  } as Participant;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockApp.state = { participants: [] };
  mockApp.updateParticipant.mockReset();
  refreshParticipants.mockReset();
  getParticipant.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useReaderParticipants', () => {
  it('finds the person in the roster without asking Attend when nothing is missing', async () => {
    const a = scan('a');
    mockApp.state = { participants: [person('reg-a', a.scannedAt)] };

    await render({ scans: [a] });
    await advance(10_000);

    expect(read().find(a)?.display_name).toBe('Name reg-a');
    expect(read().isLookingUp(a)).toBe(false);
    expect(refreshParticipants).not.toHaveBeenCalled();
  });

  it('still brings the record up to date for a scan Attend already called the first', async () => {
    const a = { ...scan('a'), firstInContext: true, firstScannedAt: '2026-12-28T10:00:00Z' };
    const fresh = person('reg-a', a.scannedAt, '2026-12-28T10:00:00Z');
    // Fetched before the scan: what it says about the person may be old too.
    mockApp.state = { participants: [person('reg-a')] };
    refreshParticipants.mockResolvedValue([fresh]);

    await render({ scans: [a] });
    await advance(0);

    expect(refreshParticipants).toHaveBeenCalledTimes(1);
    // Named for the event it was loaded for, so it cannot join another's roster.
    expect(mockApp.updateParticipant).toHaveBeenCalledWith(fresh, 'evt-1');
  });

  it('asks nothing for a scan Attend called a repeat, of someone the roster lists', async () => {
    const a = { ...scan('a'), firstInContext: false, firstScannedAt: '2026-12-28T09:00:00Z' };
    mockApp.state = { participants: [person('reg-a')] };

    await render({ scans: [a] });
    await advance(10_000);

    expect(read().isLookingUp(a)).toBe(false);
    expect(refreshParticipants).not.toHaveBeenCalled();
  });

  it('refreshes the roster once for a batch of new scans and passes on what changed', async () => {
    const a = scan('a');
    const b = scan('b');
    const freshA = person('reg-a', a.scannedAt, '2026-12-28T10:00:00Z');
    const freshB = person('reg-b', b.scannedAt, '2026-12-28T10:00:00Z');
    // The cached roster was fetched before either scan.
    mockApp.state = { participants: [person('reg-a'), person('reg-b')] };
    refreshParticipants.mockResolvedValue([freshA, freshB]);

    await render({ scans: [a, b] });
    expect(read().isLookingUp(a)).toBe(true);
    await advance(0);

    expect(refreshParticipants).toHaveBeenCalledTimes(1);
    expect(refreshParticipants).toHaveBeenCalledWith('evt-1');
    expect(mockApp.updateParticipant.mock.calls.map(([record]) => record)).toEqual([freshA, freshB]);
    expect(getParticipant).not.toHaveBeenCalled();
  });

  it('leaves a record alone when the refresh brought nothing new for it', async () => {
    const a = scan('a');
    const stale = person('reg-a');
    mockApp.state = { participants: [stale] };
    refreshParticipants.mockResolvedValue([stale]);

    await render({ scans: [a] });
    await advance(0);

    expect(mockApp.updateParticipant).not.toHaveBeenCalled();
  });

  it('asks for someone the roster does not list, by registration', async () => {
    const a = scan('a');
    refreshParticipants.mockResolvedValue([]);
    getParticipant.mockResolvedValue(person('reg-a', a.scannedAt));

    await render({ scans: [a] });
    expect(read().find(a)).toBeUndefined();
    await advance(0);

    expect(getParticipant).toHaveBeenCalledWith('evt-1', 'reg-a');
    expect(read().find(a)?.display_name).toBe('Name reg-a');
    expect(read().isLookingUp(a)).toBe(false);
  });

  it('asks once for a person with several scans', async () => {
    refreshParticipants.mockResolvedValue([]);
    getParticipant.mockRejectedValue(new Error('Network request failed'));

    await render({ scans: [scan('a2', 'reg-a', '2026-12-28T10:05:00Z'), scan('a1', 'reg-a')] });
    await advance(0);

    expect(getParticipant).toHaveBeenCalledTimes(1);
  });

  it('tries three times, a few seconds apart, then stops', async () => {
    const a = scan('a');
    mockApp.state = { participants: [person('reg-a')] };
    refreshParticipants.mockResolvedValue([person('reg-a')]);

    await render({ scans: [a] });
    await advance(0);
    expect(refreshParticipants).toHaveBeenCalledTimes(1);

    await advance(2_999);
    expect(refreshParticipants).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refreshParticipants).toHaveBeenCalledTimes(2);
    await advance(3_000);
    expect(refreshParticipants).toHaveBeenCalledTimes(3);
    expect(read().isLookingUp(a)).toBe(false);

    await advance(60_000);
    expect(refreshParticipants).toHaveBeenCalledTimes(3);
    // The person is still shown; only "first or repeat" stays unanswered.
    expect(read().find(a)?.display_name).toBe('Name reg-a');
  });

  it('stops asking for people one by one once Attend refuses the role', async () => {
    refreshParticipants.mockResolvedValue([]);
    getParticipant.mockRejectedValue(new ApiError('Forbidden', 403));

    await render({ scans: [scan('a'), scan('b'), scan('c')] });
    await advance(0);

    expect(getParticipant).toHaveBeenCalledTimes(1);
  });

  it('fetches nothing while the monitor is not active', async () => {
    mockApp.state = { participants: [person('reg-a')] };
    const view = await render({ scans: [scan('a')], active: false });
    await advance(10_000);
    expect(refreshParticipants).not.toHaveBeenCalled();
    expect(read().isLookingUp(scan('a'))).toBe(false);

    refreshParticipants.mockResolvedValue([person('reg-a')]);
    await view.update({ scans: [scan('a')], active: true });
    await advance(0);
    expect(refreshParticipants).toHaveBeenCalledTimes(1);
  });

  it('does not show a person fetched for another event', async () => {
    const a = scan('a');
    refreshParticipants.mockResolvedValue([]);
    getParticipant.mockResolvedValue(person('reg-a', a.scannedAt));
    const view = await render({ scans: [a] });
    await advance(0);
    expect(read().find(a)).toBeDefined();

    getParticipant.mockReturnValue(new Promise(() => {}));
    await view.update({ eventId: 'evt-2', scans: [a] });

    expect(read().find(a)).toBeUndefined();
  });
});
