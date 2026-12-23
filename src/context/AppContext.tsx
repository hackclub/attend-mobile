import React, { createContext, useContext, useReducer, useEffect, useCallback, useRef, ReactNode } from 'react';
import { AppState as RNAppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { api } from '../services/api';
import { authService } from '../services/auth';
import { syncService, SyncStatus } from '../services/sync';
import { notificationService } from '../services/notifications';
import { liveActivityService } from '../services/liveActivity';
import {
  mergeParticipantRecord,
  mergeScannedParticipant,
  type ParticipantUpdate,
} from '../services/participantIndex';
import { forbiddenParticipants } from '../services/eventAccess';
import { clearHeadshotCache, prefetchHeadshots } from '../services/headshotCache';
import { activeParticipants } from '../services/participantStatus';
import { offlineScans } from '../services/offlineScans';
import type { User, Event, Participant, AuthState, SyncState } from '../types';

// Withdrawn and rejected registrations are still in the synced roster but are
// not attending, so they never count towards the event total.
function checkInCounts(participants: Participant[]): { checkedInCount: number; totalCount: number } {
  const active = activeParticipants(participants);
  return {
    checkedInCount: active.filter(p => p.checked_in_at).length,
    totalCount: active.length,
  };
}

interface AppState {
  auth: AuthState;
  sync: SyncState;
  currentEvent: Event | null;
  events: Event[];
  participants: Participant[];
}

type AppAction =
  | { type: 'SET_LOADING'; payload: boolean }
  | { type: 'SET_AUTH'; payload: { user: User; token: string } }
  | { type: 'CLEAR_AUTH' }
  | { type: 'SET_EVENTS'; payload: Event[] }
  | { type: 'SET_CURRENT_EVENT'; payload: Event | null }
  | { type: 'SET_PARTICIPANTS'; payload: Participant[] }
  | { type: 'UPDATE_PARTICIPANT'; payload: Participant }
  | { type: 'SET_SYNC_STATUS'; payload: SyncStatus };

const initialState: AppState = {
  auth: {
    isAuthenticated: false,
    isLoading: true,
    user: null,
    token: null,
  },
  sync: {
    lastSyncAt: null,
    pendingScans: 0,
    isSyncing: false,
    isOnline: true,
  },
  currentEvent: null,
  events: [],
  participants: [],
};

function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'SET_LOADING':
      return {
        ...state,
        auth: { ...state.auth, isLoading: action.payload },
      };
    case 'SET_AUTH':
      return {
        ...state,
        auth: {
          isAuthenticated: true,
          isLoading: false,
          user: action.payload.user,
          token: action.payload.token,
        },
      };
    case 'CLEAR_AUTH':
      return {
        ...state,
        auth: {
          isAuthenticated: false,
          isLoading: false,
          user: null,
          token: null,
        },
        currentEvent: null,
        events: [],
        participants: [],
      };
    case 'SET_EVENTS': {
      // Carry the fresh copy of the selected event across too: it holds the
      // caller's role on that event, which decides what the app offers.
      const refreshed = state.currentEvent
        ? action.payload.find(event => event.id === state.currentEvent!.id)
        : undefined;
      return {
        ...state,
        events: action.payload,
        currentEvent: refreshed ?? state.currentEvent,
      };
    }
    case 'SET_CURRENT_EVENT':
      return { ...state, currentEvent: action.payload };
    case 'SET_PARTICIPANTS':
      return { ...state, participants: action.payload };
    case 'UPDATE_PARTICIPANT':
      if (!state.participants.some(
        participant => participant.participant_event_id === action.payload.participant_event_id
      )) {
        return {
          ...state,
          participants: [...state.participants, mergeParticipantRecord(undefined, action.payload)],
        };
      }
      return {
        ...state,
        participants: state.participants.map(p =>
          p.participant_event_id === action.payload.participant_event_id
            ? mergeParticipantRecord(p, action.payload)
            : p
        ),
      };
    case 'SET_SYNC_STATUS':
      return {
        ...state,
        sync: {
          lastSyncAt: action.payload.lastSyncAt,
          pendingScans: action.payload.pendingScans,
          isSyncing: action.payload.isSyncing,
          isOnline: action.payload.isOnline,
        },
      };
    default:
      return state;
  }
}

