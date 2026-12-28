import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { AppState } from 'react-native';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('react-native', () => ({
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock('../../services/api', () => ({
  api: { onSessionExpired: jest.fn(() => jest.fn()) },
}));
jest.mock('../../services/auth', () => ({
  authService: {
    restoreSession: jest.fn().mockResolvedValue({ success: false }),
    authenticate: jest.fn().mockResolvedValue({ success: true, user: { id: 'user-1' } }),
    getToken: jest.fn().mockResolvedValue('token'),
    logout: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../../services/sync', () => ({
  syncService: {
    subscribe: jest.fn(() => jest.fn()),
    getStatus: jest.fn(() => new Promise(() => {})),
    clear: jest.fn().mockResolvedValue(undefined),
    getCurrentEvent: jest.fn().mockResolvedValue(null),
    getCachedEvents: jest.fn().mockResolvedValue([]),
    getCachedParticipants: jest.fn().mockResolvedValue([]),
    refreshParticipants: jest.fn().mockResolvedValue([]),
  },
}));
jest.mock('../../services/notifications', () => ({
  notificationService: {
    registerTokenWithServer: jest.fn().mockResolvedValue(true),
    signOut: jest.fn(),
    stopRegistering: jest.fn(),
  },
}));
jest.mock('../../services/liveActivity', () => ({
  liveActivityService: { isRunning: () => false },
}));
jest.mock('../../services/eventAccess', () => ({
  forbiddenParticipants: { hydrate: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/headshotCache', () => ({
  clearHeadshotCache: jest.fn().mockResolvedValue(undefined),
  prefetchHeadshots: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/offlineScans', () => ({
  offlineScans: { setUser: jest.fn(), flush: jest.fn(), onSent: jest.fn(() => jest.fn()) },
}));

import { api } from '../../services/api';
import { authService } from '../../services/auth';
import { notificationService } from '../../services/notifications';
import { syncService } from '../../services/sync';
import { AppProvider, useApp, useAppActions, useCurrentEvent, useSyncState } from '../AppContext';
import type { Event, Participant, User } from '../../types';

type SyncStatus = import('../../services/sync').SyncStatus;

let app: ReturnType<typeof useApp>;
let tree: renderer.ReactTestRenderer;
// Every state the whole-app hook was rendered with, in order.
let renders: ReturnType<typeof useApp>['state'][];
let eventRenders: number;
let syncRenders: number;
let actionsSeen: Set<ReturnType<typeof useAppActions>>;

function Probe({ onRender }: { onRender: (value: typeof app) => void }) {
  onRender(useApp());
  return null;
}

// Reads one part of the state each, to show what a change re-renders.
function EventProbe({ onRender }: { onRender: (actions: ReturnType<typeof useAppActions>) => void }) {
  useCurrentEvent();
  onRender(useAppActions());
  return null;
}

function SyncProbe({ onRender }: { onRender: () => void }) {
  useSyncState();
  onRender();
  return null;
}

async function mount() {
  renders = [];
  eventRenders = 0;
  syncRenders = 0;
  actionsSeen = new Set();
  await act(async () => {
    tree = renderer.create(
      <AppProvider>
        <Probe onRender={value => { app = value; renders.push(value.state); }} />
        <EventProbe onRender={actions => { actionsSeen.add(actions); eventRenders += 1; }} />
        <SyncProbe onRender={() => { syncRenders += 1; }} />
      </AppProvider>
    );
  });
}

beforeEach(async () => {
  jest.clearAllMocks();
  await mount();
});

afterEach(async () => {
  await act(async () => tree.unmount());
});

const expireSession = () =>
  act(async () => jest.mocked(api.onSessionExpired).mock.calls.at(-1)![0]());

describe('when the session ends while the app is open', () => {
  it('goes back to signed out, keeping scans that were not sent', async () => {
    await act(async () => { await app.login(); });
    expect(app.state.auth.isAuthenticated).toBe(true);

    await expireSession();

    expect(app.state.auth).toMatchObject({ isAuthenticated: false, isLoading: false, user: null });
    expect(authService.logout).toHaveBeenCalledTimes(1);
    expect(syncService.clear).toHaveBeenCalledWith({ keepPendingScans: true });
    expect(notificationService.signOut).not.toHaveBeenCalled();
    expect(notificationService.stopRegistering).toHaveBeenCalledTimes(1);
  });

  it('registers for push again after signing back in', async () => {
    await act(async () => { await app.login(); });
    expect(notificationService.registerTokenWithServer).toHaveBeenCalledTimes(1);

    await expireSession();
    await act(async () => { await app.login(); });

    expect(notificationService.registerTokenWithServer).toHaveBeenCalledTimes(2);
  });

  it('listens before the saved session is checked', () => {
    expect(jest.mocked(api.onSessionExpired).mock.invocationCallOrder[0])
      .toBeLessThan(jest.mocked(authService.restoreSession).mock.invocationCallOrder[0]);
  });
});

it('clears the device on a chosen sign-out without waiting for the server', async () => {
  jest.mocked(notificationService.signOut).mockReturnValue(new Promise(() => {}));
  await act(async () => { await app.login(); });
  await act(async () => { await app.logout(); });

  expect(app.state.auth.isAuthenticated).toBe(false);
  expect(notificationService.signOut).toHaveBeenCalledWith('token');
  expect(authService.logout).toHaveBeenCalledTimes(1);
  expect(syncService.clear).toHaveBeenCalledWith({ keepPendingScans: false });
});

it('drops flags from the roster when a fresh record comes without them', async () => {
  const record = { participant_event_id: 'registration-1', display_name: 'Test Attendee' } as Participant;
  await act(async () => app.updateParticipant({ ...record, high_support_flag: true }));
  expect(app.state.participants[0].high_support_flag).toBe(true);

  await act(async () => app.updateParticipant(record));
  expect(app.state.participants).toEqual([record]);
});

describe('switching events', () => {
  const eventA = { id: 'event-a', name: 'Event A' } as Event;
  const eventB = { id: 'event-b', name: 'Event B' } as Event;
  const fromA = { participant_event_id: 'registration-a', display_name: 'From A' } as Participant;
  const fromB = { participant_event_id: 'registration-b', display_name: 'From B' } as Participant;
  let finishRead!: (participants: Participant[]) => void;

  beforeEach(async () => {
    jest.mocked(syncService).setCurrentEvent = jest.fn().mockResolvedValue(undefined);
    jest.mocked(syncService.refreshParticipants).mockReturnValue(new Promise(() => {}));
    jest.mocked(syncService.getCachedParticipants).mockResolvedValueOnce([fromA]);
    await act(async () => { await app.selectEvent(eventA); });
    expect(app.state.participants).toEqual([fromA]);

    jest.mocked(syncService.getCachedParticipants).mockReturnValueOnce(
      new Promise(resolve => { finishRead = resolve; })
    );
    await act(async () => { void app.selectEvent(eventB); });
  });

  afterEach(() => {
    jest.mocked(syncService.getCachedParticipants).mockResolvedValue([]);
    jest.mocked(syncService.refreshParticipants).mockResolvedValue([]);
  });

  it('never pairs the new event with the previous event\'s people', async () => {
    expect(app.state.currentEvent).toBe(eventB);
    expect(app.state.participants).toEqual([]);
    expect(renders.filter(
      state => state.currentEvent?.id === eventB.id && state.participants.includes(fromA)
    )).toEqual([]);

    await act(async () => finishRead([fromB]));
    expect(app.state.participants).toEqual([fromB]);
  });

  it('drops a record that was loaded for the previous event', async () => {
    await act(async () => app.updateParticipant({ ...fromA, checked_in_at: '2026-01-01T10:00:00Z' }, eventA.id));
    expect(app.state.participants).toEqual([]);

    await act(async () => app.updateParticipant(fromB, eventB.id));
    expect(app.state.participants).toEqual([fromB]);
  });

  it('asks for a pulled refresh in the sync service\'s own terms, and shows the answer', async () => {
    await act(async () => finishRead([fromB]));
    const checkedIn = { ...fromB, checked_in_at: '2026-01-01T10:00:00Z' };
    jest.mocked(syncService.refreshParticipants).mockResolvedValueOnce([checkedIn]);
    await act(async () => { await app.refreshParticipants(); });

    // No generation of this provider's is passed where the sync service
    // expects its own.
    expect(syncService.refreshParticipants).toHaveBeenLastCalledWith(
      eventB.id, undefined, { probeForbidden: true }
    );
    expect(app.state.participants).toEqual([checkedIn]);
  });

  it('keeps the roster when the same event is selected again', async () => {
    await act(async () => finishRead([fromB]));
    jest.mocked(syncService.getCachedParticipants).mockReturnValueOnce(new Promise(() => {}));
    await act(async () => { void app.selectEvent({ ...eventB, name: 'Event B, renamed' }); });

    expect(app.state.participants).toEqual([fromB]);
  });
});

describe('restoring a saved session', () => {
  const user = { id: 'user-1', is_organizer: true } as User;
  const event = { id: 'event-1', name: 'Test Event' } as Event;
  const attendee = { participant_event_id: 'registration-1', display_name: 'Test Attendee' } as Participant;

  async function remount() {
    await act(async () => tree.unmount());
    await mount();
  }

  beforeEach(() => {
    jest.mocked(authService.restoreSession).mockResolvedValue({ success: true, user });
    jest.mocked(syncService.getCurrentEvent).mockResolvedValue(event);
    jest.mocked(syncService.getCachedEvents).mockResolvedValue([event]);
    jest.mocked(syncService.getCachedParticipants).mockResolvedValue([attendee]);
  });

  afterEach(() => {
    jest.mocked(authService.restoreSession).mockResolvedValue({ success: false });
    jest.mocked(syncService.getCurrentEvent).mockResolvedValue(null);
    jest.mocked(syncService.getCachedEvents).mockResolvedValue([]);
    jest.mocked(syncService.getCachedParticipants).mockResolvedValue([]);
    jest.mocked(syncService.refreshParticipants).mockResolvedValue([]);
  });

  it('shows the cached events and selected event with the first signed-in render', async () => {
    jest.mocked(syncService.refreshParticipants).mockReturnValue(new Promise(() => {}));
    await remount();

    const firstSignedIn = renders.find(state => state.auth.isAuthenticated)!;
    expect(firstSignedIn.auth).toMatchObject({ isLoading: false, user, token: 'token' });
    expect(firstSignedIn.currentEvent).toBe(event);
    expect(firstSignedIn.events).toEqual([event]);
    // Nothing signed-in-but-empty in between.
    expect(renders.filter(state => state.auth.isAuthenticated && state.events.length === 0)).toEqual([]);
  });

  it('shows the cached roster before the refreshed one', async () => {
    let finishRefresh!: (participants: Participant[]) => void;
    jest.mocked(syncService.refreshParticipants).mockReturnValue(
      new Promise(resolve => { finishRefresh = resolve; })
    );
    await remount();
    expect(app.state.participants).toEqual([attendee]);

    const checkedIn = { ...attendee, checked_in_at: '2026-01-01T10:00:00Z' };
    await act(async () => finishRefresh([checkedIn]));
    expect(app.state.participants).toEqual([checkedIn]);
  });

  describe('before Attend has answered about the saved session', () => {
    type Check = 'confirmed' | 'refused' | 'unreachable';
    let answer!: (check: Check) => void;

    beforeEach(() => {
      jest.mocked(authService.restoreSession).mockResolvedValue({
        success: true,
        user,
        sessionCheck: new Promise<Check>(resolve => { answer = resolve; }),
      });
      jest.mocked(syncService).setCurrentEvent = jest.fn().mockResolvedValue(undefined);
      // Left unanswered, so what is asserted is the cached roster.
      jest.mocked(syncService.refreshParticipants).mockReturnValue(new Promise(() => {}));
    });

    it('shows the events but holds participant records back', async () => {
      await remount();

      expect(app.state.auth.isAuthenticated).toBe(true);
      expect(app.state.currentEvent).toBe(event);
      expect(app.state.participants).toEqual([]);
      expect(syncService.getCachedParticipants).not.toHaveBeenCalled();

      await act(async () => answer('confirmed'));
      expect(app.state.participants).toEqual([attendee]);
    });

    it('never shows the roster to someone whose session Attend refuses', async () => {
      await remount();
      await act(async () => answer('refused'));

      expect(renders.filter(state => state.participants.length > 0)).toEqual([]);
      expect(app.state.auth).toMatchObject({ isAuthenticated: false, user: null });
      expect(syncService.clear).toHaveBeenCalledWith({ keepPendingScans: true });
      expect(syncService.refreshParticipants).not.toHaveBeenCalled();
    });

    it('shows the cached roster when Attend cannot be reached', async () => {
      await remount();
      await act(async () => answer('unreachable'));

      expect(app.state.auth.isAuthenticated).toBe(true);
      expect(app.state.participants).toEqual([attendee]);
    });

    it('holds the roster of an event picked meanwhile, and drops it on a refusal', async () => {
      const other = { id: 'event-2', name: 'Other Event' } as Event;
      await remount();
      await act(async () => { void app.selectEvent(other); });

      expect(app.state.currentEvent).toBe(other);
      expect(app.state.participants).toEqual([]);

      await act(async () => answer('refused'));
      expect(renders.filter(state => state.participants.length > 0)).toEqual([]);
    });

    it('shows the roster of an event picked meanwhile once the session is confirmed', async () => {
      const other = { id: 'event-2', name: 'Other Event' } as Event;
      await remount();
      await act(async () => { void app.selectEvent(other); });
      await act(async () => answer('confirmed'));

      expect(app.state.currentEvent).toBe(other);
      expect(app.state.participants).toEqual([attendee]);
    });
  });

  it('does not wait for the roster refresh before signing in', async () => {
    jest.mocked(syncService.getCachedParticipants).mockReturnValue(new Promise(() => {}));
    await remount();

    expect(app.state.auth.isAuthenticated).toBe(true);
    expect(app.state.currentEvent).toBe(event);
    expect(syncService.refreshParticipants).not.toHaveBeenCalled();
  });

  it('stays signed out when Attend refuses the session while it is being restored', async () => {
    let finishRestore!: (result: { success: boolean; user: User }) => void;
    jest.mocked(authService.restoreSession).mockReturnValue(
      new Promise(resolve => { finishRestore = resolve; })
    );
    await remount();
    expect(app.state.auth.isLoading).toBe(true);

    await expireSession();
    await act(async () => finishRestore({ success: true, user }));

    expect(app.state.auth).toMatchObject({ isAuthenticated: false, isLoading: false, user: null });
    expect(app.state.currentEvent).toBeNull();
    expect(app.state.participants).toEqual([]);
  });

  it('keeps loading, not signed out, while the keychain is locked, then retries', async () => {
    jest.mocked(authService.restoreSession).mockResolvedValueOnce({ success: false, locked: true });
    await remount();

    expect(app.state.auth).toMatchObject({ isAuthenticated: false, isLoading: true });
    expect(authService.logout).not.toHaveBeenCalled();

    const onAppStateChange = jest.mocked(AppState.addEventListener).mock.calls
      .map(call => call[1] as (next: string) => void)[0];
    await act(async () => onAppStateChange('active'));

    expect(app.state.auth).toMatchObject({ isAuthenticated: true, isLoading: false, user });
  });

  it('shows sign-in when there is no saved session', async () => {
    jest.mocked(authService.restoreSession).mockResolvedValue({ success: false });
    await remount();

    expect(app.state.auth).toMatchObject({ isAuthenticated: false, isLoading: false });
    expect(app.state.events).toEqual([]);
    expect(app.state.currentEvent).toBeNull();
  });
});

describe('what a change re-renders', () => {
  const status: SyncStatus = { isOnline: true, isSyncing: false, pendingScans: 0, lastSyncAt: null };
  const report = (next: SyncStatus) =>
    act(async () => jest.mocked(syncService.subscribe).mock.calls.at(-1)![0](next));

  it('ignores a sync report that says nothing new', async () => {
    await report({ ...status, pendingScans: 1 });
    const before = { state: app.state, renders: renders.length, syncRenders };

    await report({ ...status, pendingScans: 1 });

    expect(app.state).toBe(before.state);
    expect(renders.length).toBe(before.renders);
    expect(syncRenders).toBe(before.syncRenders);
  });

  it('passes on a sync report that changed', async () => {
    await report({ ...status, pendingScans: 1 });
    const before = syncRenders;

    await report({ ...status, pendingScans: 2, isOnline: false });

    expect(app.state.sync).toEqual({ ...status, pendingScans: 2, isOnline: false });
    expect(syncRenders).toBe(before + 1);
  });

  it('leaves a screen that reads only the selected event alone during scans and sync', async () => {
    const before = eventRenders;

    await report({ ...status, pendingScans: 3 });
    await act(async () => app.updateParticipant(
      { participant_event_id: 'registration-1', display_name: 'Test Attendee' } as Participant
    ));

    expect(app.state.participants).toHaveLength(1);
    expect(eventRenders).toBe(before);
  });

  it('keeps every action the same function across state changes', async () => {
    const first = { ...app };
    await act(async () => { await app.login(); });
    await act(async () => app.updateParticipant(
      { participant_event_id: 'registration-1', display_name: 'Test Attendee' } as Participant
    ));
    await report({ ...status, pendingScans: 4 });

    for (const name of [
      'login', 'devLogin', 'logout', 'selectEvent', 'setEvents', 'refreshParticipants',
      'updateParticipant', 'confirmParticipant', 'syncNow', 'startLiveActivity', 'stopLiveActivity',
    ] as const) {
      expect(app[name]).toBe(first[name]);
    }
    expect(actionsSeen.size).toBe(1);
  });

  it('keeps the events it has when a refresh brings the same ones', async () => {
    const events = [{ id: 'event-1', name: 'Test Event', role: 'event_admin' }] as Event[];
    await act(async () => app.setEvents(events));
    const before = { state: app.state, eventRenders };

    await act(async () => app.setEvents(JSON.parse(JSON.stringify(events))));

    expect(app.state).toBe(before.state);
    expect(eventRenders).toBe(before.eventRenders);
  });

  it('takes the selected event\'s new role from refreshed events', async () => {
    const event = { id: 'event-1', name: 'Test Event', role: 'read_only' } as Event;
    jest.mocked(syncService).setCurrentEvent = jest.fn().mockResolvedValue(undefined);
    await act(async () => { await app.selectEvent(event); });

    await act(async () => app.setEvents([{ ...event, role: 'event_admin' }] as Event[]));

    expect(app.state.currentEvent?.role).toBe('event_admin');
  });
});
