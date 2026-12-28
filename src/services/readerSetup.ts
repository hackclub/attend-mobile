// A setup code is a QR code staff hold up to a PROXmobil3 reader's scanner to
// choose its event, scan point and name. The reader has no touchscreen or
// buttons, so this is the only way to set one up without opening it.
//
// The code carries no Attend token: the reader keeps using its own, looks the
// event and scan point up with it, and changes nothing unless both exist.

export const READER_SETUP_VERSION = '1';
// The reader cuts a longer name off at this many bytes, which can split a
// character in two.
export const READER_NAME_MAX_BYTES = 40;
// How long after starting a reader with no setup key accepts a code.
export const READER_SETUP_WINDOW_MINUTES = 10;

function utf8Length(character: string): number {
  const codePoint = character.codePointAt(0) ?? 0;
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

/**
 * A reader name as the reader will keep it: trimmed, and no longer than it
 * has room for, without cutting a character in half.
 */
export function normalizeReaderName(name: string): string {
  let kept = '';
  let bytes = 0;
  for (const character of name.trim()) {
    bytes += utf8Length(character);
    if (bytes > READER_NAME_MAX_BYTES) break;
    kept += character;
  }
  return kept.trim();
}

export interface ReaderSetup {
  eventId: string;
  scanContextId: string;
  name?: string | null;
  /** The reader's setup key. A secret: never log this or the URL built from it. */
  key?: string | null;
}

/**
 * The content of a setup code. Ids, not names, so renaming an event or scan
 * point can't send a reader to the wrong one. `name` and `key` are left out
 * when empty; the reader's own key can't start or end with a space, so
 * neither can this one.
 */
export function buildReaderSetupUrl(setup: ReaderSetup): string {
  const params: [string, string][] = [
    ['v', READER_SETUP_VERSION],
    ['event', setup.eventId],
    ['context', setup.scanContextId],
  ];
  const name = normalizeReaderName(setup.name ?? '');
  if (name) params.push(['name', name]);
  const key = (setup.key ?? '').trim();
  if (key) params.push(['key', key]);

  const query = params
    .map(([param, value]) => `${param}=${encodeURIComponent(value)}`)
    .join('&');
  return `attend://terminal/setup?${query}`;
}
