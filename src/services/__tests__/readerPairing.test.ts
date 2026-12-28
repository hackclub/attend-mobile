import {
  PAIRING_CODE_ALPHABET,
  alreadyPaired,
  canRefusePairing,
  formatPairingCode,
  formatTimeLeft,
  isPairingCode,
  normalizePairingCode,
  parsePairingCode,
  strangePairingCharacters,
} from '../readerPairing';

describe('normalizePairingCode', () => {
  it('ignores case, hyphens and spaces, as Attend does', () => {
    expect(normalizePairingCode('kq7m-2xwp')).toBe('KQ7M2XWP');
    expect(normalizePairingCode(' KQ7M 2XWP ')).toBe('KQ7M2XWP');
    expect(normalizePairingCode('k-q-7-m–2xwp')).toBe('KQ7M2XWP');
    expect(normalizePairingCode('')).toBe('');
  });
});

describe('formatPairingCode', () => {
  it('shows a code the way the reader does', () => {
    expect(formatPairingCode('kq7m2xwp')).toBe('KQ7M-2XWP');
    expect(formatPairingCode('KQ7M-2XWP')).toBe('KQ7M-2XWP');
  });

  it('formats a code that is still being typed', () => {
    expect(formatPairingCode('')).toBe('');
    expect(formatPairingCode('kq')).toBe('KQ');
    expect(formatPairingCode('kq7m')).toBe('KQ7M');
    expect(formatPairingCode('kq7m2')).toBe('KQ7M-2');
  });

  it('stops at a whole code', () => {
    expect(formatPairingCode('KQ7M2XWPAAAA')).toBe('KQ7M-2XWP');
  });
});

describe('isPairingCode', () => {
  it('wants eight characters from the alphabet Attend uses', () => {
    expect(isPairingCode('KQ7M2XWP')).toBe(true);
    expect(isPairingCode(PAIRING_CODE_ALPHABET.slice(0, 8))).toBe(true);
    expect(isPairingCode('KQ7M2XW')).toBe(false);
    expect(isPairingCode('KQ7M2XWPA')).toBe(false);
    // 0, 1, 5, 8, B, I, L, O, S, U, V and Z are never in a code.
    expect(isPairingCode('KQ7M2XW0')).toBe(false);
    expect(isPairingCode('KQ7M2XWB')).toBe(false);
  });
});

describe('strangePairingCharacters', () => {
  it('names what no code contains, once each', () => {
    expect(strangePairingCharacters('KQ7M-2XWP')).toEqual([]);
    expect(strangePairingCharacters('kq0m-2xo0')).toEqual(['0', 'O']);
    expect(strangePairingCharacters('')).toEqual([]);
  });
});

describe('parsePairingCode', () => {
  it('reads a typed code however it is spaced or cased', () => {
    expect(parsePairingCode('KQ7M-2XWP')).toBe('KQ7M2XWP');
    expect(parsePairingCode('kq7m2xwp')).toBe('KQ7M2XWP');
    expect(parsePairingCode('  kq7m 2xwp\n')).toBe('KQ7M2XWP');
  });

  it('reads the link in the QR code on a reader', () => {
    expect(parsePairingCode('https://attend.hackclub.com/readers/pair?code=KQ7M-2XWP')).toBe('KQ7M2XWP');
    expect(parsePairingCode('https://attend.example/readers/pair?code=kq7m2xwp')).toBe('KQ7M2XWP');
    expect(parsePairingCode('http://localhost:3000/readers/pair/?utm=x&code=KQ7M%2D2XWP#top')).toBe('KQ7M2XWP');
    expect(parsePairingCode('HTTPS://ATTEND.EXAMPLE/readers/pair?code=KQ7M+2XWP')).toBe('KQ7M2XWP');
  });

  it('refuses a link that is not the pairing page', () => {
    expect(parsePairingCode('https://attend.example/readers?code=KQ7M-2XWP')).toBeNull();
    expect(parsePairingCode('https://attend.example/readers/pair/deny?code=KQ7M-2XWP')).toBeNull();
    expect(parsePairingCode('https://attend.example/p/robin?code=KQ7M-2XWP')).toBeNull();
    expect(parsePairingCode('https://attend.example/readers/pair')).toBeNull();
    expect(parsePairingCode('https://attend.example/readers/pair?other=KQ7M-2XWP')).toBeNull();
    expect(parsePairingCode('https://attend.example/readers/pair?code=%E0%A4%A')).toBeNull();
  });

  it('refuses a reader setup code, a ticket and other things a camera might see', () => {
    expect(parsePairingCode('attend://terminal/setup?v=1&event=e&context=c&code=KQ7M-2XWP')).toBeNull();
    expect(parsePairingCode('attend://ticket/KQ7M2XWP')).toBeNull();
    expect(parsePairingCode('KQ7M-2XWP and more')).toBeNull();
    expect(parsePairingCode('{"code":"KQ7M-2XWP"}')).toBeNull();
  });

  it('refuses a code that is the wrong length or has characters no code has', () => {
    expect(parsePairingCode('KQ7M-2XW')).toBeNull();
    expect(parsePairingCode('KQ7M-2XWP-A')).toBeNull();
    expect(parsePairingCode('KQ7M-2XW0')).toBeNull();
    expect(parsePairingCode('https://attend.example/readers/pair?code=KQ7M-2XW0')).toBeNull();
  });

  it('answers null for nothing', () => {
    expect(parsePairingCode('')).toBeNull();
    expect(parsePairingCode('   ')).toBeNull();
    expect(parsePairingCode(null)).toBeNull();
    expect(parsePairingCode(undefined)).toBeNull();
  });
});

