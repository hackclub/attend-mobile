import NetInfo from '@react-native-community/netinfo';
import { asyncStorage, STORAGE_KEYS } from './storage';
import { api, ApiError } from './api';
import { forbiddenParticipants } from './eventAccess';
import { offlineScans } from './offlineScans';
import { mergeParticipants, mergeScannedParticipant, type ParticipantUpdate } from './participantIndex';
import type { Event, Participant, RemoteScan, ScanContext } from '../types';

// Upper bound on pages per sync pass; at 500 scans/page this covers 50k
// scans while still terminating if the server misbehaves.
const MAX_SCAN_SYNC_PAGES = 100;

// Incremental syncs only bring people whose registration changed, so a change
// of role would leave everyone else's cached record as it was. Fetching the
// whole roster this often bounds that.
const FULL_ROSTER_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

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

  constructor() {
    // The waiting-scans count is part of the status every screen shows.
    offlineScans.subscribe(() => {
      void this.notifyListeners();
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
    const netInfo = await NetInfo.fetch();
    const lastSyncAt = await asyncStorage.get<string>(STORAGE_KEYS.LAST_SYNC);

    return {
      isOnline: netInfo.isConnected ?? false,
      isSyncing: this.isSyncing,
      pendingScans: await offlineScans.pendingCount(),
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

  async getCachedEvents(): Promise<Event[]> {
    const events = (await asyncStorage.get<Event[]>(STORAGE_KEYS.EVENTS)) ?? [];
    forbiddenParticipants.applyEventRoles(events);
    return events;
  }

  async cacheParticipants(eventId: string, participants: Participant[]): Promise<void> {
    const generation = this.cacheGeneration;
    await this.enqueueParticipantCache(eventId, async () => {
      if (generation !== this.cacheGeneration) return;
      await asyncStorage.set(STORAGE_KEYS.PARTICIPANTS(eventId), participants);
    });
  }

  async getCachedParticipants(eventId: string): Promise<Participant[]> {
    return (await asyncStorage.get<Participant[]>(STORAGE_KEYS.PARTICIPANTS(eventId))) ?? [];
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
      const merged = mergeScannedParticipant(current, incoming);
      const participants = current
        ? cached.map(participant =>
            participant.participant_event_id === merged.participant_event_id ? merged : participant
          )
        : [...cached, merged];

      await asyncStorage.set(STORAGE_KEYS.PARTICIPANTS(eventId), participants);
      return merged;
    });
  }

  private async mergeParticipantPage(
    eventId: string,
    incoming: Participant[],
    syncedAt: string,
    generation: number,
    isFullRoster: boolean
  ): Promise<Participant[]> {
    return this.enqueueParticipantCache(eventId, async () => {
      if (generation !== this.cacheGeneration) {
        return this.getCachedParticipants(eventId);
      }
      const latest = await this.getCachedParticipants(eventId);
      const participants = mergeParticipants(latest, incoming);
      await asyncStorage.set(STORAGE_KEYS.PARTICIPANTS(eventId), participants);
      if (syncedAt) {
        await asyncStorage.set(
          STORAGE_KEYS.PARTICIPANT_SYNC_CURSOR(eventId),
          syncedAt
        );
      }
      if (isFullRoster) {
        await asyncStorage.set(STORAGE_KEYS.PARTICIPANT_FULL_SYNC(eventId), Date.now());
      }
      return participants;
    });
  }

  private async fullRosterSyncDue(eventId: string): Promise<boolean> {
    const last = await asyncStorage.get<number>(STORAGE_KEYS.PARTICIPANT_FULL_SYNC(eventId));
    if (last === null) return true;
    const age = Date.now() - last;
    return age < 0 || age >= FULL_ROSTER_SYNC_INTERVAL_MS;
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
    await this.enqueueCacheWrite(generation, () => event
      ? asyncStorage.set(STORAGE_KEYS.CURRENT_EVENT, event)
      : asyncStorage.remove(STORAGE_KEYS.CURRENT_EVENT)
    );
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
   * When Attend last answered with this event's roster: the server's own
   * `synced_at` from the last fetch that succeeded. Null if none ever has.
   */
  async getParticipantsSyncedAt(eventId: string): Promise<string | null> {
    return asyncStorage.get<string>(STORAGE_KEYS.PARTICIPANT_SYNC_CURSOR(eventId));
  }

  /**
   * Incrementally sync scans from the server.
   *
   * When a cursor is stored, pages through GET /scans?since=<cursor> until
   * has_more is false, following synced_at as the next cursor. Pages within
   * a window are oldest-first; merging is by scan id, so ordering and
   * boundary-scan re-delivery are both harmless. The cursor is kept as the
   * verbatim server string to preserve fractional seconds. A page also lists
   * the scans deleted since the cursor, which leave the cache.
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
      // Scans deleted since the last sync (undone, mostly). Only an Attend
      // that lists them sends any.
      for (const id of response.removed_scan_ids ?? []) {
        byId.delete(id);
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

  async syncAll(eventId: string): Promise<void> {
    const generation = this.cacheGeneration;
    const netInfo = await NetInfo.fetch();
    if (!netInfo.isConnected) {
      throw new Error('No network connection');
    }

    this.isSyncing = true;
    await this.notifyListeners();

    try {
      // Before pulling scans down, so the ones made offline come back with them.
      await offlineScans.flush();
      const [events] = await Promise.all([
        api.getEvents(),
        this.refreshParticipants(eventId, generation),
      ]);

      await this.cacheEvents(events, generation);

      try {
        await this.syncScans(eventId, generation);
      } catch (error) {
        console.warn('[Sync] Scan sync failed:', error);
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
      let since = await this.fullRosterSyncDue(eventId) ? undefined : cursor ?? undefined;
      let response;
      try {
        response = await api.getParticipants(eventId, since);
      } catch (error) {
        // A whole roster may be too much for a weak connection; still bring
        // in what changed, and try the full one again next time.
        const refused = error instanceof ApiError && (error.isForbidden || error.isUnauthorized);
        if (since || !cursor || refused) throw error;
        since = cursor;
        response = await api.getParticipants(eventId, since);
      }
      return this.mergeParticipantPage(
        eventId,
        response.participants,
        response.synced_at,
        generation,
        since === undefined
      );
    } catch {
      return this.getLatestCachedParticipants(eventId, generation);
    }
  }

  /**
   * @param options.keepPendingScans Leave scans that haven't been sent yet on
   *   the device. For a session that ended by itself: they're stored against
   *   the person who made them, and go out once they sign in again.
   */
  async clear(options: { keepPendingScans?: boolean } = {}): Promise<void> {
    this.cacheGeneration += 1;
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
          key.startsWith('participant_full_sync_') ||
          key.startsWith('scan_contexts_') ||
          key.startsWith('checkin_codes_') ||
          key.startsWith('reader_names_') ||
          key.startsWith('reader_monitor_view_') ||
          (key === STORAGE_KEYS.PENDING_SCANS && !options.keepPendingScans) ||
          key === STORAGE_KEYS.LAST_SYNC ||
          key === STORAGE_KEYS.EVENTS ||
          key === STORAGE_KEYS.CURRENT_EVENT
        ) {
          await asyncStorage.remove(key);
        }
      }
    });
    this.cacheWriteQueue = clearOperation.catch(() => undefined);
    await clearOperation;
    if (!options.keepPendingScans) await offlineScans.clear();
    await this.notifyListeners();
  }
}

export const syncService = new SyncService();
