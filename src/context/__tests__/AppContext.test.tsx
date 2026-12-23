import React from 'react';
import renderer, { act } from 'react-test-renderer';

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
import { AppProvider, useApp } from '../AppContext';
import type { Participant } from '../../types';

let app: ReturnType<typeof useApp>;
let tree: renderer.ReactTestRenderer;

function Probe({ onRender }: { onRender: (value: typeof app) => void }) {
  onRender(useApp());
  return null;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await act(async () => {
    tree = renderer.create(<AppProvider><Probe onRender={value => { app = value; }} /></AppProvider>);
  });
});

afterEach(async () => {
  await act(async () => tree.unmount());
});

const expireSession = () =>
  act(async () => jest.mocked(api.onSessionExpired).mock.calls[0][0]());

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
