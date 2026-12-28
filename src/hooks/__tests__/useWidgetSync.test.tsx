import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useApp } from '../../context/AppContext';
import { useEventAccess } from '../useEventAccess';
import { syncService } from '../../services/sync';
import { widgetSync } from '../../services/widgets';
import { useWidgetSync, WidgetSync } from '../useWidgetSync';
import type { AppState, Event, Participant, User } from '../../types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mockAppStateListeners: ((next: string) => void)[] = [];
const mockRemoveAppStateListener = jest.fn();

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: jest.fn((_type: string, listener: (next: string) => void) => {
      mockAppStateListeners.push(listener);
      return { remove: mockRemoveAppStateListener };
    }),
  },
}));

jest.mock('../../../modules/attend-widgets/src', () => ({
  setWidgetData: jest.fn().mockResolvedValue(true),
  getWidgetData: jest.fn().mockResolvedValue(null),
  clearWidgetData: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../context/AppContext', () => ({
  useApp: jest.fn(),
}));

jest.mock('../useEventAccess', () => ({
  useEventAccess: jest.fn(),
}));

jest.mock('../../services/sync', () => ({
  syncService: { getParticipantsSyncedAt: jest.fn() },
}));

jest.mock('../../services/widgets', () => {
  const actual = jest.requireActual('../../services/widgets');
  return {
    ...actual,
    widgetSync: {
      startSession: jest.fn(),
      endSession: jest.fn().mockResolvedValue(undefined),
      setCheckIn: jest.fn(),
      setTickets: jest.fn(),
      flush: jest.fn().mockResolvedValue(undefined),
    },
  };
});

function participant(id: string, checkedIn = false): Participant {
  return {
    participant_event_id: id,
    first_name: `First-${id}`,
    status: 'complete',
    checked_in_at: checkedIn ? '2027-03-14T09:00:00Z' : null,
    scans_by_context: [],
  } as unknown as Participant;
}

const STAFF = { id: 'user-1', is_organizer: true, is_participant: false } as unknown as User;
const ATTENDEE = { id: 'user-2', is_organizer: false, is_participant: true } as unknown as User;
const EVENT = { id: 'event-1', name: 'Assemble', slug: 'assemble' } as Event;
const OTHER_EVENT = { id: 'event-2', name: 'Epoch', slug: 'epoch' } as Event;

function appState(overrides: {
  isLoading?: boolean;
  user?: User | null;
  currentEvent?: Event | null;
  participants?: Participant[];
} = {}): AppState {
  const user = overrides.user === undefined ? STAFF : overrides.user;
  return {
    auth: {
      isAuthenticated: !!user,
      isLoading: overrides.isLoading ?? false,
      user,
      token: user ? 'token' : null,
    },
    sync: {
      lastSyncAt: null,
      pendingScans: 0,
      isSyncing: false,
      isOnline: true,
    },
    currentEvent: overrides.currentEvent ?? null,
    events: [],
    participants: overrides.participants ?? [],
  } as unknown as AppState;
}

function Probe() {
  useWidgetSync();
  return null;
}

async function render(state: AppState, canViewParticipantRecords = true) {
  jest.mocked(useApp).mockReturnValue({ state } as unknown as ReturnType<typeof useApp>);
  jest.mocked(useEventAccess).mockReturnValue(
    { canViewParticipantRecords } as unknown as ReturnType<typeof useEventAccess>
  );

  let tree: renderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = renderer.create(<Probe />);
  });

  return {
    async update(next: AppState, canView = true) {
      jest.mocked(useApp).mockReturnValue({ state: next } as unknown as ReturnType<typeof useApp>);
      jest.mocked(useEventAccess).mockReturnValue(
        { canViewParticipantRecords: canView } as unknown as ReturnType<typeof useEventAccess>
      );
      await act(async () => {
        tree?.update(<Probe />);
      });
    },
    async unmount() {
      await act(async () => {
        tree?.unmount();
      });
    },
  };
}

// When Attend last answered with each event's roster.
const SYNCED_AT: Record<string, string> = {
  'event-1': '2027-03-14T09:30:00.123456Z',
  'event-2': '2027-03-01T18:00:00.000000Z',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAppStateListeners.length = 0;
  jest.mocked(syncService.getParticipantsSyncedAt).mockImplementation(
    async (eventId: string) => SYNCED_AT[eventId] ?? null
  );
});

// The app as it starts: signed in, no event picked, nobody on the roster.
// The roster in state when an event is picked is never that event's own, so
// a test that wants counts has to let the event's roster arrive after it.
async function renderWithEvent(event: Event, roster: Participant[]) {
  const before: Participant[] = [];
  const view = await render(appState({ participants: before }));
  await view.update(appState({ currentEvent: event, participants: before }));
  await view.update(appState({ currentEvent: event, participants: roster }));
  return view;
}