interface AppContextValue {
  state: AppState;
  login: () => Promise<boolean>;
  devLogin: (identifier: { userId: string } | { email: string }) => Promise<boolean>;
  logout: () => Promise<void>;
  selectEvent: (event: Event) => Promise<void>;
  setEvents: (events: Event[]) => void;
  refreshParticipants: () => Promise<void>;
  // Takes the whole record: a role-gated flag it lacks is dropped.
  updateParticipant: (participant: Participant) => void;
  confirmParticipant: (eventId: string, participant: ParticipantUpdate) => Promise<Participant>;
  syncNow: () => Promise<void>;
  startLiveActivity: () => Promise<void>;
  stopLiveActivity: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(appReducer, initialState);
  const currentEventIdRef = useRef<string | null>(null);
  const eventSelectionGenerationRef = useRef(0);
  currentEventIdRef.current = state.currentEvent?.id ?? null;

  // `expired`: Attend ended the session, rather than the person signing out.
  const endSession = useCallback(async ({ expired }: { expired: boolean }): Promise<void> => {
    eventSelectionGenerationRef.current += 1;
    dispatch({ type: 'CLEAR_AUTH' });
    const token = expired ? null : await authService.getToken().catch(() => null);
    if (token) {
      // Not waited for: the device is cleared straight away, whatever the
      // connection is like.
      void notificationService.signOut(token);
    } else {
      notificationService.stopRegistering();
    }
    const results = await Promise.allSettled([
      authService.logout(),
      syncService.clear({ keepPendingScans: expired }),
      clearHeadshotCache(),
    ]);
    results.forEach(result => {
      if (result.status === 'rejected') {
        console.warn('[Logout] Cleanup failed:', result.reason);
      }
    });
  }, []);

  // A session can end while the app is open. Any refused request leads back
  // to sign-in; scans still waiting to be sent stay for when they return.
  // Declared before the session is restored, so it hears that check too.
  useEffect(
    () => api.onSessionExpired(() => void endSession({ expired: true })),
    [endSession]
  );

  useEffect(() => {
    let appStateSub: { remove: () => void } | null = null;

    const restoreAuth = async () => {
      try {
        // Before anything renders: which events have already refused
        // participant records, so no roster entry point flashes into view.
        await forbiddenParticipants.hydrate();
        const result = await authService.restoreSession();
        if (result.locked) {
          // Launched in the background with the keychain locked. Stay on the
          // loading state rather than showing Login, and retry once the user
          // opens the app (which means it's unlocked).
          appStateSub ??= RNAppState.addEventListener('change', (next) => {
            if (next !== 'active') return;
            appStateSub?.remove();
            appStateSub = null;
            restoreAuth();
          });
          return;
        }
        if (result.success && result.user) {
          const token = await authService.getToken();
          dispatch({ type: 'SET_AUTH', payload: { user: result.user, token: token! } });
          
          try {
            const cachedEvent = await syncService.getCurrentEvent();
            if (cachedEvent) {
              const generation = ++eventSelectionGenerationRef.current;
              dispatch({ type: 'SET_CURRENT_EVENT', payload: cachedEvent });
              const participants = await syncService.getCachedParticipants(cachedEvent.id);
              if (eventSelectionGenerationRef.current === generation) {
                dispatch({ type: 'SET_PARTICIPANTS', payload: participants });
              }
              void syncService.refreshParticipants(cachedEvent.id)
                .then(fresh => {
                  if (
                    eventSelectionGenerationRef.current === generation
                    && currentEventIdRef.current === cachedEvent.id
                  ) {
                    dispatch({ type: 'SET_PARTICIPANTS', payload: fresh });
                  }
                })
                .catch(() => {});
            }
            
            const events = await syncService.getCachedEvents();
            dispatch({ type: 'SET_EVENTS', payload: events });
          } catch (cacheError) {
            console.error('Failed to restore cached data:', cacheError);
          }
        } else {
          dispatch({ type: 'SET_LOADING', payload: false });
        }
      } catch (error) {
        console.error('Failed to restore auth session:', error);
        dispatch({ type: 'SET_LOADING', payload: false });
      }
    };

    restoreAuth();
    return () => appStateSub?.remove();
  }, []);

