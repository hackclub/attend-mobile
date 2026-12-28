import { parseReaderScanId, readerSlug } from '../readerScans';

describe('parseReaderScanId', () => {
  it('reads the reader and the scan out of a reader scan id', () => {
    expect(parseReaderScanId('pm3:door-1:3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f')).toEqual({
      reader: 'door-1',
      scanId: '3f2b8c1e-9a4d-4c2b-8e1f-0a1b2c3d4e5f',
    });
  });

  it('accepts a name with no dash, digits only, and the longest slug', () => {
    expect(parseReaderScanId('pm3:reader:abc')?.reader).toBe('reader');
    expect(parseReaderScanId('pm3:2:abc')?.reader).toBe('2');
    const longest = 'a'.repeat(32);
    expect(parseReaderScanId(`pm3:${longest}:abc`)?.reader).toBe(longest);
  });

  it.each([
    ['no id', null],
    ['no id', undefined],
    ['an empty id', ''],
    ["a phone's scan", '8d3c1f52-7a0e-4b61-9f5e-2c1d0a9b8e7f'],
    ["the web scanner's scan", 'web:door-1:abc'],
    ['another prefix that starts the same', 'pm3x:door-1:abc'],
    ['an upper-case prefix', 'PM3:door-1:abc'],
    ['no reader', 'pm3::abc'],
    ['no scan', 'pm3:door-1:'],
    ['no scan part at all', 'pm3:door-1'],
    ['an upper-case reader', 'pm3:Door-1:abc'],
    ['a reader with a space', 'pm3:door 1:abc'],
    ['a reader with a double dash', 'pm3:door--1:abc'],
    ['a reader that starts with a dash', 'pm3:-door:abc'],
    ['a reader that ends with a dash', 'pm3:door-:abc'],
    ['a reader with an underscore', 'pm3:door_1:abc'],
    ['a reader longer than 32 characters', `pm3:${'a'.repeat(33)}:abc`],
    ['a scan with a space in it', 'pm3:door-1:ab c'],
  ])('is null for %s', (_what, id) => {
    expect(parseReaderScanId(id)).toBeNull();
  });
});

// These follow the firmware's own `slug` in cmd/attend-checkin/main.go, so a
// name typed here becomes the slug the reader really reports.
describe('readerSlug', () => {
  it.each([
    ['Door 1', 'door-1'],
    ['  Door 1  ', 'door-1'],
    ['Main Entrance (North)', 'main-entrance-north'],
    ['door_1', 'door-1'],
    ['Door   --  1', 'door-1'],
    ['---Door 1---', 'door-1'],
    ['DOOR1', 'door1'],
    ['Café 2', 'caf-2'],
    ['İstanbul', 'istanbul'],
    ['Tür 🚪 3', 't-r-3'],
  ])('turns %p into %p', (name, slug) => {
    expect(readerSlug(name)).toBe(slug);
  });

  it('keeps at most 32 characters and never ends on a dash', () => {
    expect(readerSlug('a'.repeat(40))).toBe('a'.repeat(32));
    // The 32nd character would be the dash between the two words.
    expect(readerSlug(`${'a'.repeat(31)} bcd`)).toBe('a'.repeat(31));
  });

  it('calls a name with nothing usable in it "reader", as the reader does', () => {
    expect(readerSlug('🚪')).toBe('reader');
    expect(readerSlug('---')).toBe('reader');
  });

  it('is empty for a blank name, which the reader replaces with its hostname', () => {
    expect(readerSlug('')).toBe('');
    expect(readerSlug('   ')).toBe('');
  });

  it('always makes a slug a reader scan id can carry', () => {
    for (const name of ['Door 1', 'İstanbul', 'a'.repeat(60), '🚪', 'Main Entrance (North)']) {
      expect(parseReaderScanId(`pm3:${readerSlug(name)}:abc`)?.reader).toBe(readerSlug(name));
    }
  });
});