describe('formatTimeLeft', () => {
  it('rounds up, so a code with seconds left never reads as having none', () => {
    expect(formatTimeLeft(900)).toBe('15 min');
    expect(formatTimeLeft(841)).toBe('15 min');
    expect(formatTimeLeft(61)).toBe('2 min');
    expect(formatTimeLeft(60)).toBe('1 min');
    expect(formatTimeLeft(59)).toBe('59 s');
    expect(formatTimeLeft(0.4)).toBe('1 s');
    expect(formatTimeLeft(0)).toBe('no time');
    expect(formatTimeLeft(-5)).toBe('no time');
  });
});

describe('canRefusePairing', () => {
  it('is true of a lookup that lists readers already paired, even none', () => {
    expect(canRefusePairing({ already_paired: [] })).toBe(true);
    expect(
      canRefusePairing({
        already_paired: [{ id: 'r-1', name: 'Front door', event_id: 'evt-1', event_name: 'Parthenon' }],
      })
    ).toBe(true);
  });

  it('is false of a lookup from an Attend that doesn’t refuse codes', () => {
    expect(canRefusePairing({})).toBe(false);
    expect(canRefusePairing({ already_paired: undefined })).toBe(false);
    expect(canRefusePairing({ already_paired: null as never })).toBe(false);
  });
});

describe('alreadyPaired', () => {
  const here = { id: 'r-1', name: 'Front door', event_id: 'evt-1', event_name: 'Parthenon' };
  const elsewhere = { id: 'r-2', name: 'Side door', event_id: 'evt-2', event_name: 'Athena' };

  it('is null when Attend names no reader with the same serial, or doesn’t say', () => {
    expect(alreadyPaired({ already_paired: [] }, 'evt-1')).toBeNull();
    expect(alreadyPaired({}, 'evt-1')).toBeNull();
    expect(alreadyPaired({ already_paired: 'yes' as never }, 'evt-1')).toBeNull();
  });

  it('says where each one is, and which can be opened from this event', () => {
    expect(alreadyPaired({ already_paired: [here, elsewhere] }, 'evt-1')).toEqual({
      where: ['Front door at this event', 'Side door at Athena'],
      here: [{ id: 'r-1', name: 'Front door' }],
    });
  });

  it('opens none of them from an event they aren’t paired to', () => {
    expect(alreadyPaired({ already_paired: [here, elsewhere] }, 'evt-9')).toEqual({
      where: ['Front door at Parthenon', 'Side door at Athena'],
      here: [],
    });
    expect(alreadyPaired({ already_paired: [here] }, null)?.here).toEqual([]);
  });

  it('still says a reader is paired when Attend left its name or its event’s out', () => {
    const bare = { id: 'r-3', name: '  ', event_id: 'evt-3', event_name: '' };

    expect(alreadyPaired({ already_paired: [bare] }, 'evt-1')).toEqual({
      where: ['An unnamed reader at another event'],
      here: [],
    });
  });

  it('skips an entry that names no reader', () => {
    const entries = [null, { name: 'Ghost', event_id: 'evt-1', event_name: 'Parthenon' }, here] as never;

    expect(alreadyPaired({ already_paired: entries }, 'evt-1')?.where).toEqual(['Front door at this event']);
  });
});
