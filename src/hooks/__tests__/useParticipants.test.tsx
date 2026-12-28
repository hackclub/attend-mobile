import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let mockEvent: { id: string } | null;
let mockRoster: { full_name: string; display_name: string; email: string }[];

jest.mock('../../context/AppContext', () => ({
  useAppActions: () => ({ refreshParticipants: jest.fn(), updateParticipant: jest.fn() }),
  useCurrentEvent: () => mockEvent,
  useParticipantList: () => mockRoster,
}));
jest.mock('../../services/api', () => ({
  api: { searchParticipants: jest.fn() },
}));
jest.mock('../../services/eventAccess', () => ({
  canViewParticipantRecords: () => true,
}));
jest.mock('../../services/participantStatus', () => ({
  activeParticipants: (participants: unknown[]) => participants,
}));

import { api } from '../../services/api';
import { SEARCH_DEBOUNCE_MS, useParticipants } from '../useParticipants';
import type { Participant } from '../../types';

type Hook = ReturnType<typeof useParticipants>;

const person = (name: string) =>
  ({ full_name: name, display_name: name, email: `${name}@example.com` }) as Participant;

let hook: Hook;
let tree: renderer.ReactTestRenderer;
// One entry per request sent, so a test can answer them in any order.
let requests: {
  eventId: string;
  query: string;
  signal: AbortSignal;
  answer: (results: Participant[]) => void;
  fail: () => void;
}[];

function Probe({ onRender }: { onRender: (value: Hook) => void }) {
  onRender(useParticipants());
  return null;
}

const probe = () => <Probe onRender={value => { hook = value; }} />;

const render = () => act(async () => { tree.update(probe()); });
const type = (text: string) => act(async () => hook.searchSoon(text));
const pause = (ms = SEARCH_DEBOUNCE_MS) => act(async () => { jest.advanceTimersByTime(ms); });

beforeEach(async () => {
  jest.useFakeTimers();
  mockEvent = { id: 'event-a' };
  mockRoster = [];
  requests = [];
  jest.mocked(api.searchParticipants).mockImplementation(
    (eventId, query, signal) => new Promise((resolve, reject) => {
      requests.push({ eventId, query, signal: signal!, answer: resolve, fail: () => reject(new Error('offline')) });
    })
  );
  await act(async () => { tree = renderer.create(probe()); });
});

afterEach(async () => {
  await act(async () => tree.unmount());
  jest.useRealTimers();
});

describe('searching as someone types', () => {
  it('asks once, for what was typed last, when typing pauses', async () => {
    await type('al');
    await pause(SEARCH_DEBOUNCE_MS - 1);
    await type('ali');
    await pause(SEARCH_DEBOUNCE_MS - 1);
    expect(requests).toHaveLength(0);

    await pause(1);
    expect(requests.map(request => request.query)).toEqual(['ali']);
    expect(hook.isSearching).toBe(true);

    await act(async () => requests[0].answer([person('alice')]));
    expect(hook.searchResults).toEqual([person('alice')]);
    expect(hook.isSearching).toBe(false);
  });

  it('drops the answer to an older query as soon as typing goes on', async () => {
    await type('alice');
    await pause();
    await type('alicia');

    expect(requests[0].signal.aborted).toBe(true);
    await act(async () => requests[0].answer([person('alice')]));
    expect(hook.searchResults).toBeNull();

    await pause();
    await act(async () => requests[1].answer([person('alicia')]));
    expect(hook.searchResults).toEqual([person('alicia')]);
  });

  it('asks nothing for a single character, and keeps what is listed', async () => {
    await type('al');
    await pause();
    await act(async () => requests[0].answer([person('alice')]));

    await type('a');
    await pause();

    expect(requests).toHaveLength(1);
    expect(hook.searchResults).toEqual([person('alice')]);
    expect(hook.isSearching).toBe(false);
  });

  it('does not send a query typed for one event after switching to another', async () => {
    await type('alice');
    mockEvent = { id: 'event-b' };
    await render();
    await pause();

    expect(requests).toHaveLength(0);
    expect(hook.searchResults).toBeNull();
  });

  it('does not list one event\'s answer under another', async () => {
    await type('alice');
    await pause();
    mockEvent = { id: 'event-b' };
    await render();

    expect(requests[0].signal.aborted).toBe(true);
    await act(async () => requests[0].answer([person('alice')]));
    expect(hook.searchResults).toBeNull();
  });

  it('falls back to the roster that is current when the request fails', async () => {
    await type('ali');
    mockRoster = [person('alice'), person('bob')];
    await render();
    await pause();
    await act(async () => requests[0].fail());

    expect(hook.searchResults).toEqual([person('alice')]);
  });

  it('sends nothing after the search is cleared', async () => {
    await type('alice');
    await act(async () => hook.clearSearch());
    await pause();

    expect(requests).toHaveLength(0);
  });

  it('sends nothing, and stops listening, once the screen is gone', async () => {
    await type('alice');
    await pause();
    await type('alicia');
    await act(async () => tree.unmount());
    await pause();

    expect(requests).toHaveLength(1);
    expect(requests[0].signal.aborted).toBe(true);
    await act(async () => { tree = renderer.create(probe()); });
  });
});