  // Register this device for push once authenticated (organizers get scan/flight
  // alerts; participants get organizer messages). No-op on simulators.
  useEffect(() => {
    if (state.auth.isAuthenticated) {
      notificationService.registerTokenWithServer().catch(() => {});
    }
  }, [state.auth.isAuthenticated]);

  useEffect(() => {
    if (state.participants.length > 0) {
      void prefetchHeadshots(state.participants).catch(error => {
        console.warn('[Images] Headshot prefetch failed:', error);
      });
    }
  }, [state.participants]);

  useEffect(() => {
    const unsubscribe = syncService.subscribe((status) => {
      dispatch({ type: 'SET_SYNC_STATUS', payload: status });
    });

    syncService.getStatus().then((status) => {
      dispatch({ type: 'SET_SYNC_STATUS', payload: status });
    }).catch((error) => {
      console.error('Failed to get sync status:', error);
    });

    return unsubscribe;
  }, []);

  const login = useCallback(async (): Promise<boolean> => {
    const result = await authService.authenticate();
    if (result.success && result.user) {
      const token = await authService.getToken();
      dispatch({ type: 'SET_AUTH', payload: { user: result.user, token: token! } });
      return true;
    }
    return false;
  }, []);

  const devLogin = useCallback(async (identifier: { userId: string } | { email: string }): Promise<boolean> => {
    const result = await authService.devLogin(identifier);
    if (result.success && result.user) {
      const token = await authService.getToken();
      dispatch({ type: 'SET_AUTH', payload: { user: result.user, token: token! } });
      return true;
    }
    return false;
  }, []);

  const logout = useCallback((): Promise<void> => endSession({ expired: false }), [endSession]);

  const selectEvent = useCallback(async (event: Event): Promise<void> => {
    const generation = ++eventSelectionGenerationRef.current;
    dispatch({ type: 'SET_CURRENT_EVENT', payload: event });
    const [cached] = await Promise.all([
      syncService.getCachedParticipants(event.id),
      syncService.setCurrentEvent(event),
    ]);
    if (eventSelectionGenerationRef.current !== generation) return;
    dispatch({ type: 'SET_PARTICIPANTS', payload: cached });

    void syncService.refreshParticipants(event.id)
      .then(fresh => {
        if (
          eventSelectionGenerationRef.current === generation
          && currentEventIdRef.current === event.id
        ) {
          dispatch({ type: 'SET_PARTICIPANTS', payload: fresh });
        }
      })
      .catch(() => {});

    // Register for push notifications
    notificationService.registerTokenWithServer().catch(() => {
      // Silently fail - notifications are optional
    });
  }, []);

  const setEvents = useCallback((events: Event[]): void => {
    dispatch({ type: 'SET_EVENTS', payload: events });
  }, []);

  // Pull-to-refresh is user-initiated, so it re-probes an event previously
  // found to refuse participants rather than trusting a possibly stale flag.
  const refreshParticipants = useCallback(async (): Promise<void> => {
    if (!state.currentEvent) return;
    const eventId = state.currentEvent.id;
    const generation = eventSelectionGenerationRef.current;
    const participants = await syncService.refreshParticipants(eventId, generation, {
      probeForbidden: true,
    });
    if (
      eventSelectionGenerationRef.current === generation
      && currentEventIdRef.current === eventId
    ) {
      dispatch({ type: 'SET_PARTICIPANTS', payload: participants });
    }
  }, [state.currentEvent]);

