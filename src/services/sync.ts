import NetInfo from '@react-native-community/netinfo';
import { asyncStorage, STORAGE_KEYS } from './storage';
import { api } from './api';
import { forbiddenParticipants } from './eventAccess';
import { offlineScans } from './offlineScans';
import { mergeParticipant, mergeParticipants, type ParticipantUpdate } from './participantIndex';
import { PARTICIPANT_CACHE_VERSION, slimParticipant, slimParticipants } from './participantCache';
import type { Event, Participant, RemoteScan, ScanContext, Ticket } from '../types';

// Upper bound on pages per sync pass; at 500 scans/page this covers 50k
// scans while still terminating if the server misbehaves.
const MAX_SCAN_SYNC_PAGES = 100;

export interface SyncStatus {
  isOnline: boolean;
  isSyncing: boolean;
  pendingScans: number;
  lastSyncAt: string | null;
}

class SyncService {
  private isSyncing = false;
  private listeners: Set<(status: SyncStatus) => void> = new Set();
  private participantCacheQueues = new Map<string, Promise<unknown>>();
  private cacheGeneration = 0;
  private cacheWriteQueue: Promise<void> = Promise.resolve();
  private participantCacheMigration: Promise<void> | null = null;
  // Each event's slim roster, as last read from or written to storage, so
  // reads after the first skip storage and JSON parsing.
  private rosters = new Map<string, Participant[]>();

  /**
   * Re-slims rosters written by builds that cached every participant field.
   * Runs once per install (tracked by a version key) before any roster read
   * or write, so a fat cache never survives an upgrade.
   */
  private migrateParticipantCache(): Promise<void> {
    this.participantCacheMigration ??= (async () => {
      const version = await asyncStorage.get<number>(STORAGE_KEYS.PARTICIPANT_CACHE_VERSION);
      if (version === PARTICIPANT_CACHE_VERSION) return;
      const keys = await asyncStorage.getAllKeys();
      for (const key of keys) {
        if (!key.startsWith('participants_')) continue;
        const cached = await asyncStorage.get<Participant[]>(key);
        if (Array.isArray(cached)) {
          await asyncStorage.set(key, slimParticipants(cached));
        } else {
          await asyncStorage.remove(key);
        }
      }
      await asyncStorage.set(STORAGE_KEYS.PARTICIPANT_CACHE_VERSION, PARTICIPANT_CACHE_VERSION);
    })().catch(error => {
      this.participantCacheMigration = null;
      console.warn('[Sync] Participant cache migration failed:', error);
    });
    return this.participantCacheMigration;
  }

  constructor() {
    // The waiting-scans count is part of the status every screen shows.
    offlineScans.subscribe(() => {
      void this.notifyListeners().catch(() => undefined);
    });
  }

  getCacheGeneration(): number {
    return this.cacheGeneration;
  }

  private enqueueCacheWrite(
    generation: number,
    operation: () => Promise<void>
  ): Promise<void> {
    const next = this.cacheWriteQueue.catch(() => undefined).then(async () => {
      if (generation !== this.cacheGeneration) return;
      await operation();
    });
    this.cacheWriteQueue = next.catch(() => undefined);
    return next;
  }

