import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import { READERS_POLL_INTERVAL_MS } from '../services/readers';
import type { Reader } from '../types';

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RETRY_DELAY_MS = 60_000;

interface ReadersOptions {
  eventId: string | null | undefined;
  /** Ask only while this is true: screen focused, app in the foreground. */
  active: boolean;
  intervalMs?: number;
}

interface ReadersState {
  eventId: string;
  /** Null until Attend has answered once. */
  readers: Reader[] | null;
  /** When Attend last answered, as Date.now(). */
  loadedAt: number | null;
  /** Why the latest request failed, or null when it didn't. */
  error: unknown;
}

function emptyState(eventId: string): ReadersState {
  return { eventId, readers: null, loadedAt: null, error: null };
}

/** How long to wait before asking again, backing off while requests fail. */
export function nextReadersDelay(intervalMs: number, consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return intervalMs;
  return Math.min(intervalMs * 2 ** Math.min(consecutiveFailures, 10), MAX_RETRY_DELAY_MS);
}

/**
 * An event's paired check-in readers and what each last reported, asked for
 * again every few seconds while `active`, since "online" is only true of the
 * moment Attend said it.
 *
 * A failed request keeps the last answer and reports the failure beside it,
 * so a screen can say its list is old instead of showing none.
 */
export function useReaders({ eventId, active, intervalMs = READERS_POLL_INTERVAL_MS }: ReadersOptions) {
  const key = eventId ?? '';
  const [state, setState] = useState<ReadersState>(() => emptyState(key));
  const stateRef = useRef(state);
  const kickRef = useRef<(() => void) | null>(null);

  const update = useCallback((next: ReadersState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    // Another event's readers are never this event's.
    if (stateRef.current.eventId !== key) update(emptyState(key));
    if (!active || !eventId) return;

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = 0;

    const schedule = (delay: number) => {
      if (stopped) return;
      timer = setTimeout(() => void load(), delay);
    };

    const load = async () => {
      timer = null;
      inFlight = true;
      controller = new AbortController();
      try {
        const readers = await api.getReaders(eventId, {
          signal: controller.signal,
          timeoutMs: REQUEST_TIMEOUT_MS,
        });
        if (stopped) return;
        failures = 0;
        update({ eventId: key, readers, loadedAt: Date.now(), error: null });
      } catch (error) {
        if (stopped) return;
        failures += 1;
        update({ ...stateRef.current, error });
      } finally {
        inFlight = false;
      }
      schedule(nextReadersDelay(intervalMs, failures));
    };

    kickRef.current = () => {
      if (stopped || inFlight) return;
      if (timer) clearTimeout(timer);
      void load();
    };
    void load();

    return () => {
      stopped = true;
      kickRef.current = null;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [active, eventId, intervalMs, key, update]);

  /** Ask now, without waiting for the next round. */
  const refresh = useCallback(() => kickRef.current?.(), []);

  /** Shows a reader as Attend just returned it, without waiting to be told again. */
  const put = useCallback(
    (reader: Reader) => {
      const current = stateRef.current;
      if (current.eventId !== reader.event_id || !current.readers) return;
      const known = current.readers.some(item => item.id === reader.id);
      update({
        ...current,
        readers: known
          ? current.readers.map(item => (item.id === reader.id ? reader : item))
          : [...current.readers, reader],
      });
    },
    [update]
  );

  /** Drops a reader that was just unpaired or moved to another event. */
  const remove = useCallback(
    (readerId: string) => {
      const current = stateRef.current;
      if (!current.readers) return;
      update({ ...current, readers: current.readers.filter(item => item.id !== readerId) });
    },
    [update]
  );

  // Never another event's readers, not even for the render before they clear.
  const current = state.eventId === key ? state : null;
  return useMemo(
    () => ({
      readers: current?.readers ?? null,
      loadedAt: current?.loadedAt ?? null,
      error: current?.error ?? null,
      refresh,
      put,
      remove,
    }),
    [current?.readers, current?.loadedAt, current?.error, refresh, put, remove]
  );
}
