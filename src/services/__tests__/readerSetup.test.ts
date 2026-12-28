import { buildReaderSetupUrl, normalizeReaderName } from '../readerSetup';

const EVENT_ID = '0b6f4c2e-1d3a-4e5f-8a9b-0c1d2e3f4a5b';
const CONTEXT_ID = '7c8d9e0f-1a2b-4c3d-9e4f-5a6b7c8d9e0f';

describe('buildReaderSetupUrl', () => {
  it('builds the code with every part, in the order the reader documents', () => {
    expect(
      buildReaderSetupUrl({ eventId: EVENT_ID, scanContextId: CONTEXT_ID, name: 'Door 1', key: 'hunter2' })
    ).toBe(
      `attend://terminal/setup?v=1&event=${EVENT_ID}&context=${CONTEXT_ID}&name=Door%201&key=hunter2`
    );
  });

  it('leaves the name and the key out when they are empty', () => {
    const bare = `attend://terminal/setup?v=1&event=${EVENT_ID}&context=${CONTEXT_ID}`;
    expect(buildReaderSetupUrl({ eventId: EVENT_ID, scanContextId: CONTEXT_ID })).toBe(bare);
    expect(
      buildReaderSetupUrl({ eventId: EVENT_ID, scanContextId: CONTEXT_ID, name: '', key: '' })
    ).toBe(bare);
    expect(
      buildReaderSetupUrl({ eventId: EVENT_ID, scanContextId: CONTEXT_ID, name: '   ', key: '  ' })
    ).toBe(bare);
    expect(
      buildReaderSetupUrl({ eventId: EVENT_ID, scanContextId: CONTEXT_ID, name: null, key: null })
    ).toBe(bare);
  });

  it('includes a name without a key, and a key without a name', () => {
    expect(buildReaderSetupUrl({ eventId: 'e', scanContextId: 'c', name: 'Door 1' }))
      .toBe('attend://terminal/setup?v=1&event=e&context=c&name=Door%201');
    expect(buildReaderSetupUrl({ eventId: 'e', scanContextId: 'c', key: 'k' }))
      .toBe('attend://terminal/setup?v=1&event=e&context=c&key=k');
  });

  it('URL-encodes every value so the reader gets back exactly what was typed', () => {
    const setup = {
      eventId: 'summit 2026',
      scanContextId: 'a&b=c',
      name: 'Café #2 + Annex',
      key: 'p@ss w/ord?&=+%',
    };
    const url = buildReaderSetupUrl(setup);

    expect(url).toBe(
      'attend://terminal/setup?v=1&event=summit%202026&context=a%26b%3Dc'
      + '&name=Caf%C3%A9%20%232%20%2B%20Annex&key=p%40ss%20w%2Ford%3F%26%3D%2B%25'
    );
    // Read back the way the reader's url.Parse does.
    const query = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    expect(query.get('v')).toBe('1');
    expect(query.get('event')).toBe(setup.eventId);
    expect(query.get('context')).toBe(setup.scanContextId);
    expect(query.get('name')).toBe(setup.name);
    expect(query.get('key')).toBe(setup.key);
  });

  it('trims the name and the key, which the reader also does', () => {
    expect(buildReaderSetupUrl({ eventId: 'e', scanContextId: 'c', name: '  Door 1 ', key: ' k ' }))
      .toBe('attend://terminal/setup?v=1&event=e&context=c&name=Door%201&key=k');
  });

  it('carries no more of a name than the reader keeps', () => {
    const url = buildReaderSetupUrl({ eventId: 'e', scanContextId: 'c', name: 'x'.repeat(60) });
    expect(new URLSearchParams(url.split('?')[1]).get('name')).toBe('x'.repeat(40));
  });
});

describe('normalizeReaderName', () => {
  it('trims', () => {
    expect(normalizeReaderName('  Door 1  ')).toBe('Door 1');
  });

  it('keeps 40 bytes, which is where the reader cuts', () => {
    expect(normalizeReaderName('a'.repeat(40))).toBe('a'.repeat(40));
    expect(normalizeReaderName('a'.repeat(41))).toBe('a'.repeat(40));
  });

  it('counts bytes, not characters, and never splits a character', () => {
    // "é" is two bytes: twenty fit, a twenty-first would be cut in half.
    expect(normalizeReaderName('é'.repeat(25))).toBe('é'.repeat(20));
    // 39 bytes, then a four-byte emoji that doesn't fit.
    expect(normalizeReaderName(`${'a'.repeat(39)}🚪`)).toBe('a'.repeat(39));
    expect(normalizeReaderName(`${'a'.repeat(36)}🚪b`)).toBe(`${'a'.repeat(36)}🚪`);
  });

  it('does not leave a space at the cut', () => {
    expect(normalizeReaderName(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
  });
});
