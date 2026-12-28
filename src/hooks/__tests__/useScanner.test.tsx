import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mockApp = {
  state: { currentEvent: { id: 'evt-1' }, participants: [] },
  confirmParticipant: jest.fn(),
};
jest.mock('../../context/AppContext', () => ({ useApp: () => mockApp }));
jest.mock('../../services/api', () => ({
  api: { getScanContexts: jest.fn(), createNfcScan: jest.fn(), createScan: jest.fn() },
}));
jest.mock('../../services/checkinCodes', () => ({
  checkinCodes: { cached: jest.fn(), refresh: jest.fn() },
}));
jest.mock('../../services/nfc', () => ({ nfcService: { readTags: jest.fn() } }));
jest.mock('../../services/offlineScans', () => ({
  offlineScans: { flush: jest.fn(), findWaiting: jest.fn(), enqueue: jest.fn() },
}));
jest.mock('../../services/sync', () => ({
  syncService: {
    getCacheGeneration: () => 0,
    getCachedScanContexts: jest.fn(async () => []),
    cacheScanContexts: jest.fn(),
    getCachedScans: jest.fn(async () => []),
  },
}));

import { api } from '../../services/api';
import { checkinCodes } from '../../services/checkinCodes';
import { nfcService, type NFCReadResult, type NFCTagHandler } from '../../services/nfc';
import { useScanner } from '../useScanner';

const createNfcScan = jest.mocked(api.createNfcScan);
const contexts = [
  { id: 'in', name: 'Entrance', checks_in: true, is_airport: false },
  { id: 'out', name: 'Exit', checks_in: false, is_airport: false },
];

let scanner: ReturnType<typeof useScanner>;
let root: renderer.ReactTestRenderer;
let onTag: NFCTagHandler;
let signal: AbortSignal;
let endSession: () => void;
const show = jest.fn(async (_message: string) => {});

const capture = (value: typeof scanner) => { scanner = value; };

function Probe() {
  capture(useScanner());
  return null;
}

async function tap(read: NFCReadResult) {
  let isNew = false;
  await act(async () => { isNew = await onTag(read, show); });
  return isNew;
}
const badge = (token: string): NFCReadResult => (
  { success: true, type: 'external', payload: token, tagId: `tag-${token}` }
);
const unreadable = (tagId?: string): NFCReadResult => ({ success: false, error: 'No NDEF data on tag', tagId });

beforeEach(async () => {
  jest.clearAllMocks();
  mockApp.confirmParticipant.mockResolvedValue(undefined);
  jest.mocked(api.getScanContexts).mockResolvedValue(contexts);
  jest.mocked(checkinCodes.cached).mockResolvedValue(null);
  jest.mocked(checkinCodes.refresh).mockRejectedValue(new Error('offline'));
  createNfcScan.mockImplementation(async (_event, token) => ({
    outcome: 'scanned',
    participant: { participant_event_id: token, display_name: `Attendee ${token}` },
  }) as never);
  jest.mocked(nfcService.readTags).mockImplementation((handler, abort) => {
    onTag = handler;
    signal = abort;
    return new Promise(resolve => {
      endSession = resolve;
      abort.addEventListener('abort', () => resolve());
    });
  });
  await act(async () => { root = renderer.create(<Probe />); });
  await act(async () => scanner.selectContext('in'));
  await act(async () => { void scanner.startNFCScanning(); });
});

afterEach(async () => { await act(async () => root.unmount()); });

it('scans a queue of badges from one tap of NFC', async () => {
  expect(scanner.isNfcActive).toBe(true);
  expect(await tap(badge('a'))).toBe(true);
  expect(await tap(badge('b'))).toBe(true);

  expect(createNfcScan.mock.calls.map(([, token]) => token)).toEqual(['a', 'b']);
  expect(nfcService.readTags).toHaveBeenCalledTimes(1);
  expect(scanner.lastScan).toMatchObject({ outcome: 'scanned', source: 'nfc' });
  expect(show).toHaveBeenLastCalledWith('Attendee b\n✓ Scanned');

  await act(async () => endSession());
  expect(scanner.isNfcActive).toBe(false);
});

it('counts a badge left against the phone once', async () => {
  await tap(badge('a'));
  show.mockClear();
  expect(await tap(badge('a'))).toBe(false);
  expect(await tap(unreadable('tag-a'))).toBe(false);
  expect(await tap(unreadable())).toBe(false);
  expect(createNfcScan).toHaveBeenCalledTimes(1);
  expect(scanner.lastScan?.outcome).toBe('scanned');
  expect(show).not.toHaveBeenCalled();
});

it('fails a blank badge only once it has been held still', async () => {
  await tap(unreadable('blank'));
  await tap(unreadable('blank'));
  expect(scanner.lastScan).toBeNull();
  await tap(unreadable('blank'));
  expect(scanner.lastScan?.outcome).toBe('not_scanned');
});

it('uses the context chosen since the session opened', async () => {
  await act(async () => scanner.selectContext('out'));
  await tap(badge('a'));
  expect(createNfcScan).toHaveBeenCalledWith('evt-1', 'a', expect.objectContaining({ scanContextId: 'out' }));
});

it('asks for the badge again when another scan was still being sent', async () => {
  let finish!: (value: never) => void;
  createNfcScan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let first!: Promise<boolean>;
  await act(async () => { first = onTag(badge('a'), show); });

  expect(await tap(badge('b'))).toBe(false);
  expect(show).toHaveBeenLastCalledWith('Tap that badge again');
  await act(async () => {
    finish({ outcome: 'scanned', participant: { participant_event_id: 'a' } } as never);
    await first;
  });
  expect(await tap(badge('b'))).toBe(true);
});

it('closes the session when the screen goes away', async () => {
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
});
