import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useAppActions, useCurrentEvent, useParticipantList } from '../context/AppContext';
import { api } from '../services/api';
import { canViewParticipantRecords } from '../services/eventAccess';
import { activeParticipants as filterActive } from '../services/participantStatus';
import type { Participant } from '../types';

// How long typing has to pause before the server is asked.
export const SEARCH_DEBOUNCE_MS = 250;

export function useParticipants() {
  const { refreshParticipants, updateParticipant } = useAppActions();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Participant[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const searchGenerationRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelQueuedSearch = useCallback(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = null;
  }, []);

  const participants = useParticipantList();
  const currentEvent = useCurrentEvent();

  // The synced roster still includes withdrawn and rejected registrations;
  // everything that counts or lists attendees works from the active subset.
  const activeParticipants = useMemo(() => filterActive(participants), [participants]);

  const checkedInParticipants = useMemo(() => {
    return activeParticipants.filter(p => p.checked_in_at);
  }, [activeParticipants]);

  const notCheckedInParticipants = useMemo(() => {
    return activeParticipants.filter(p => !p.checked_in_at);
  }, [activeParticipants]);

  useEffect(() => {
    // A search typed for the last event must not be sent, or answered, in
    // this one.
    cancelQueuedSearch();
    searchGenerationRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSearchQuery('');
    setSearchResults(null);
    setIsSearching(false);
  }, [currentEvent?.id, cancelQueuedSearch]);

  useEffect(() => () => {
    cancelQueuedSearch();
    searchAbortRef.current?.abort();
  }, [cancelQueuedSearch]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshParticipants();
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshParticipants]);

  const search = useCallback(async (query: string) => {
    setSearchQuery(query);
    const normalizedQuery = query.trim();
    const generation = ++searchGenerationRef.current;
    searchAbortRef.current?.abort();

    if (normalizedQuery.length < 2) {
      searchAbortRef.current = null;
      setSearchResults(null);
      setIsSearching(false);
      return;
    }

    if (!currentEvent) return;

    // A role without participant records has nothing to search: no request,
    // and no local fallback either, because the roster is empty by design.
    if (!canViewParticipantRecords(currentEvent)) {
      searchAbortRef.current = null;
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;
    setIsSearching(true);
    try {
      const results = await api.searchParticipants(
        currentEvent.id,
        normalizedQuery,
        controller.signal
      );
      if (controller.signal.aborted || searchGenerationRef.current !== generation) return;
      setSearchResults(results);
    } catch {
      if (controller.signal.aborted || searchGenerationRef.current !== generation) return;
      const lowerQuery = normalizedQuery.toLowerCase();
      const localResults = participants.filter(p => {
        const fullName = p.full_name.toLowerCase();
        const preferredName = p.display_name.toLowerCase();
        const email = p.email.toLowerCase();
        return (
          fullName.includes(lowerQuery) ||
          preferredName.includes(lowerQuery) ||
          email.includes(lowerQuery)
        );
      });
      setSearchResults(localResults);
    } finally {
      if (searchGenerationRef.current === generation) {
        searchAbortRef.current = null;
        setIsSearching(false);
      }
    }
  }, [currentEvent, participants]);

  // The search that runs when typing pauses. Read through a ref so the wait
  // ends in whichever event, and against whichever roster, is current then.
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  /**
   * Searches once typing has paused, rather than on every keystroke. Whatever
   * was in flight answers an older question, so it is dropped straight away
   * and cannot replace the list while the next request waits. Under two
   * characters nothing is asked and what is listed stays.
   */
  const searchSoon = useCallback((query: string) => {
    cancelQueuedSearch();
    searchGenerationRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setIsSearching(false);
    if (query.trim().length < 2) return;
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      void searchRef.current(query);
    }, SEARCH_DEBOUNCE_MS);
  }, [cancelQueuedSearch]);

  const clearSearch = useCallback(() => {
    cancelQueuedSearch();
    searchGenerationRef.current += 1;
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSearchQuery('');
    setSearchResults(null);
    setIsSearching(false);
  }, [cancelQueuedSearch]);

  const getParticipantById = useCallback((id: string): Participant | undefined => {
    return participants.find(p => p.participant_event_id === id || p.participant_id === id);
  }, [participants]);

  const markAsCheckedIn = useCallback((participantId: string) => {
    const participant = participants.find(p => p.participant_event_id === participantId || p.participant_id === participantId);
    if (participant) {
      updateParticipant({
        ...participant,
        checked_in_at: new Date().toISOString(),
      });
    }
  }, [participants, updateParticipant]);

  return {
    participants,
    activeParticipants,
    checkedInParticipants,
    notCheckedInParticipants,
    isRefreshing,
    refresh: handleRefresh,
    search,
    searchSoon,
    clearSearch,
    searchQuery,
    searchResults,
    isSearching,
    getParticipantById,
    markAsCheckedIn,
    currentEvent,
  };
}
