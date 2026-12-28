import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { NetInfoState } from '@react-native-community/netinfo';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let netListener: ((state: NetInfoState) => void) | null = null;

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn((listener: (state: NetInfoState) => void) => {
      netListener = listener;
      return () => {
        netListener = null;
      };
    }),
  },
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
  return { api: { getScans: jest.fn() }, ApiError };
});

import { api, ApiError } from '../../services/api';
import { useReaderFeed } from '../useReaderFeed';
import type { RemoteScan, ScansSyncPage } from '../../types';

const getScans = jest.mocked(api.getScans);

type Feed = ReturnType<typeof useReaderFeed>;
interface Props {
  eventId?: string | null;
  scanContextId?: string | null;
  active?: boolean;
}

let read: () => Feed;

async function render(props: Props = {}) {
  let current: Feed | undefined;
  function Probe({ eventId = 'evt-1', scanContextId = null, active = true }: Props) {
    current = useReaderFeed({ eventId, scanContextId, active });
    return null;
  }
  read = () => current as Feed;
  let root!: renderer.ReactTestRenderer;
  await act(async () => {
    root = renderer.create(<Probe {...props} />);
  });
  return {
    update: (next: Props) => act(async () => root.update(<Probe {...next} />)),
    unmount: () => act(async () => root.unmount()),
  };
}

/** Lets time pass, and whatever the requests in it resolve to settle. */
async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

function scan(id: string, minute: number, reader: string | null = 'door-1'): RemoteScan {
  const at = `2026-12-28T10:${String(minute).padStart(2, '0')}:00Z`;
  return {
    id,
    participant_id: `person-${id}`,
    participant_event_id: `reg-${id}`,
    scanned_at: at,
    created_at: at,
    client_scan_id: reader ? `pm3:${reader}:${id}` : null,
    source: 'nfc',
    scan_context: { id: 'ctx-1', name: 'Doors', checks_in: true, is_airport: false },
  };
}

function page(scans: RemoteScan[], cursor: string, hasMore = false): ScansSyncPage {
  return { scans, synced_at: cursor, has_more: hasMore };
}