describe('useWidgetSync', () => {
  it('leaves the widgets alone while a saved session is being restored', async () => {
    await render(appState({ isLoading: true, user: null }));

    expect(widgetSync.startSession).not.toHaveBeenCalled();
    expect(widgetSync.endSession).not.toHaveBeenCalled();
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();
    expect(widgetSync.setTickets).not.toHaveBeenCalled();
  });

  it('clears the widgets when nobody is signed in', async () => {
    await render(appState({ user: null }));

    expect(widgetSync.endSession).toHaveBeenCalledTimes(1);
    expect(widgetSync.startSession).not.toHaveBeenCalled();
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();
    expect(widgetSync.setTickets).not.toHaveBeenCalled();
  });

  it('starts a session before sending anything, and asks staff to pick an event', async () => {
    await render(appState());

    expect(widgetSync.startSession).toHaveBeenCalledWith('user-1');
    expect(widgetSync.setCheckIn).toHaveBeenCalledTimes(1);
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith({ message: 'Open Attend to pick an event' });
    expect(jest.mocked(widgetSync.startSession).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(widgetSync.setCheckIn).mock.invocationCallOrder[0]
    );
    expect(widgetSync.endSession).not.toHaveBeenCalled();
    // No counts, so nothing to date.
    expect(syncService.getParticipantsSyncedAt).not.toHaveBeenCalled();
  });

  it('sends only the event name and totals, with when that roster last came from Attend', async () => {
    const restoring: Participant[] = [];
    const view = await render(appState({ isLoading: true, user: null, participants: restoring }));

    // The session comes back with its event, but the roster follows.
    await view.update(appState({ currentEvent: EVENT, participants: restoring }));
    expect(widgetSync.startSession).toHaveBeenCalledWith('user-1');
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();

    await view.update(
      appState({
        currentEvent: EVENT,
        participants: [participant('a', true), participant('b'), participant('c')],
      })
    );
    expect(syncService.getParticipantsSyncedAt).toHaveBeenCalledWith('event-1');
    expect(widgetSync.setCheckIn).toHaveBeenCalledTimes(1);
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith(
      { eventName: 'Assemble', checkedIn: 1, total: 3 },
      { eventId: 'event-1', rosterSyncedAt: '2027-03-14T09:30:00.123456Z' }
    );
    expect(JSON.stringify(jest.mocked(widgetSync.setCheckIn).mock.calls)).not.toContain('First-');
  });

  it('does not count the previous roster under a newly selected event', async () => {
    const first = [participant('a', true), participant('b')];
    const view = await renderWithEvent(EVENT, first);
    expect(widgetSync.setCheckIn).toHaveBeenLastCalledWith(
      { eventName: 'Assemble', checkedIn: 1, total: 2 },
      { eventId: 'event-1', rosterSyncedAt: SYNCED_AT['event-1'] }
    );
    jest.mocked(widgetSync.setCheckIn).mockClear();

    // The app empties the roster in the same update that changes the event.
    // That is not the new event having nobody.
    const emptied: Participant[] = [];
    await view.update(appState({ currentEvent: OTHER_EVENT, participants: emptied }));
    await view.update(appState({ currentEvent: OTHER_EVENT, participants: emptied }));
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();

    await view.update(
      appState({ currentEvent: OTHER_EVENT, participants: [participant('x'), participant('y'), participant('z')] })
    );
    expect(widgetSync.setCheckIn).toHaveBeenCalledTimes(1);
    // Dated by its own roster's sync, not the previous event's.
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith(
      { eventName: 'Epoch', checkedIn: 0, total: 3 },
      { eventId: 'event-2', rosterSyncedAt: SYNCED_AT['event-2'] }
    );
  });

  it('says an event has nobody only once its own empty roster has arrived', async () => {
    const before: Participant[] = [];
    const view = await render(appState({ participants: before }));
    jest.mocked(widgetSync.setCheckIn).mockClear();

    await view.update(appState({ currentEvent: EVENT, participants: before }));
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();

    // The event's own roster, with nobody on it.
    await view.update(appState({ currentEvent: EVENT, participants: [] }));
    expect(widgetSync.setCheckIn).toHaveBeenCalledTimes(1);
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith({
      eventName: 'Assemble',
      message: 'No participants yet',
    });
    expect(syncService.getParticipantsSyncedAt).not.toHaveBeenCalled();
  });

  it('sends each confirmed scan with the roster’s sync time read afresh', async () => {
    const view = await renderWithEvent(EVENT, [participant('a'), participant('b')]);
    jest.mocked(widgetSync.setCheckIn).mockClear();
    jest.mocked(syncService.getParticipantsSyncedAt).mockResolvedValue('2027-03-14T10:00:00.000000Z');

    await view.update(
      appState({ currentEvent: EVENT, participants: [participant('a', true), participant('b')] })
    );
    expect(widgetSync.setCheckIn).toHaveBeenCalledTimes(1);
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith(
      { eventName: 'Assemble', checkedIn: 1, total: 2 },
      { eventId: 'event-1', rosterSyncedAt: '2027-03-14T10:00:00.000000Z' }
    );
  });

  it('drops a sync time that arrives after the event has changed', async () => {
    let answer: ((value: string | null) => void) | undefined;
    jest.mocked(syncService.getParticipantsSyncedAt).mockImplementationOnce(
      () => new Promise<string | null>(resolve => { answer = resolve; })
    );
    const view = await renderWithEvent(EVENT, [participant('a', true)]);
    expect(answer).toBeDefined();
    jest.mocked(widgetSync.setCheckIn).mockClear();

    await view.update(appState({ currentEvent: OTHER_EVENT, participants: [] }));
    await act(async () => {
      answer?.(SYNCED_AT['event-1']);
    });

    // Event A's numbers are not sent now that event B is the one selected.
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();
  });

  it('sends the counts undated when the sync time cannot be read', async () => {
    jest.mocked(syncService.getParticipantsSyncedAt).mockRejectedValue(new Error('storage unavailable'));
    await renderWithEvent(EVENT, [participant('a', true)]);

    // The writer shows no counts without a time: see its own tests.
    expect(widgetSync.setCheckIn).toHaveBeenLastCalledWith(
      { eventName: 'Assemble', checkedIn: 1, total: 1 },
      { eventId: 'event-1', rosterSyncedAt: null }
    );
  });

  it('sends no counts when the role does not include the roster', async () => {
    await render(appState({ currentEvent: EVENT, participants: [participant('a', true)] }), false);

    expect(widgetSync.setCheckIn).toHaveBeenCalledWith({
      eventName: 'Assemble',
      message: 'Your role doesn’t include check-in counts',
    });
    expect(syncService.getParticipantsSyncedAt).not.toHaveBeenCalled();
  });

  it('tells a participant the check-in widget is for staff and leaves their tickets alone', async () => {
    await render(appState({ user: ATTENDEE }));

    expect(widgetSync.startSession).toHaveBeenCalledWith('user-2');
    expect(widgetSync.setCheckIn).toHaveBeenCalledWith({ message: 'Check-in is for event staff' });
    // Their tickets come from the tickets screen.
    expect(widgetSync.setTickets).not.toHaveBeenCalled();
  });

  it('tells the ticket widget there is nothing to show for staff with no registration', async () => {
    await render(appState());

    expect(widgetSync.setTickets).toHaveBeenCalledTimes(1);
    // Under their own id: a list for anyone else is ignored.
    expect(widgetSync.setTickets).toHaveBeenCalledWith([], 'user-1');
  });

  it('clears the widgets on sign-out and sends nothing after it', async () => {
    const view = await renderWithEvent(EVENT, [participant('a', true)]);
    expect(widgetSync.endSession).not.toHaveBeenCalled();
    expect(widgetSync.setCheckIn).toHaveBeenCalled();
    jest.mocked(widgetSync.setCheckIn).mockClear();
    jest.mocked(widgetSync.setTickets).mockClear();

    // CLEAR_AUTH: no user, no event, no roster.
    await view.update(appState({ user: null }));

    expect(widgetSync.endSession).toHaveBeenCalledTimes(1);
    expect(widgetSync.setCheckIn).not.toHaveBeenCalled();
    expect(widgetSync.setTickets).not.toHaveBeenCalled();
  });

  it('writes what is waiting when the app leaves the foreground', async () => {
    const view = await render(appState());
    expect(mockAppStateListeners).toHaveLength(1);

    mockAppStateListeners[0]('active');
    expect(widgetSync.flush).not.toHaveBeenCalled();

    mockAppStateListeners[0]('inactive');
    mockAppStateListeners[0]('background');
    expect(widgetSync.flush).toHaveBeenCalledTimes(2);

    await view.unmount();
    expect(mockRemoveAppStateListener).toHaveBeenCalledTimes(1);
  });
});

describe('WidgetSync', () => {
  it('runs the hook and renders nothing', async () => {
    jest.mocked(useApp).mockReturnValue(
      { state: appState() } as unknown as ReturnType<typeof useApp>
    );
    jest.mocked(useEventAccess).mockReturnValue(
      { canViewParticipantRecords: true } as unknown as ReturnType<typeof useEventAccess>
    );

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(<WidgetSync />);
    });

    expect(tree?.toJSON()).toBeNull();
    expect(widgetSync.startSession).toHaveBeenCalledWith('user-1');
  });
});