  private enqueueParticipantCache<T>(
    eventId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.participantCacheQueues.get(eventId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    const tracked = next.finally(() => {
      if (this.participantCacheQueues.get(eventId) === tracked) {
        this.participantCacheQueues.delete(eventId);
      }
    });
    this.participantCacheQueues.set(eventId, tracked);
    return tracked;
  }

  async getStatus(): Promise<SyncStatus> {
    const [netInfo, lastSyncAt, pendingScans] = await Promise.all([
      NetInfo.fetch(),
      asyncStorage.get<string>(STORAGE_KEYS.LAST_SYNC),
      offlineScans.pendingCount(),
    ]);

    return {
      isOnline: netInfo.isConnected ?? false,
      isSyncing: this.isSyncing,
      pendingScans,
      lastSyncAt,
    };
  }

  subscribe(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async notifyListeners(): Promise<void> {
    const status = await this.getStatus();
    this.listeners.forEach(listener => listener(status));
  }

  async cacheEvents(
    events: Event[],
    generation = this.cacheGeneration
  ): Promise<void> {
    await this.enqueueCacheWrite(generation, () =>
      asyncStorage.set(STORAGE_KEYS.EVENTS, events)
    );
  }

  async cacheTickets(
    userId: string,
    tickets: Ticket[],
    generation = this.cacheGeneration
  ): Promise<void> {
    await this.enqueueCacheWrite(generation, () =>
      asyncStorage.set(STORAGE_KEYS.TICKETS, { userId, tickets })
    );
  }

  /** The user's saved tickets; none if they were saved for someone else. */
  async getCachedTickets(userId: string): Promise<Ticket[]> {
    const cached = await asyncStorage.get<{ userId: string; tickets: Ticket[] }>(STORAGE_KEYS.TICKETS);
    return cached?.userId === userId && Array.isArray(cached.tickets) ? cached.tickets : [];
  }

  async getCachedEvents(): Promise<Event[]> {
    const events = (await asyncStorage.get<Event[]>(STORAGE_KEYS.EVENTS)) ?? [];
    forbiddenParticipants.applyEventRoles(events);
    return events;
  }

  private rememberRoster(eventId: string, generation: number, participants: Participant[]): void {
    if (generation === this.cacheGeneration) this.rosters.set(eventId, participants);
  }

  private async writeRoster(
    eventId: string,
    generation: number,
    participants: Participant[]
  ): Promise<void> {
    await asyncStorage.set(STORAGE_KEYS.PARTICIPANTS(eventId), participants);
    this.rememberRoster(eventId, generation, participants);
  }

  async cacheParticipants(eventId: string, participants: Participant[]): Promise<void> {
    const generation = this.cacheGeneration;
    await this.enqueueParticipantCache(eventId, async () => {
      await this.migrateParticipantCache();
      if (generation !== this.cacheGeneration) return;
      await this.writeRoster(eventId, generation, slimParticipants(participants));
    });
  }

  /**
   * The event's cached roster. Read from storage once, then kept in memory.
   * Treat the array as read-only: it's shared until the next change.
   */
  /**
   * The event's roster if it's already in memory (read or written this
   * session), without waiting on storage; else undefined.
   */
  peekCachedParticipants(eventId: string): Participant[] | undefined {
    return this.rosters.get(eventId);
  }

  async getCachedParticipants(eventId: string): Promise<Participant[]> {
    const remembered = this.rosters.get(eventId);
    if (remembered) return remembered;
    const generation = this.cacheGeneration;
    await this.migrateParticipantCache();
    const cached = await asyncStorage.get<Participant[]>(STORAGE_KEYS.PARTICIPANTS(eventId));
    // A write that landed while this read was in flight is newer.
    const written = this.rosters.get(eventId);
    if (written) return written;
    const participants = Array.isArray(cached) ? slimParticipants(cached) : [];
    this.rememberRoster(eventId, generation, participants);
    return participants;
  }

  async cacheConfirmedParticipant(
    eventId: string,
    incoming: ParticipantUpdate
  ): Promise<Participant> {
    const generation = this.cacheGeneration;
    return this.enqueueParticipantCache(eventId, async () => {
      if (generation !== this.cacheGeneration) {
        throw new Error('Participant cache was cleared');
      }
      const cached = await this.getCachedParticipants(eventId);
      const current = cached.find(
        participant => participant.participant_event_id === incoming.participant_event_id
      );
      const merged = mergeParticipant(current, incoming);
      const participants = current
        ? cached.map(participant =>
            participant.participant_event_id === merged.participant_event_id ? merged : participant
          )
        : [...cached, merged];

      // The rest of the roster is already slim.
      const slimMerged = slimParticipant(merged);
      await this.writeRoster(
        eventId,
        generation,
        participants.map(participant => participant === merged ? slimMerged : participant)
      );
      return merged;
    });
  }

  private async mergeParticipantPage(
    eventId: string,
    incoming: Participant[],
    syncedAt: string,
    generation: number
  ): Promise<Participant[]> {
    return this.enqueueParticipantCache(eventId, async () => {
      if (generation !== this.cacheGeneration) {
        return this.getCachedParticipants(eventId);
      }
      const latest = await this.getCachedParticipants(eventId);
      // Nothing changed since the last sync: keep the stored roster (and
      // hand back the same array), only moving the cursor on.
      let participants = latest;
      if (incoming.length > 0) {
        // Untouched entries are already slim and keep their identity.
        const touched = new Set(incoming.map(item => item.participant_event_id));
        participants = mergeParticipants(latest, incoming).map(item =>
          touched.has(item.participant_event_id) ? slimParticipant(item) : item
        );
        await this.writeRoster(eventId, generation, participants);
      }
      if (syncedAt) {
        await asyncStorage.set(
          STORAGE_KEYS.PARTICIPANT_SYNC_CURSOR(eventId),
          syncedAt
        );
      }
      return participants;
    });
  }

  private async getLatestCachedParticipants(
    eventId: string,
    generation: number
  ): Promise<Participant[]> {
    return this.enqueueParticipantCache(eventId, async () => {
      if (generation !== this.cacheGeneration) return [];
      return this.getCachedParticipants(eventId);
    });
  }

  async cacheScanContexts(
    eventId: string,
    contexts: ScanContext[],
    generation = this.cacheGeneration
  ): Promise<void> {
    await this.enqueueCacheWrite(generation, () =>
      asyncStorage.set(STORAGE_KEYS.SCAN_CONTEXTS(eventId), contexts)
    );
  }

  async getCachedScanContexts(eventId: string): Promise<ScanContext[]> {
    return (await asyncStorage.get<ScanContext[]>(STORAGE_KEYS.SCAN_CONTEXTS(eventId))) ?? [];
  }

  async setCurrentEvent(
    event: Event | null,
    generation = this.cacheGeneration
  ): Promise<void> {
    await this.enqueueCacheWrite(generation, async () => {
      if (!event) {
        await asyncStorage.remove(STORAGE_KEYS.CURRENT_EVENT);
        return;
      }
      await asyncStorage.set(STORAGE_KEYS.CURRENT_EVENT, event);
      await this.pruneOtherEventScans(event.id);
    });
  }

  /**
   * The scan list is only kept to merge the next incremental pull into, so
   * other events' copies are dead weight that would otherwise pile up, one
   * per event ever opened. Their cursors go with them so coming back to an
   * event starts with a full pull.
   */
  private async pruneOtherEventScans(currentEventId: string): Promise<void> {
    const keep = new Set([
      STORAGE_KEYS.SCANS(currentEventId),
      STORAGE_KEYS.SCAN_SYNC_CURSOR(currentEventId),
    ]);
    const keys = await asyncStorage.getAllKeys();
    for (const key of keys) {
      if ((key.startsWith('scans_') || key.startsWith('scan_sync_cursor_')) && !keep.has(key)) {
        await asyncStorage.remove(key);
      }
    }
  }

  async getCurrentEvent(): Promise<Event | null> {
    return asyncStorage.get<Event>(STORAGE_KEYS.CURRENT_EVENT);
  }

  async getCachedScans(eventId: string): Promise<RemoteScan[]> {
    return (await asyncStorage.get<RemoteScan[]>(STORAGE_KEYS.SCANS(eventId))) ?? [];
  }

  async getScanSyncCursor(eventId: string): Promise<string | null> {
    return asyncStorage.get<string>(STORAGE_KEYS.SCAN_SYNC_CURSOR(eventId));
  }

  /**
   * Incrementally sync scans from the server.
   *
   * When a cursor is stored, pages through GET /scans?since=<cursor> until
   * has_more is false, following synced_at as the next cursor. Pages within
   * a window are oldest-first; merging is by scan id, so ordering and
   * boundary-scan re-delivery are both harmless. The cursor is kept as the
   * verbatim server string to preserve fractional seconds.
   */
  async syncScans(
    eventId: string,
    generation = this.cacheGeneration
  ): Promise<RemoteScan[]> {
    const cached = await this.getCachedScans(eventId);
    const byId = new Map(cached.map(s => [s.id, s]));

    let cursor = await this.getScanSyncCursor(eventId);
    let hasMore = true;

    for (let page = 0; hasMore && page < MAX_SCAN_SYNC_PAGES; page++) {
      const response = await api.getScans(eventId, cursor ?? undefined);

      for (const scan of response.scans) {
        byId.set(scan.id, scan);
      }

      hasMore = !!cursor && response.has_more;
      if (response.synced_at) {
        if (hasMore && response.synced_at === cursor) {
          // Cursor didn't advance; bail rather than loop forever.
          break;
        }
        cursor = response.synced_at;
      } else {
        break;
      }
    }

    const scans = [...byId.values()];
    await this.enqueueCacheWrite(generation, async () => {
      await asyncStorage.set(STORAGE_KEYS.SCANS(eventId), scans);
      if (cursor) {
        await asyncStorage.set(STORAGE_KEYS.SCAN_SYNC_CURSOR(eventId), cursor);
      }
    });
    return scans;
  }

  /**
   * Sends the signed-in user's queued scans for every event, waiting at most
   * `timeoutMs` (the flush carries on in the background after that). Resolves
   * with how many are still waiting.
   */
  async flushQueuedScans(timeoutMs?: number): Promise<number> {
    const flush = offlineScans.flush();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (timeoutMs === undefined) {
        await flush;
      } else {
        await Promise.race([
          flush,
          new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
      }
    } catch (error) {
      console.warn('[Sync] Scan queue flush failed:', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return offlineScans.pendingCount();
  }

  /**
   * Sends every queued scan (all events, not just this one), then pulls the
   * event list and, given an event, its roster and scans.
   */
  async syncAll(eventId?: string | null): Promise<void> {
    const generation = this.cacheGeneration;
    const netInfo = await NetInfo.fetch();
    if (!netInfo.isConnected) {
      throw new Error('No network connection');
    }

    this.isSyncing = true;
    await this.notifyListeners();

    try {
      // Push this device's offline scans before pulling, so the pulled
      // roster and scan list already include them. The pending count covers
      // every event, so the flush does too.
      await this.flushQueuedScans();

      const [events] = await Promise.all([
        api.getEvents(),
        eventId ? this.refreshParticipants(eventId, generation) : Promise.resolve([]),
      ]);

      await this.cacheEvents(events, generation);

      if (eventId) {
        try {
          await this.syncScans(eventId, generation);
        } catch (error) {
          console.warn('[Sync] Scan sync failed:', error);
        }
      }

      await this.enqueueCacheWrite(generation, () =>
        asyncStorage.set(STORAGE_KEYS.LAST_SYNC, new Date().toISOString())
      );
    } finally {
      this.isSyncing = false;
      await this.notifyListeners();
    }
  }

  /**
   * @param options.probeForbidden Ask again even for an event already known to
   *   refuse participants. Set only for an explicit, user-initiated refresh:
   *   it's the escape hatch for a server that reports no role, where a granted
   *   role would otherwise never be noticed.
   */
  async refreshParticipants(
    eventId: string,
    generation = this.cacheGeneration,
    options: { probeForbidden?: boolean } = {}
  ): Promise<Participant[]> {
    // A role without participant access gets the same answer every time, so
    // background sync must not keep asking. One user-initiated pull may.
    if (forbiddenParticipants.has(eventId) && !options.probeForbidden) {
      return this.getLatestCachedParticipants(eventId, generation);
    }

    const netInfo = await NetInfo.fetch();
    if (!netInfo.isConnected) {
      return this.getLatestCachedParticipants(eventId, generation);
    }

    try {
      const cursor = await asyncStorage.get<string>(STORAGE_KEYS.PARTICIPANT_SYNC_CURSOR(eventId));
      const response = await api.getParticipants(eventId, cursor ?? undefined);
      return this.mergeParticipantPage(
        eventId,
        response.participants,
        response.synced_at,
        generation
      );
    } catch {
      return this.getLatestCachedParticipants(eventId, generation);
    }
  }

  /**
   * Sign-out: wipes every cached roster, scan list, event and the current
   * event. Queued scans are deleted too unless `keepQueuedScans` is set (an
   * expired session): then they stay, tagged with their user, and are sent
   * only if that same user signs back in.
   */
  async clear({ keepQueuedScans = false }: { keepQueuedScans?: boolean } = {}): Promise<void> {
    this.cacheGeneration += 1;
    if (!keepQueuedScans) {
      await offlineScans.clear().catch(error => console.warn('[Sync] Offline scans clear failed:', error));
    }
    offlineScans.setUser(null);
    this.rosters.clear();
    forbiddenParticipants.reset();
    await Promise.allSettled(this.participantCacheQueues.values());
    this.participantCacheQueues.clear();
    const clearOperation = this.cacheWriteQueue.catch(() => undefined).then(async () => {
      const keys = await asyncStorage.getAllKeys();
      for (const key of keys) {
        if (
          key.startsWith('participants_') ||
          key.startsWith('scans_') ||
          key.startsWith('scan_sync_cursor_') ||
          key.startsWith('participant_sync_cursor_') ||
          key.startsWith('scan_contexts_') ||
          key.startsWith('checkin_codes_') ||
          // The People tab's working filters: whoever signs in next starts
          // from the full list. Saved views stay.
          key.startsWith('participant_filter_state_') ||
          key === STORAGE_KEYS.LAST_SYNC ||
          key === STORAGE_KEYS.EVENTS ||
          key === STORAGE_KEYS.TICKETS ||
          key === STORAGE_KEYS.TICKET_ACTIVITY ||
          key === STORAGE_KEYS.CURRENT_EVENT
        ) {
          await asyncStorage.remove(key);
        }
      }
    });
    this.cacheWriteQueue = clearOperation.catch(() => undefined);
    await clearOperation;
    await this.notifyListeners();
  }
}

export const syncService = new SyncService();
