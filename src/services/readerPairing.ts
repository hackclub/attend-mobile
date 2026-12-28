import type { ReaderPairing } from '../types';

// The short code a check-in reader shows while it waits to be paired in
// Attend, and the QR code beside it. A reader starts its own pairing; staff
// read the code off its screen and approve it for an event.

/** Pairing codes are this many characters, shown as XXXX-XXXX. */
export const PAIRING_CODE_LENGTH = 8;

/**
 * The only characters Attend puts in a pairing code. Letters and digits that
 * are easy to mistake for each other are left out.
 */
export const PAIRING_CODE_ALPHABET = 'ACDEFGHJKMNPQRTWXY234679';

/** The path of the page a reader's QR code opens: /readers/pair?code=XXXX-XXXX. */
const PAIRING_PATH = /\/readers\/pair\/?$/;

/** A code as Attend compares it: upper case, with nothing but letters and digits. */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** XXXX-XXXX, for a code of any length up to a whole one. */
export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code).slice(0, PAIRING_CODE_LENGTH);
  return normalized.length > 4 ? `${normalized.slice(0, 4)}-${normalized.slice(4)}` : normalized;
}

/** Whether these characters, already normalized, make a whole pairing code. */
export function isPairingCode(normalized: string): boolean {
  return (
    normalized.length === PAIRING_CODE_LENGTH
    && [...normalized].every(character => PAIRING_CODE_ALPHABET.includes(character))
  );
}

/** The characters typed so far that no pairing code contains. */
export function strangePairingCharacters(input: string): string[] {
  const strange = [...normalizePairingCode(input)].filter(
    character => !PAIRING_CODE_ALPHABET.includes(character)
  );
  return [...new Set(strange)];
}

function queryValue(query: string, name: string): string | null {
  for (const part of query.split('&')) {
    const equals = part.indexOf('=');
    const key = equals === -1 ? part : part.slice(0, equals);
    if (key !== name) continue;
    const raw = equals === -1 ? '' : part.slice(equals + 1);
    try {
      return decodeURIComponent(raw.replace(/\+/g, ' '));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The pairing code in what a camera read off a reader's screen, or in what
 * someone typed, or null when it isn't one.
 *
 * A reader's QR code is the address of Attend's own pairing page with the
 * code in it. Only that page's address counts as a link: a ticket, a setup
 * code or some other site's link that happens to carry a `code` is not a
 * pairing code. The code is looked up on the Attend this app is signed in to
 * whichever host the link names, so the host is not what makes it valid.
 */
export function parsePairingCode(input: string | null | undefined): string | null {
  const text = input?.trim();
  if (!text) return null;

  const link = /^https?:\/\/[^/?#]+([^?#]*)(?:\?([^#]*))?/i.exec(text);
  if (link) {
    if (!PAIRING_PATH.test(link[1])) return null;
    const code = queryValue(link[2] ?? '', 'code');
    if (code === null) return null;
    const normalized = normalizePairingCode(code);
    return isPairingCode(normalized) ? normalized : null;
  }

  // Typed: nothing but the code, with the hyphen or spaces people add.
  if (!/^[A-Za-z0-9\s-]+$/.test(text)) return null;
  const normalized = normalizePairingCode(text);
  return isPairingCode(normalized) ? normalized : null;
}

/** "14 min", "40 s": how long a pairing has left, in words short enough for a line. */
export function formatTimeLeft(seconds: number): string {
  if (seconds <= 0) return 'no time';
  if (seconds < 60) return `${Math.ceil(seconds)} s`;
  return `${Math.ceil(seconds / 60)} min`;
}

/** Whether Attend can be asked to refuse this pairing's code. */
export function canRefusePairing(pairing: Pick<ReaderPairing, 'already_paired'>): boolean {
  // Refusing a code and `already_paired` arrived in Attend together, so a
  // lookup that carries the list, even empty, comes from an Attend that
  // refuses codes. One that doesn't would answer "not found" to a refusal,
  // which says the same as "nothing is waiting with that code".
  return Array.isArray(pairing.already_paired);
}

export interface AlreadyPaired {
  /** "Front door at this event", "Side door at The Great Hackathon". */
  where: string[];
  /** The ones paired to the event the app is on, which it can open. */
  here: { id: string; name: string }[];
}

/**
 * The readers Attend says are already paired with the hardware and serial a
 * pairing reports, or null when it named none.
 *
 * Most likely the same device, about to be listed twice. It is no evidence
 * that the reader asking is that device: the serial is whatever the device
 * said, and anyone can say another reader's.
 */
export function alreadyPaired(
  pairing: Pick<ReaderPairing, 'already_paired'>,
  currentEventId: string | null | undefined
): AlreadyPaired | null {
  const readers = (Array.isArray(pairing.already_paired) ? pairing.already_paired : []).filter(
    reader => !!reader && typeof reader.id === 'string' && !!reader.id
  );
  if (readers.length === 0) return null;
  const here = readers.filter(reader => !!currentEventId && reader.event_id === currentEventId);
  return {
    where: readers.map(reader => {
      const name = reader.name?.trim() || 'An unnamed reader';
      if (here.includes(reader)) return `${name} at this event`;
      return reader.event_name?.trim() ? `${name} at ${reader.event_name.trim()}` : `${name} at another event`;
    }),
    here: here.map(reader => ({ id: reader.id, name: reader.name?.trim() || 'Unnamed reader' })),
  };
}
