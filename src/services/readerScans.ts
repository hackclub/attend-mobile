// PROXmobil3 check-in readers are told apart by the id they give each scan:
// Attend's scan records have no field for the device that made them, so the
// reader's firmware sets `client_scan_id` to "pm3:<reader>:<uuid>". <reader>
// is the reader's name as a slug. Scans from phones and the web have other
// ids, or none.

export const READER_SCAN_PREFIX = 'pm3';
export const READER_SLUG_MAX_LENGTH = 32;

// Lower-case a-z, 0-9 and single dashes, never at either end.
const READER_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ReaderScanId {
  /** The reader's slug, e.g. "door-1". */
  reader: string;
  /** The rest of the id, which names the one scan. */
  scanId: string;
}

/** Whether this is a slug a reader could scan under, as Attend checks it. */
export function isReaderSlug(value: string | null | undefined): value is string {
  return !!value && value.length <= READER_SLUG_MAX_LENGTH && READER_SLUG.test(value);
}

/** Reads a reader's scan id. Null for a scan a reader didn't make. */
export function parseReaderScanId(clientScanId?: string | null): ReaderScanId | null {
  if (!clientScanId) return null;
  const [prefix, reader, ...rest] = clientScanId.split(':');
  const scanId = rest.join(':');
  if (prefix !== READER_SCAN_PREFIX || !reader || !scanId) return null;
  if (!isReaderSlug(reader)) return null;
  if (/\s/.test(scanId)) return null;
  return { reader, scanId };
}

// The firmware lower-cases one character at a time, which turns "İ" into a
// plain "i". JavaScript's toLowerCase adds a combining dot to it instead.
const DOTTED_CAPITAL_I = '\u0130';

/**
 * The slug a reader makes of its name, as the firmware's `slug` does: lower
 * case, anything but a-z and 0-9 becomes a single dash, none at either end,
 * at most 32 characters. Empty for a blank name: such a reader goes by its
 * hostname, which this app can't know.
 */
export function readerSlug(name: string): string {
  let slug = '';
  for (const character of name.trim()) {
    const lower = character === DOTTED_CAPITAL_I ? 'i' : character.toLowerCase();
    if (/^[a-z0-9]$/.test(lower)) {
      slug += lower;
    } else if (slug.length > 0 && !slug.endsWith('-')) {
      slug += '-';
    }
  }
  slug = slug.replace(/-+$/, '');
  if (slug.length > READER_SLUG_MAX_LENGTH) {
    slug = slug.slice(0, READER_SLUG_MAX_LENGTH).replace(/-+$/, '');
  }
  // A name with nothing usable in it, such as "🚪", still has to be called
  // something.
  if (slug === '' && name.trim() !== '') return 'reader';
  return slug;
}