  const updateParticipant = useCallback((participant: Participant): void => {
    dispatch({ type: 'UPDATE_PARTICIPANT', payload: participant });
  }, []);

  const confirmParticipant = useCallback(async (
    eventId: string,
    participant: ParticipantUpdate
  ): Promise<Participant> => {
    if (currentEventIdRef.current === eventId) {
      const current = state.participants.find(
        item => item.participant_event_id === participant.participant_event_id
      );
      const immediate = mergeScannedParticipant(current, participant);
      dispatch({ type: 'UPDATE_PARTICIPANT', payload: immediate });
    }

    const persisted = await syncService.cacheConfirmedParticipant(
      eventId,
      participant
    );
    return persisted;
  }, [state.participants]);

  const confirmParticipantRef = useRef(confirmParticipant);
  useEffect(() => {
    confirmParticipantRef.current = confirmParticipant;
  }, [confirmParticipant]);

  // Scans saved while offline go out as soon as there's a way to send them:
  // on sign-in, when the connection comes back, and when the app is opened.
  // Only the signed-in person's go; each one Attend accepts updates the
  // roster like a live scan would.
  const signedInUserId = state.auth.isAuthenticated ? state.auth.user?.id ?? null : null;
  useEffect(() => {
    offlineScans.setUser(signedInUserId);
    if (!signedInUserId) return;

    void offlineScans.flush();
    const unsubscribeNet = NetInfo.addEventListener(network => {
      if (network.isConnected) void offlineScans.flush();
    });
    const appStateSub = RNAppState.addEventListener('change', next => {
      if (next === 'active') void offlineScans.flush();
    });
    const unsubscribeSent = offlineScans.onSent((scan, response) => {
      void confirmParticipantRef.current(scan.eventId, response.participant).catch(error => {
        console.warn('[Scanner] Failed to persist a scan sent from the queue:', error);
      });
    });

    return () => {
      unsubscribeNet();
      appStateSub.remove();
      unsubscribeSent();
    };
  }, [signedInUserId]);

  const syncNow = useCallback(async (): Promise<void> => {
    if (!state.currentEvent) return;
    const eventId = state.currentEvent.id;
    const generation = eventSelectionGenerationRef.current;
    await syncService.syncAll(eventId);
    if (
      eventSelectionGenerationRef.current !== generation
      || currentEventIdRef.current !== eventId
    ) return;
    const participants = await syncService.getCachedParticipants(eventId);
    if (
      eventSelectionGenerationRef.current === generation
      && currentEventIdRef.current === eventId
    ) {
      dispatch({ type: 'SET_PARTICIPANTS', payload: participants });
    }
  }, [state.currentEvent]);

  const startLiveActivity = useCallback(async (): Promise<void> => {
    if (!state.currentEvent) return;
    const { checkedInCount, totalCount } = checkInCounts(state.participants);
    await liveActivityService.start(
      state.currentEvent.id,
      state.currentEvent.name,
      checkedInCount,
      totalCount
    );
  }, [state.currentEvent, state.participants]);

  const stopLiveActivity = useCallback(async (): Promise<void> => {
    await liveActivityService.stop();
  }, []);

  // Update Live Activity when participants change
  useEffect(() => {
    if (liveActivityService.isRunning() && state.currentEvent) {
      const { checkedInCount, totalCount } = checkInCounts(state.participants);
      liveActivityService.update(checkedInCount, totalCount);
    }
  }, [state.participants, state.currentEvent]);

  const value: AppContextValue = {
    state,
    login,
    devLogin,
    logout,
    selectEvent,
    setEvents,
    refreshParticipants,
    updateParticipant,
    confirmParticipant,
    syncNow,
    startLiveActivity,
    stopLiveActivity,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