function online(isConnected: boolean) {
  act(() => netListener?.({ isConnected } as NetInfoState));
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-28T10:30:00Z'));
  getScans.mockReset();
  netListener = null;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useReaderFeed', () => {
  it('opens with the latest scans, keeping only the ones readers made', async () => {
    getScans.mockResolvedValue(page([], 'c1'));
    getScans.mockResolvedValueOnce(page([scan('b', 2), scan('phone', 3, null), scan('a', 1)], 'c1'));

    await render();

    expect(getScans).toHaveBeenCalledTimes(1);
    expect(getScans.mock.calls[0].slice(0, 2)).toEqual(['evt-1', undefined]);
    expect(read().scans.map(item => item.id)).toEqual(['b', 'a']);
    expect(read().status.lastSuccessAt).toBe(Date.now());
    expect(read().status.consecutiveFailures).toBe(0);
  });

  it('asks again every two seconds from where the last answer stopped', async () => {
    getScans
      .mockResolvedValueOnce(page([scan('a', 1)], 'c1'))
      .mockResolvedValueOnce(page([scan('b', 2)], 'c2'))
      .mockResolvedValue(page([], 'c3'));
    await render();

    await advance(1_999);
    expect(getScans).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(getScans).toHaveBeenCalledTimes(2);
    expect(getScans.mock.calls[1][1]).toBe('c1');
    expect(read().scans.map(item => item.id)).toEqual(['b', 'a']);

    await advance(2_000);
    expect(getScans.mock.calls[2][1]).toBe('c2');
    // A poll that brings nothing new leaves the list as it was.
    const before = read().scans;
    await advance(2_000);
    expect(read().scans).toBe(before);
  });

  it('asks for one scan point when one is chosen', async () => {
    getScans.mockResolvedValue(page([], 'c1'));

    await render({ scanContextId: 'ctx-9' });

    expect(getScans.mock.calls[0][2]).toMatchObject({ scanContextId: 'ctx-9' });
  });

  it('fetches the rest at once when a page says more are waiting', async () => {
    getScans
      .mockResolvedValueOnce(page([], 'c1'))
      .mockResolvedValueOnce(page([scan('a', 1)], 'c2', true))
      .mockResolvedValue(page([scan('b', 2)], 'c3'));
    await render();

    await advance(2_000);
    await advance(1);

    expect(getScans).toHaveBeenCalledTimes(3);
    expect(getScans.mock.calls[2][1]).toBe('c2');
    expect(read().scans.map(item => item.id)).toEqual(['b', 'a']);
  });

  it('does not spin when a page claims more but the cursor has not moved', async () => {
    getScans.mockResolvedValueOnce(page([], 'c1')).mockResolvedValue(page([], 'c1', true));
    await render();

    await advance(2_000);
    await advance(1_000);

    expect(getScans).toHaveBeenCalledTimes(2);
  });

  it('backs off while requests fail, then returns to two seconds', async () => {
    getScans
      .mockResolvedValueOnce(page([scan('a', 1)], 'c1'))
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockResolvedValue(page([], 'c2'));
    await render();
    const firstSuccess = read().status.lastSuccessAt;

    await advance(2_000); // second request fails
    expect(read().status.consecutiveFailures).toBe(1);
    expect(read().status.lastSuccessAt).toBe(firstSuccess);
    expect(read().scans.map(item => item.id)).toEqual(['a']);

    await advance(3_999);
    expect(getScans).toHaveBeenCalledTimes(2);
    await advance(1); // third request, 4 s later, fails
    expect(getScans).toHaveBeenCalledTimes(3);
    expect(read().status.consecutiveFailures).toBe(2);

    await advance(7_999);
    expect(getScans).toHaveBeenCalledTimes(3);
    await advance(1); // fourth request, 8 s later, succeeds
    expect(getScans).toHaveBeenCalledTimes(4);
    // The cursor never moved while requests failed.
    expect(getScans.mock.calls[3][1]).toBe('c1');
    expect(read().status.consecutiveFailures).toBe(0);

    await advance(2_000);
    expect(getScans).toHaveBeenCalledTimes(5);
  });

  it('reports a role that may not list scans', async () => {
    getScans.mockRejectedValue(new ApiError('Forbidden', 403));

    await render();

    expect(read().status.forbidden).toBe(true);
    expect(read().status.lastSuccessAt).toBeNull();
  });

  it('stops asking when the screen loses focus and resumes from the same place', async () => {
    getScans.mockResolvedValueOnce(page([scan('a', 1)], 'c1')).mockResolvedValue(page([], 'c2'));
    const view = await render();

    await view.update({ active: false });
    await advance(60_000);
    expect(getScans).toHaveBeenCalledTimes(1);
    expect(read().scans.map(item => item.id)).toEqual(['a']);

    await view.update({ active: true });
    expect(getScans).toHaveBeenCalledTimes(2);
    expect(getScans.mock.calls[1][1]).toBe('c1');
  });

  it('abandons a request still in the air when the screen loses focus', async () => {
    let signal: AbortSignal | undefined;
    getScans.mockImplementationOnce((_event, _since, options) => {
      signal = options?.signal;
      return new Promise(() => {});
    });
    const view = await render();

    await view.update({ active: false });

    expect(signal?.aborted).toBe(true);
  });

  it('starts from the latest scans again after a long pause', async () => {
    getScans.mockResolvedValueOnce(page([scan('a', 1)], 'c1')).mockResolvedValue(page([scan('z', 9)], 'c9'));
    const view = await render();

    await view.update({ active: false });
    await advance(10 * 60 * 1000);
    await view.update({ active: true });

    expect(getScans.mock.calls[1][1]).toBeUndefined();
    // What was already on screen stays, with the new scans added.
    expect(read().scans.map(item => item.id)).toEqual(['z', 'a']);
  });

  it('stops for good when the screen goes away', async () => {
    getScans.mockResolvedValue(page([], 'c1'));
    const view = await render();

    await view.unmount();
    await advance(60_000);

    expect(getScans).toHaveBeenCalledTimes(1);
  });

  it('does not ask at all until it is active', async () => {
    await render({ active: false });
    await advance(10_000);

    expect(getScans).not.toHaveBeenCalled();
    expect(read().scans).toEqual([]);
  });

  it('starts a new feed when the scan point changes', async () => {
    getScans
      .mockResolvedValueOnce(page([scan('a', 1)], 'c1'))
      .mockResolvedValue(page([scan('lunch', 5)], 'd1'));
    const view = await render();
    expect(read().scans.map(item => item.id)).toEqual(['a']);

    await view.update({ scanContextId: 'ctx-lunch' });

    expect(getScans.mock.calls[1].slice(0, 2)).toEqual(['evt-1', undefined]);
    expect(getScans.mock.calls[1][2]).toMatchObject({ scanContextId: 'ctx-lunch' });
    expect(read().scans.map(item => item.id)).toEqual(['lunch']);
  });

  it('never shows the previous scan point’s scans under the new one', async () => {
    getScans.mockResolvedValueOnce(page([scan('a', 1)], 'c1')).mockReturnValue(new Promise(() => {}));
    const view = await render();
    const seen: string[][] = [];
    const original = read().scans;

    await view.update({ scanContextId: 'ctx-lunch' });
    seen.push(read().scans.map(item => item.id));

    expect(original.map(item => item.id)).toEqual(['a']);
    expect(seen).toEqual([[]]);
    expect(read().status.lastSuccessAt).toBeNull();
  });

  it('follows the device’s connection, and asks at once when it comes back', async () => {
    getScans
      .mockResolvedValueOnce(page([], 'c1'))
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockResolvedValue(page([scan('a', 1)], 'c2'));
    await render();
    expect(read().status.isConnected).toBeNull();

    online(false);
    expect(read().status.isConnected).toBe(false);
    await advance(2_000); // fails
    await advance(4_000); // fails; the next try is 8 s away
    expect(getScans).toHaveBeenCalledTimes(3);

    online(true);
    await advance(0);

    expect(read().status.isConnected).toBe(true);
    expect(getScans).toHaveBeenCalledTimes(4);
    expect(read().scans.map(item => item.id)).toEqual(['a']);
  });

  it('asks again on request, without waiting out a backed-off retry', async () => {
    getScans
      .mockRejectedValueOnce(new Error('Network request failed'))
      .mockResolvedValue(page([], 'c1'));
    await render();
    expect(getScans).toHaveBeenCalledTimes(1);

    act(() => read().retry());
    await advance(0);

    expect(getScans).toHaveBeenCalledTimes(2);
    expect(read().status.consecutiveFailures).toBe(0);
  });
});
