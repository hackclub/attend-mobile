import {
  composeSheetHeight,
  isRouteUnderSheets,
  isSheetOnTop,
  isSheetRoute,
  rootKeyUnderSheets,
  routeBelowStack,
  SHEET_ROUTES,
  sheetDetents,
} from '../sheets';

const main = (tab: string, stackTop: string) => ({
  key: 'main',
  name: 'Main',
  state: {
    index: 0,
    routes: [
      {
        key: `${tab}-tab`,
        name: tab,
        state: { index: 0, routes: [{ key: stackTop, name: stackTop }] },
      },
    ],
  },
});

describe('isSheetRoute', () => {
  it('knows the form sheets', () => {
    expect(isSheetRoute('ScanContextSheet')).toBe(true);
    expect(isSheetRoute('AccountSheet')).toBe(true);
    expect(isSheetRoute('Kiosk')).toBe(false);
  });
});

describe('isSheetOnTop', () => {
  it('is true only while a form sheet tops the root stack', () => {
    expect(isSheetOnTop(undefined)).toBe(false);
    expect(isSheetOnTop({ index: 0, routes: [main('Scanner', 'scan')] })).toBe(false);
    expect(isSheetOnTop({ index: 1, routes: [main('Scanner', 'scan'), { key: 's', name: 'ScanContextSheet' }] })).toBe(true);
    expect(isSheetOnTop({ index: 1, routes: [main('Scanner', 'scan'), { key: 'k', name: 'Kiosk' }] })).toBe(false);
  });
});

describe('rootKeyUnderSheets', () => {
  it('is the top root route, or the one under the sheets', () => {
    expect(rootKeyUnderSheets(undefined)).toBeUndefined();
    expect(rootKeyUnderSheets({ index: 0, routes: [main('Scanner', 'scan')] })).toBe('main');
    const sheets = { index: 2, routes: [main('Scanner', 'scan'), { key: 's1', name: 'ScannerSearchSheet' }, { key: 's2', name: 'OptionsSheet' }] };
    expect(rootKeyUnderSheets(sheets)).toBe('main');
    expect(rootKeyUnderSheets({ index: 1, routes: [main('Scanner', 'scan'), { key: 'k', name: 'Kiosk' }] })).toBe('k');
  });
});

describe('isRouteUnderSheets', () => {
  it('is false with no sheet open', () => {
    expect(isRouteUnderSheets({ index: 0, routes: [main('Scanner', 'scan')] }, 'scan')).toBe(false);
  });

  it('is true for the screen under one or more sheets', () => {
    const state = {
      index: 2,
      routes: [
        main('Scanner', 'scan'),
        { key: 's1', name: 'ScannerSearchSheet' },
        { key: 's2', name: 'OptionsSheet' },
      ],
    };
    expect(isRouteUnderSheets(state, 'scan')).toBe(true);
  });

  it('is false when the screen under the sheet is another one', () => {
    const state = { index: 1, routes: [main('Overview', 'home'), { key: 's', name: 'AccountSheet' }] };
    expect(isRouteUnderSheets(state, 'scan')).toBe(false);
  });

  it('is false under a full-screen route', () => {
    const state = {
      index: 2,
      routes: [main('Scanner', 'scan'), { key: 'k', name: 'Kiosk' }, { key: 's', name: 'OptionsSheet' }],
    };
    expect(isRouteUnderSheets(state, 'scan')).toBe(false);
  });
});

describe('routeBelowStack', () => {
  const nav = (state: object | undefined, parent?: object) => ({ getState: () => state, getParent: () => parent });
  const sheet = SHEET_ROUTES[0];

  it('finds the screen under the stack in the closest parent stack, past drawers', () => {
    const root = nav({ type: 'stack', index: 2, routes: [{ name: 'EventSwitcher' }, { name: 'ParticipantMain' }, { name: sheet }] });
    const inbox = nav({ type: 'stack', index: 0, routes: [{ name: 'Inbox' }] }, root);
    expect(routeBelowStack(inbox)).toEqual({ name: 'EventSwitcher' });
  });

  it('is undefined with nothing below', () => {
    const root = nav({ type: 'stack', index: 0, routes: [{ name: 'ParticipantMain' }] });
    expect(routeBelowStack(nav({ type: 'stack', index: 0, routes: [{ name: 'Inbox' }] }, root))).toBeUndefined();
  });
});

describe('composeSheetHeight', () => {
  it('fits content when the form sheet does', () => {
    expect(composeSheetHeight('fitToContents')).toBe('fit');
    expect(composeSheetHeight(undefined)).toBe('fit');
    expect(composeSheetHeight([])).toBe('fit');
  });

  it('takes the largest detent', () => {
    expect(composeSheetHeight([0.9])).toBe(0.9);
    expect(composeSheetHeight([0.5, 0.95])).toBe(0.95);
  });

  it('never exceeds the screen', () => {
    expect(composeSheetHeight([1.2])).toBe(1);
  });
});

describe('sheetDetents', () => {
  it('keeps only the long lists tall', () => {
    expect(sheetDetents('ScannerSearchSheet')).toEqual([0.9]);
    expect(sheetDetents('MultiSelectSheet')).toEqual([0.9]);
  });

  it('fits every other drawer to its content, on both platforms', () => {
    const fitted = SHEET_ROUTES.filter((name) => name !== 'ScannerSearchSheet' && name !== 'MultiSelectSheet');
    expect(fitted).toContain('FilterSheet');
    expect(fitted).toContain('AccountSheet');
    expect(fitted).toContain('KioskSetupSheet');
    for (const name of fitted) {
      expect(sheetDetents(name)).toBe('fitToContents');
      expect(composeSheetHeight(sheetDetents(name))).toBe('fit');
    }
  });
});
