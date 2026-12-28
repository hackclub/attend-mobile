import React, {
  createContext,
  useContext,
  useReducer,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  ReactNode,
} from 'react';
import { AppState as RNAppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { api } from '../services/api';
import { authService, type SessionCheck } from '../services/auth';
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
  | {
      type: 'RESTORE_SESSION';
      payload: { user: User; token: string; currentEvent: Event | null; events: Event[] };
    }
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

// Events come as a handful of small records, and the same list arrives again
// on every refresh. Comparing them is far cheaper than what a new identity
// costs: every screen reading the events or the selected event renders again.
function sameRecord(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function appReducer(state: AppState, action: AppAction): AppState {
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
    case 'RESTORE_SESSION':
      // One update for everything the first screen reads, so a restored
      // session paints once with its events rather than empty and then filled.
      return {
        ...state,
        auth: {
          isAuthenticated: true,
          isLoading: false,
          user: action.payload.user,
          token: action.payload.token,
        },
        currentEvent: action.payload.currentEvent,
        events: action.payload.events,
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
      // A refresh that changed nothing keeps the objects already in use.
      const events = sameRecord(state.events, action.payload) ? state.events : action.payload;
      const currentEvent = !refreshed || sameRecord(state.currentEvent, refreshed)
        ? state.currentEvent
        : refreshed;
      if (events === state.events && currentEvent === state.currentEvent) return state;
      return { ...state, events, currentEvent };
    }
    case 'SET_CURRENT_EVENT': {
      // One event's people are never listed, searched or counted under
      // another: a different event starts with no roster until its own
      // arrives. The same event again (a refreshed record) keeps what it has.
      const sameEvent = (state.currentEvent?.id ?? null) === (action.payload?.id ?? null);
      return {
        ...state,
        currentEvent: action.payload,
        participants: sameEvent || state.participants.length === 0 ? state.participants : [],
      };
    }
    case 'SET_PARTICIPANTS':
      return { ...state, participants: action.payload };
    case 'UPDATE_PARTICIPANT': {
      const index = state.participants.findIndex(
        participant => participant.participant_event_id === action.payload.participant_event_id
      );
      const participants = state.participants.slice();
      if (index === -1) {
        participants.push(mergeParticipantRecord(undefined, action.payload));
      } else {
        participants[index] = mergeParticipantRecord(participants[index], action.payload);
      }
      return { ...state, participants };
    }
    case 'SET_SYNC_STATUS': {
      // The sync service reports after every queue and network event, mostly
      // with nothing new. Only a real change may re-render the app.
      const { lastSyncAt, pendingScans, isSyncing, isOnline } = action.payload;
      if (
        state.sync.lastSyncAt === lastSyncAt
        && state.sync.pendingScans === pendingScans
        && state.sync.isSyncing === isSyncing
        && state.sync.isOnline === isOnline
      ) {
        return state;
      }
      return { ...state, sync: { lastSyncAt, pendingScans, isSyncing, isOnline } };
    }
    default:
      return state;
  }
}

interface AppActions {
  login: () => Promise<boolean>;
  devLogin: (identifier: { userId: string } | { email: string }) => Promise<boolean>;
  logout: () => Promise<void>;
  selectEvent: (event: Event) => Promise<void>;
  setEvents: (events: Event[]) => void;
  refreshParticipants: () => Promise<void>;
  // Takes the whole record: a role-gated flag it lacks is dropped.
  /**
   * `eventId`: the event the record was loaded for. Given, an answer that
   * arrives after another event was selected is dropped instead of joining
   * that event's roster.
   */
  updateParticipant: (participant: Participant, eventId?: string) => void;
  confirmParticipant: (eventId: string, participant: ParticipantUpdate) => Promise<Participant>;
  syncNow: () => Promise<void>;
  startLiveActivity: () => Promise<void>;
  stopLiveActivity: () => Promise<void>;
}

interface AppContextValue extends AppActions {
  state: AppState;
}

// Everything at once, for useApp(). Its value changes with any part of the
// state, so a component reading it renders on every scan and sync report.
const AppContext = createContext<AppContextValue | null>(null);

// The same state, one context per part. Each changes only when its own part
// does, so a screen that reads just the selected event sits still while the
// roster and sync status churn. The actions never change identity.
const ActionsContext = createContext<AppActions | null>(null);
const AuthContext = createContext<AuthState>(initialState.auth);
const SyncContext = createContext<SyncState>(initialState.sync);
const CurrentEventContext = createContext<Event | null>(null);
const EventsContext = createContext<Event[]>(initialState.events);
const ParticipantsContext = createContext<Participant[]>(initialState.participants);

const SESSION_CONFIRMED: Promise<SessionCheck> = Promise.resolve('confirmed');

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(appReducer, initialState);
  const currentEventIdRef = useRef<string | null>(null);
  const eventSelectionGenerationRef = useRef(0);
  // Attend's answer about a session restored from the device. Participant
  // records are held until it arrives; a fresh sign-in needs no check.
  const sessionCheckRef = useRef<Promise<SessionCheck>>(SESSION_CONFIRMED);
  currentEventIdRef.current = state.currentEvent?.id ?? null;
  // What the actions read, so they can keep one identity for the life of the
  // provider instead of being rebuilt (and re-running every effect that
  // depends on them) whenever the roster changes.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);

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
      // Bumped when a session ends. The saved session is checked with Attend
      // in the background, so it can be refused while this is still running.
      const startedIn = eventSelectionGenerationRef.current;
      try {
        // Before anything renders: which events have already refused
        // participant records, so no roster entry point flashes into view.
        const hydrated = forbiddenParticipants.hydrate();
        // Read alongside the keychain rather than after it. Local only, and
        // dropped below unless someone turns out to be signed in.
        const cached = hydrated
          .then(() => Promise.all([
            syncService.getCurrentEvent(),
            syncService.getCachedEvents(),
          ]))
          .catch((cacheError): [Event | null, Event[]] => {
            console.error('Failed to restore cached data:', cacheError);
            return [null, []];
          });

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
        await hydrated;
        if (!(result.success && result.user)) {
          dispatch({ type: 'SET_LOADING', payload: false });
          return;
        }

        const [token, [cachedEvent, events]] = await Promise.all([
          authService.getToken(),
          cached,
        ]);
        // Refused while the cache was being read: already signed out.
        if (eventSelectionGenerationRef.current !== startedIn) return;

        const generation = ++eventSelectionGenerationRef.current;
        dispatch({
          type: 'RESTORE_SESSION',
          payload: { user: result.user, token: token!, currentEvent: cachedEvent, events },
        });
        // Participant records are the sensitive part of what is cached, so
        // they wait for Attend's answer about the saved session. Someone whose
        // session has ended sees the event list and then sign-in, never the
        // roster. Without a connection the saved session stands, as before.
        sessionCheckRef.current = result.sessionCheck ?? SESSION_CONFIRMED;
        const sessionCheck = await sessionCheckRef.current;
        if (eventSelectionGenerationRef.current !== generation) return;
        if (sessionCheck === 'refused') {
          // The API client reports a refusal itself; this covers the case
          // where that report was dropped.
          void endSession({ expired: true });
          return;
        }
        if (!cachedEvent) return;

        // The roster is the one large read, so it follows the first screen
        // instead of holding it: cached people first, then what changed.
        try {
          const participants = await syncService.getCachedParticipants(cachedEvent.id);
          if (eventSelectionGenerationRef.current === generation) {
            dispatch({ type: 'SET_PARTICIPANTS', payload: participants });
          }
        } catch (cacheError) {
          console.error('Failed to restore cached data:', cacheError);
        }
        if (eventSelectionGenerationRef.current !== generation) return;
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
      } catch (error) {
        console.error('Failed to restore auth session:', error);
        if (eventSelectionGenerationRef.current === startedIn) {
          dispatch({ type: 'SET_LOADING', payload: false });
        }
      }
    };

    restoreAuth();
    return () => appStateSub?.remove();
  }, [endSession]);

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
      sessionCheckRef.current = SESSION_CONFIRMED;
      dispatch({ type: 'SET_AUTH', payload: { user: result.user, token: token! } });
      return true;
    }
    return false;
  }, []);

  const devLogin = useCallback(async (identifier: { userId: string } | { email: string }): Promise<boolean> => {
    const result = await authService.devLogin(identifier);
    if (result.success && result.user) {
      const token = await authService.getToken();
      sessionCheckRef.current = SESSION_CONFIRMED;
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
    // Picking an event while a restored session is still being checked waits
    // for that answer too, before any participant record is shown.
    if ((await sessionCheckRef.current) === 'refused') return;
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
    const eventId = stateRef.current.currentEvent?.id;
    if (!eventId) return;
    const generation = eventSelectionGenerationRef.current;
    // `generation` counts event selections here and only decides whether the
    // answer is still wanted. The sync service counts cache resets, a
    // different number: handed this one, it took every refresh after the
    // first event selection for a stale one and returned the cache instead.
    const participants = await syncService.refreshParticipants(eventId, undefined, {
      probeForbidden: true,
    });
    if (
      eventSelectionGenerationRef.current === generation
      && currentEventIdRef.current === eventId
    ) {
      dispatch({ type: 'SET_PARTICIPANTS', payload: participants });
    }
  }, []);

  const updateParticipant = useCallback((participant: Participant, eventId?: string): void => {
    if (eventId !== undefined && currentEventIdRef.current !== eventId) return;
    dispatch({ type: 'UPDATE_PARTICIPANT', payload: participant });
  }, []);

  const confirmParticipant = useCallback(async (
    eventId: string,
    participant: ParticipantUpdate
  ): Promise<Participant> => {
    if (currentEventIdRef.current === eventId) {
      const current = stateRef.current.participants.find(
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
  }, []);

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
      void confirmParticipant(scan.eventId, response.participant).catch(error => {
        console.warn('[Scanner] Failed to persist a scan sent from the queue:', error);
      });
    });

    return () => {
      unsubscribeNet();
      appStateSub.remove();
      unsubscribeSent();
    };
  }, [signedInUserId, confirmParticipant]);

  const syncNow = useCallback(async (): Promise<void> => {
    const eventId = stateRef.current.currentEvent?.id;
    if (!eventId) return;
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
  }, []);

  const startLiveActivity = useCallback(async (): Promise<void> => {
    const { currentEvent, participants } = stateRef.current;
    if (!currentEvent) return;
    const { checkedInCount, totalCount } = checkInCounts(participants);
    await liveActivityService.start(
      currentEvent.id,
      currentEvent.name,
      checkedInCount,
      totalCount
    );
  }, []);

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

  const actions = useMemo<AppActions>(() => ({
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
  }), [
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
  ]);

  const value = useMemo<AppContextValue>(() => ({ state, ...actions }), [state, actions]);

  return (
    <AppContext.Provider value={value}>
      <ActionsContext.Provider value={actions}>
        <AuthContext.Provider value={state.auth}>
          <SyncContext.Provider value={state.sync}>
            <CurrentEventContext.Provider value={state.currentEvent}>
              <EventsContext.Provider value={state.events}>
                <ParticipantsContext.Provider value={state.participants}>
                  {children}
                </ParticipantsContext.Provider>
              </EventsContext.Provider>
            </CurrentEventContext.Provider>
          </SyncContext.Provider>
        </AuthContext.Provider>
      </ActionsContext.Provider>
    </AppContext.Provider>
  );
}

/**
 * The whole app state and every action. Renders on any change to any of it;
 * a component that needs one part should use that part's hook below.
 */
export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}

/** The actions alone. Never changes, so it never causes a render. */
export function useAppActions(): AppActions {
  const context = useContext(ActionsContext);
  if (!context) {
    throw new Error('useAppActions must be used within an AppProvider');
  }
  return context;
}

/** Who is signed in. Changes on sign-in, sign-out and session restore only. */
export function useAuthState(): AuthState {
  return useContext(AuthContext);
}

/** Online, syncing, and how many scans are waiting to be sent. */
export function useSyncState(): SyncState {
  return useContext(SyncContext);
}

/** The selected event, with the signed-in person's role on it. */
export function useCurrentEvent(): Event | null {
  return useContext(CurrentEventContext);
}

/** Every event the signed-in person can open. */
export function useEvents(): Event[] {
  return useContext(EventsContext);
}

/** The selected event's roster. Changes with every scan. */
export function useParticipantList(): Participant[] {
  return useContext(ParticipantsContext);
}
