import { asyncStorage, STORAGE_KEYS } from './storage';
import { readerSlug } from './readerScans';
import { normalizeReaderName } from './readerSetup';

// What this device remembers about check-in readers between visits: the
// names staff gave them, and what the monitor was last following. None of it
// is secret; the setup key is, and lives in secureStorage instead.

/** Reader names by the slug each reader puts in its scans. */
export type ReaderNames = Record<string, string>;

export interface ReaderMonitorView {
  /** The reader being followed, by its key (see readerFeed). Null follows every reader. */
  reader: string | null;
  /** Null follows every scan point. */
  scanContextId: string | null;
}

/**
 * Adds a name staff just put in a setup code. The reader will report its
 * scans under the name's slug, which is how the monitor finds the name again.
 */
export function withReaderName(names: ReaderNames, name: string): ReaderNames {
  const kept = normalizeReaderName(name);
  const slug = readerSlug(kept);
  if (!slug || names[slug] === kept) return names;
  return { ...names, [slug]: kept };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Object.values(value).every(item => typeof item === 'string')
  );
}

export async function getReaderNames(eventId: string): Promise<ReaderNames> {
  const stored = await asyncStorage.get<unknown>(STORAGE_KEYS.READER_NAMES(eventId)).catch(() => null);
  return isStringRecord(stored) ? stored : {};
}

export async function rememberReaderName(eventId: string, name: string): Promise<ReaderNames> {
  const current = await getReaderNames(eventId);
  const next = withReaderName(current, name);
  if (next !== current) await asyncStorage.set(STORAGE_KEYS.READER_NAMES(eventId), next);
  return next;
}

export async function getReaderMonitorView(eventId: string): Promise<ReaderMonitorView | null> {
  const stored = await asyncStorage
    .get<Partial<ReaderMonitorView>>(STORAGE_KEYS.READER_MONITOR_VIEW(eventId))
    .catch(() => null);
  if (!stored || typeof stored !== 'object') return null;
  return {
    reader: typeof stored.reader === 'string' && stored.reader ? stored.reader : null,
    scanContextId:
      typeof stored.scanContextId === 'string' && stored.scanContextId ? stored.scanContextId : null,
  };
}

export async function setReaderMonitorView(eventId: string, view: ReaderMonitorView): Promise<void> {
  await asyncStorage.set(STORAGE_KEYS.READER_MONITOR_VIEW(eventId), view);
}
