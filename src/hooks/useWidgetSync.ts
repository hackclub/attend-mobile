import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useApp } from '../context/AppContext';
import { useEventAccess } from './useEventAccess';
import { syncService } from '../services/sync';
import {
  buildCheckInContent,
  INITIAL_ROSTER_TRACKER,
  trackRoster,
  widgetSync,
} from '../services/widgets';

/**
 * Keeps the home-screen widgets in step with the app: the selected event's
 * check-in totals while someone is signed in, and nothing at all once they
 * are not.
 *
 * It reads state the app already holds and never fetches anything. Counts
 * are dated by when Attend last answered with the event's roster, which the
 * sync service keeps, not by when the app happened to open. The ticket
 * widget's list comes from the tickets screen, which hands it over each time
 * it loads (`publishTicketsToWidgets`).
 */
export function useWidgetSync(): void {
  const { state } = useApp();
  const { canViewParticipantRecords } = useEventAccess();

  const { isLoading, isAuthenticated, user } = state.auth;
  const userId = isAuthenticated ? user?.id ?? null : null;
  // The same test App.tsx uses to decide who gets the scanner.
  const isStaff = !!(user?.is_organizer ?? user?.global_admin);
  const isParticipant = !!user?.is_participant;

  const event = state.currentEvent;
  const eventId = event?.id ?? null;
  const eventName = event?.name ?? null;
  const participants = state.participants;

  // Signing out, or a session that Attend ended, clears the widgets straight
  // away: the previous person's event must not stay on the home screen.
  // While a saved session is still being restored nothing is known yet, so
  // the widgets are left as they are.
  useEffect(() => {
    if (isLoading) return;
    if (userId) {
      widgetSync.startSession(userId);
    } else {
      void widgetSync.endSession();
    }
  }, [isLoading, userId]);

  const rosterTracker = useRef(INITIAL_ROSTER_TRACKER);
  useEffect(() => {
    const { tracker, ready } = trackRoster(rosterTracker.current, eventId, participants);
    rosterTracker.current = tracker;
    if (isLoading || !userId) return;
    // An event whose own roster has not arrived yet: keep what is shown
    // rather than count the previous event's people under the new name.
    if (isStaff && eventId !== null && canViewParticipantRecords && !ready) return;

    const content = buildCheckInContent({
      isStaff,
      event: eventName === null ? null : { name: eventName },
      participants,
      canViewRoster: canViewParticipantRecords,
    });
    if (eventId === null || content.checkedIn === undefined) {
      widgetSync.setCheckIn(content);
      return;
    }

    // Counts are only as recent as the roster behind them. If the event or
    // the roster changes while its sync time is being read, this answer is
    // dropped and the run that follows asks again.
    let current = true;
    void syncService
      .getParticipantsSyncedAt(eventId)
      .catch(() => null)
      .then(rosterSyncedAt => {
        if (current) widgetSync.setCheckIn(content, { eventId, rosterSyncedAt });
      });
    return () => {
      current = false;
    };
  }, [
    isLoading,
    userId,
    isStaff,
    eventId,
    eventName,
    participants,
    canViewParticipantRecords,
  ]);

  // Staff with no registration of their own never open the tickets screen,
  // so nothing else would tell the ticket widget that there is nothing to show.
  useEffect(() => {
    if (isLoading || !userId) return;
    if (isStaff && !isParticipant) widgetSync.setTickets([], userId);
  }, [isLoading, userId, isStaff, isParticipant]);

  // A widget is seen once the app is out of sight, so that is when whatever
  // is still waiting gets written.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') void widgetSync.flush();
    });
    return () => subscription.remove();
  }, []);
}

/**
 * Mounts `useWidgetSync` on its own. The hook reads the whole app state, so
 * it re-renders on every scan; as a component that renders nothing, that
 * costs nothing else.
 */
export function WidgetSync(): null {
  useWidgetSync();
  return null;
}
