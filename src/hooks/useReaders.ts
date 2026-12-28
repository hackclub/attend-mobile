import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import { READERS_POLL_INTERVAL_MS, isNotFound } from '../services/readers';
import type { Reader } from '../types';

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RETRY_DELAY_MS = 60_000;

/** How long to wait before asking again, backing off while requests fail. */
export function nextReadersDelay(intervalMs: number, consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return intervalMs;
  return Math.min(intervalMs * 2 ** Math.min(consecutiveFailures, 10), MAX_RETRY_DELAY_MS);
}

interface Answer<T> {
  /** What the answer is to: an event, or one of its readers. */
  key: string;
  /** Whether Attend has answered at all. */
  answered: boolean;
  value: T | null;
  /** When Attend last answered, as Date.now(). */
  loadedAt: number | null;
  /** Why the latest request failed, or null when it didn't. */
  error: unknown;
}

function noAnswer<T>(key: string): Answer<T> {
  return { key, answered: false, value: null, loadedAt: null, error: null };
}

type Load<T> = (request: { signal: AbortSignal; timeoutMs: number }) => Promise<T>;

/**
 * Something Attend is asked for again every few seconds while `active`.
 *
 * A failed request keeps the last answer and reports the failure beside it,
 * so a screen can say what it shows is old instead of showing nothing. An
 * answer to another question (`key`) is never shown, not even for the render
 * before it is cleared.
 */
function usePolled<T>(key: string, load: Load<T> | null, active: boolean, intervalMs: number) {
  const [state, setState] = useState<Answer<T>>(() => noAnswer(key));
  const stateRef = useRef(state);
  const kickRef = useRef<(() => void) | null>(null);

  const update = useCallback((next: Answer<T>) => {
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (stateRef.current.key !== key) update(noAnswer(key));
    if (!active || !load) return;

    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let failures = 0;

    const schedule = (delay: number) => {
      if (stopped) return;
      timer = setTimeout(() => void ask(), delay);
    };

    const ask = async () => {
      timer = null;
      inFlight = true;
      controller = new AbortController();
      try {
        const value = await load({ signal: controller.signal, timeoutMs: REQUEST_TIMEOUT_MS });
        if (stopped) return;
        failures = 0;
        update({ key, answered: true, value, loadedAt: Date.now(), error: null });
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
      void ask();
    };
    void ask();

    return () => {
      stopped = true;
      kickRef.current = null;
      if (timer) clearTimeout(timer);
      controller?.abort();
    };
  }, [active, intervalMs, key, load, update]);

  /** Ask now, without waiting for the next round. */
  const refresh = useCallback(() => kickRef.current?.(), []);

  /** Changes the answer held, for what Attend just returned to another request. */
  const amend = useCallback(
    (change: (current: Answer<T>) => Answer<T>) => {
      const next = change(stateRef.current);
      if (next !== stateRef.current) update(next);
    },
    [update]
  );

  return { state: state.key === key ? state : null, refresh, amend };
}

interface ReadersOptions {
  eventId: string | null | undefined;
  /** Ask only while this is true: screen focused, app in the foreground. */
  active: boolean;
  intervalMs?: number;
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
  const load = useMemo<Load<Reader[]> | null>(
    () => (eventId ? request => api.getReaders(eventId, request) : null),
    [eventId]
  );
  const { state, refresh, amend } = usePolled(key, load, active, intervalMs);

  /** Shows a reader as Attend just returned it, without waiting to be told again. */
  const put = useCallback(
    (reader: Reader) =>
      amend(current => {
        if (current.key !== reader.event_id || !current.value) return current;
        const known = current.value.some(item => item.id === reader.id);
        return {
          ...current,
          value: known
            ? current.value.map(item => (item.id === reader.id ? reader : item))
            : [...current.value, reader],
        };
      }),
    [amend]
  );

  /** Drops a reader that was just unpaired or moved to another event. */
  const remove = useCallback(
    (readerId: string) =>
      amend(current =>
        current.value ? { ...current, value: current.value.filter(item => item.id !== readerId) } : current
      ),
    [amend]
  );

  return useMemo(
    () => ({
      readers: state?.value ?? null,
      loadedAt: state?.loadedAt ?? null,
      error: state?.error ?? null,
      refresh,
      put,
      remove,
    }),
    [state?.value, state?.loadedAt, state?.error, refresh, put, remove]
  );
}

interface ReaderOptions {
  eventId: string | null | undefined;
  readerId: string;
  /** Ask only while this is true: screen focused, app in the foreground. */
  active: boolean;
  /**
   * Whether this Attend answers for one reader. One that doesn't is asked
   * for the event's readers, and the reader is found among them.
   */
  single: boolean;
  intervalMs?: number;
}

/**
 * One paired check-in reader and what it last reported, asked for again
 * every few seconds while `active`.
 *
 * `reader` is null until Attend has answered, and null with `gone` once it
 * says the reader isn't this event's: unpaired, or moved to another event.
 * A request that fails any other way keeps the last answer and reports the
 * failure beside it.
 */
export function useReader({
  eventId,
  readerId,
  active,
  single,
  intervalMs = READERS_POLL_INTERVAL_MS,
}: ReaderOptions) {
  const key = `${eventId ?? ''}|${readerId}`;
  const load = useMemo<Load<Reader | null> | null>(() => {
    if (!eventId) return null;
    if (!single) {
      return async request =>
        (await api.getReaders(eventId, request)).find(item => item.id === readerId) ?? null;
    }
    return async request => {
      try {
        return await api.getReader(eventId, readerId, request);
      } catch (error) {
        // Attend's answer for a reader that is no longer this event's.
        if (isNotFound(error)) return null;
        throw error;
      }
    };
  }, [eventId, readerId, single]);
  const { state, refresh, amend } = usePolled(key, load, active, intervalMs);

  /** Shows the reader as Attend just returned it, without waiting to be told again. */
  const put = useCallback(
    (reader: Reader) =>
      amend(current =>
        reader.id === readerId && current.key === `${reader.event_id}|${readerId}`
          ? { ...current, answered: true, value: reader }
          : current
      ),
    [amend, readerId]
  );

  const reader = state?.value ?? null;
  const gone = !!state?.answered && reader === null;
  const loadedAt = state?.loadedAt ?? null;
  const error = state?.error ?? null;
  return useMemo(
    // `gone`: Attend answered, and the reader isn't this event's.
    () => ({ reader, gone, loadedAt, error, refresh, put }),
    [reader, gone, loadedAt, error, refresh, put]
  );
}
