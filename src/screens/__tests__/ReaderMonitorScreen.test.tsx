import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { FeedStatus, ReaderScan } from '../../services/readerFeed';
import type { Participant } from '../../types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let mockAppStateListener: ((state: string) => void) | null = null;

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  ScrollView: 'ScrollView',
  TouchableOpacity: 'TouchableOpacity',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Modal: 'Modal',
  Switch: 'Switch',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios' },
  useColorScheme: () => 'light',
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn((_event: string, listener: (state: string) => void) => {
      mockAppStateListener = listener;
      return { remove: jest.fn() };
    }),
  },
  Animated: {
    View: 'AnimatedView',
    Value: class {
      setValue = jest.fn();
    },
    timing: () => ({ start: jest.fn(), stop: jest.fn() }),
  },
  AccessibilityInfo: {
    isReduceMotionEnabled: jest.fn().mockResolvedValue(false),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    announceForAccessibility: jest.fn(),
  },
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: 'DateTimePicker',
  DateTimePickerAndroid: {},
}));
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn() }));
jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));
jest.mock('@expo/vector-icons/Ionicons', () => ({ __esModule: true, default: 'Ionicons' }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn().mockResolvedValue(undefined),
}));

const mockNav = { focused: true };
jest.mock('@react-navigation/native', () => {
  const ReactActual = jest.requireActual('react');
  return {
    useIsFocused: () => mockNav.focused,
    useFocusEffect: (effect: () => void | (() => void)) => ReactActual.useEffect(effect, [effect]),
  };
});

const mockAccess = { canViewParticipantRecords: true };
jest.mock('../../hooks/useEventAccess', () => ({ useEventAccess: () => mockAccess }));
const mockAuthenticate = jest.fn();
jest.mock('../../hooks/useBiometric', () => ({ useBiometric: () => ({ authenticate: mockAuthenticate }) }));
jest.mock('../../hooks/useResponsiveLayout', () => ({
  useResponsiveLayout: () => ({ useSplitView: false, isRegular: false }),
}));
jest.mock('../../hooks/useEventScanContexts', () => ({
  useEventScanContexts: () => ({
    contexts: [
      { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false },
      { id: 'ctx-lunch', name: 'Lunch', checks_in: false, is_airport: false },
    ],
    isLoading: false,
  }),
}));
const mockEvent: { id: string; name: string; can_manage_readers?: boolean } = { id: 'evt-1', name: 'Parthenon' };
jest.mock('../../context/AppContext', () => ({
  useApp: () => ({ state: { currentEvent: mockEvent } }),
}));

const mockFeed: {
  scans: ReaderScan[];
  seenReaders: { key: string; name: string | null }[];
  status: FeedStatus;
  retry: jest.Mock;
} = {
  scans: [],
  seenReaders: [],
  status: { lastSuccessAt: null, consecutiveFailures: 0, forbidden: false, isConnected: true },
  retry: jest.fn(),
};
const mockUseReaderFeed = jest.fn((_options: unknown) => mockFeed);
jest.mock('../../hooks/useReaderFeed', () => ({
  useReaderFeed: (options: unknown) => mockUseReaderFeed(options),
}));

const mockPeople: Record<string, Participant> = {};
const mockUseReaderParticipants = jest.fn((_options: unknown) => ({
  find: (scan: ReaderScan) => (scan.participantEventId ? mockPeople[scan.participantEventId] : undefined),
  isLookingUp: () => false,
}));
jest.mock('../../hooks/useReaderParticipants', () => ({
  useReaderParticipants: (options: unknown) => mockUseReaderParticipants(options),
}));

const mockPaired: { readers: { id: string; name: string }[] | null } = { readers: null };
const mockUseReaders = jest.fn((_options: unknown) => ({ readers: mockPaired.readers }));
jest.mock('../../hooks/useReaders', () => ({
  useReaders: (options: unknown) => mockUseReaders(options),
}));

jest.mock('../../services/readerStore', () => ({
  getReaderMonitorView: jest.fn(),
  getReaderNames: jest.fn(),
  setReaderMonitorView: jest.fn(),
}));

import { activateKeepAwakeAsync } from 'expo-keep-awake';
import { getReaderMonitorView, getReaderNames, setReaderMonitorView } from '../../services/readerStore';
import { ReaderMonitorScreen } from '../ReaderMonitorScreen';

type Tree = renderer.ReactTestRenderer;

const NOW = Date.parse('2026-12-28T10:00:20Z');
const navigation = { navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() };
let mounted: Tree | null = null;

async function renderScreen(params?: { reader?: string; scanContextId?: string }): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = renderer.create(
      <ReaderMonitorScreen
        navigation={navigation as never}
        route={{ key: 'k', name: 'ReaderMonitor', params } as never}
      />
    );
  });
  mounted = tree;
  return tree;
}

function texts(tree: Tree): string[] {
  return tree.root
    .findAll(node => (node.type as unknown) === 'Text')
    .map(node => node.children.filter(child => typeof child === 'string').join(''))
    .filter(Boolean);
}

async function press(tree: Tree, title: string) {
  const button = tree.root.find(
    node =>
      (node.type as unknown) === 'TouchableOpacity'
      && node.findAll(child => (child.type as unknown) === 'Text' && child.children.includes(title)).length > 0
  );
  await act(async () => button.props.onPress());
}

async function appState(next: string) {
  await act(async () => mockAppStateListener?.(next));
}

function lastFeedOptions() {
  return mockUseReaderFeed.mock.calls.at(-1)?.[0] as {
    eventId: string | null;
    scanContextId: string | null;
    active: boolean;
  };
}

function person(registration: string, name: string, overrides: Partial<Participant> = {}): Participant {
  return {
    participant_id: `person-${registration}`,
    participant_event_id: registration,
    display_name: name,
    full_name: name,
    email: '',
    status: 'complete',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    waiver_signed: true,
    ...overrides,
  };
}

function scan(id: string, registration: string, reader: string, minute: number): ReaderScan {
  const at = `2026-12-28T09:${String(minute).padStart(2, '0')}:00Z`;
  return {
    id,
    reader,
    participantId: `person-${registration}`,
    participantEventId: registration,
    scannedAt: at,
    createdAt: at,
    source: 'nfc',
    scanContext: { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false },
  };
}

const live = (): FeedStatus => ({
  lastSuccessAt: NOW - 1_000,
  consecutiveFailures: 0,
  forbidden: false,
  isConnected: true,
});

/** Three scans, newest first: Alex at Door 1, Sam at Door 2, Kit at Door 1. */
function busyDoors() {
  mockPeople['reg-alex'] = person('reg-alex', 'Alex Rivera', { freedom_waiver_granted: true });
  mockPeople['reg-sam'] = person('reg-sam', 'Sam Okafor', { has_anaphylaxis_risk: true });
  mockPeople['reg-kit'] = person('reg-kit', 'Kit Tanaka');
  mockFeed.scans = [
    scan('s3', 'reg-alex', 'door-1', 30),
    scan('s2', 'reg-sam', 'door-2', 20),
    scan('s1', 'reg-kit', 'door-1', 10),
  ];
  mockFeed.status = live();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  jest.clearAllMocks();
  mockAppStateListener = null;
  mockNav.focused = true;
  mockAccess.canViewParticipantRecords = true;
  mockAuthenticate.mockResolvedValue(true);
  mockFeed.scans = [];
  mockFeed.seenReaders = [];
  mockFeed.status = { lastSuccessAt: null, consecutiveFailures: 0, forbidden: false, isConnected: true };
  delete mockEvent.can_manage_readers;
  for (const key of Object.keys(mockPeople)) delete mockPeople[key];
  mockPaired.readers = null;
  jest.mocked(getReaderMonitorView).mockResolvedValue(null);
  jest.mocked(getReaderNames).mockResolvedValue({});
  jest.mocked(setReaderMonitorView).mockResolvedValue(undefined);
});

afterEach(async () => {
  if (mounted) await act(async () => mounted?.unmount());
  mounted = null;
  jest.useRealTimers();
});

describe('the lock', () => {
  it('asks for the device’s lock before showing anyone or asking Attend for scans', async () => {
    busyDoors();
    let unlock!: (success: boolean) => void;
    mockAuthenticate.mockReturnValue(new Promise<boolean>(resolve => { unlock = resolve; }));

    const tree = await renderScreen();

    expect(mockAuthenticate).toHaveBeenCalledWith('Authenticate to open the reader monitor');
    expect(texts(tree)).toEqual(['Authenticating...']);
    expect(lastFeedOptions().active).toBe(false);

    await act(async () => unlock(true));

    expect(texts(tree)).toContain('Alex Rivera');
    expect(lastFeedOptions().active).toBe(true);
    expect(activateKeepAwakeAsync).toHaveBeenCalled();
  });

  it('leaves without showing anyone when the lock isn’t passed', async () => {
    busyDoors();
    mockAuthenticate.mockResolvedValue(false);

    const tree = await renderScreen();

    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(texts(tree).join(' ')).not.toContain('Alex Rivera');
    expect(mockUseReaderFeed.mock.calls.every(([options]) => (options as { active: boolean }).active === false))
      .toBe(true);
    // Coming back to the foreground on the way out must not prompt again.
    await appState('inactive');
    await appState('active');
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
  });

  it('asks again after the app has been in the background', async () => {
    busyDoors();
    const tree = await renderScreen();
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);

    await appState('background');
    expect(texts(tree).join(' ')).not.toContain('Alex Rivera');
    expect(lastFeedOptions().active).toBe(false);

    await appState('active');
    expect(mockAuthenticate).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain('Alex Rivera');
  });

  it('shows nobody while the app is not in front, and stops asking Attend', async () => {
    busyDoors();
    const tree = await renderScreen();

    await appState('inactive');

    expect(texts(tree)).toEqual(['Reader monitor']);
    expect(lastFeedOptions().active).toBe(false);
  });

  it('stops asking Attend when another screen is on top', async () => {
    busyDoors();
    mockNav.focused = false;

    await renderScreen();

    expect(lastFeedOptions().active).toBe(false);
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  it('is closed to a role Attend gives no participant records', async () => {
    busyDoors();
    mockAccess.canViewParticipantRecords = false;

    const tree = await renderScreen();

    expect(texts(tree)).toContain('Not available for your role');
    expect(texts(tree).join(' ')).not.toContain('Alex Rivera');
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(lastFeedOptions().active).toBe(false);
  });
});

describe('telling a quiet reader from a broken connection', () => {
  it('says it is live when Attend has just answered and nobody has scanned', async () => {
    mockFeed.status = live();

    const shown = texts(await renderScreen());

    expect(shown).toContain('Live');
    expect(shown).toContain('No recent reader scans');
    expect(shown.join(' ')).toContain('None of the latest scans came from a reader. This screen is live');
    expect(shown.join(' ')).toContain('A reader with no connection holds its scans');
    expect(shown).toContain('Set up a reader');
  });

  it('holds the newest scan’s place while the first answer is on its way', async () => {
    const tree = await renderScreen();

    expect(texts(tree)).toContain('Connecting to Attend…');
    expect(texts(tree)).not.toContain('Live');
    expect(texts(tree)).not.toContain('No recent reader scans');
    expect(tree.root.findByProps({ accessibilityLabel: 'Loading the latest scans' })).toBeTruthy();
  });

  it('says the device is offline, since when, and keeps what it had', async () => {
    busyDoors();
    mockFeed.status = { ...live(), lastSuccessAt: NOW - 45_000, consecutiveFailures: 4, isConnected: false };

    const tree = await renderScreen();
    const shown = texts(tree);

    expect(shown).toContain('This device is offline');
    expect(shown).not.toContain('Live');
    expect(shown.join(' ')).toContain('(45 s ago). Scans made since then are missing from this screen.');
    expect(shown).toContain('Alex Rivera');

    await press(tree, 'Try again');
    expect(mockFeed.retry).toHaveBeenCalledTimes(1);
  });

  it('says Attend isn’t answering when the device is online but the feed is behind', async () => {
    busyDoors();
    mockFeed.status = { ...live(), lastSuccessAt: NOW - 30_000, consecutiveFailures: 3 };

    const shown = texts(await renderScreen());

    expect(shown).toContain('Attend isn’t answering');
    expect(shown).not.toContain('Live');
    expect(shown.join(' ')).toContain('(30 s ago)');
  });

  it('does not call a screen that never loaded quiet', async () => {
    mockFeed.status = { lastSuccessAt: null, consecutiveFailures: 2, forbidden: false, isConnected: true };

    const shown = texts(await renderScreen());

    expect(shown).toContain('Attend isn’t answering');
    expect(shown.join(' ')).toContain('This screen hasn’t loaded any scans yet.');
    expect(shown).toContain('No scans to show');
    expect(shown.join(' ')).toContain('it can’t say whether anyone has scanned');
    expect(shown).not.toContain('No recent reader scans');
  });

  it('goes stale by itself when the answers stop', async () => {
    mockFeed.status = live();
    const tree = await renderScreen();
    expect(texts(tree)).toContain('Live');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(texts(tree)).not.toContain('Live');
    expect(texts(tree)).toContain('Attend isn’t answering');
  });

  it('says when the role may not list scans', async () => {
    mockFeed.status = { lastSuccessAt: null, consecutiveFailures: 1, forbidden: true, isConnected: true };

    const shown = texts(await renderScreen()).join(' ');

    expect(shown).toContain('Your role on this event can’t list scans');
  });
});

describe('the scans', () => {
  it('puts the newest scan on the card and the ones before it in the history', async () => {
    busyDoors();

    const tree = await renderScreen();
    const shown = texts(tree);

    expect(shown.indexOf('Alex Rivera')).toBeLessThan(shown.indexOf('Earlier scans'));
    expect(shown.indexOf('Sam Okafor')).toBeGreaterThan(shown.indexOf('Earlier scans'));
    expect(shown.indexOf('Kit Tanaka')).toBeGreaterThan(shown.indexOf('Sam Okafor'));
    // The card: scan point, reader, waiver status the role was sent.
    expect(shown).toContain('Doors');
    expect(shown).toContain('door-1');
    expect(shown).toContain('Granted');
    // The history row carries the safety flag too.
    expect(tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').includes('Sam Okafor'))[0]
      .props.accessibilityLabel).toContain('Anaphylaxis risk');
  });

  it('offers every reader in the feed and follows the one chosen', async () => {
    busyDoors();
    const tree = await renderScreen();
    expect(texts(tree)).toEqual(expect.arrayContaining(['All readers', 'door-1', 'door-2']));

    await press(tree, 'door-2');

    const shown = texts(tree);
    expect(shown).toContain('Sam Okafor');
    expect(shown).not.toContain('Alex Rivera');
    expect(shown).not.toContain('Earlier scans');
    expect(setReaderMonitorView).toHaveBeenCalledWith('evt-1', { reader: 'door-2', scanContextId: null });
  });

  it('calls a reader by the name it was given in reader setup on this device', async () => {
    busyDoors();
    jest.mocked(getReaderNames).mockResolvedValue({ 'door-1': 'Front Door', 'door-9': 'Loading Bay' });

    const shown = texts(await renderScreen());

    expect(shown).toEqual(expect.arrayContaining(['Front Door', 'door-2', 'Loading Bay']));
    expect(shown).not.toContain('door-1');
  });

  it('calls a reader paired in Attend by the name Attend has for it', async () => {
    busyDoors();
    mockFeed.scans = [
      { ...scan('s4', 'reg-alex', 'id:r-1', 40), readerName: 'Door 1' },
      ...mockFeed.scans,
    ];
    mockPaired.readers = [{ id: 'r-1', name: 'Front door' }, { id: 'r-2', name: 'Lunch line' }];

    const tree = await renderScreen();
    const shown = texts(tree);

    // Attend's current name, not the one on the scan, and never the id.
    expect(shown).toEqual(expect.arrayContaining(['Front door', 'Lunch line', 'door-1', 'door-2']));
    expect(shown.join(' ')).not.toContain('id:r-1');
    expect(shown).not.toContain('Door 1');

    // A paired reader that hasn't scanned anyone can still be followed.
    await press(tree, 'Lunch line');

    expect(setReaderMonitorView).toHaveBeenCalledWith('evt-1', { reader: 'id:r-2', scanContextId: null });
    expect(texts(tree).join(' ')).toContain('None of the latest scans came from Lunch line.');
  });

  it('still names a paired reader from its scans when Attend won’t list readers', async () => {
    mockFeed.status = live();
    mockPeople['reg-alex'] = person('reg-alex', 'Alex Rivera');
    mockFeed.scans = [{ ...scan('s4', 'reg-alex', 'id:r-1', 40), readerName: 'Door 1' }];
    mockPaired.readers = null;

    const shown = texts(await renderScreen());

    expect(shown).toContain('Door 1');
    expect(shown.join(' ')).not.toContain('id:r-1');
  });

  it('asks which readers are paired only while the monitor is unlocked and on show', async () => {
    let unlock!: (success: boolean) => void;
    mockAuthenticate.mockReturnValue(new Promise<boolean>(resolve => { unlock = resolve; }));

    await renderScreen();

    expect(mockUseReaders.mock.calls.every(([options]) => (options as { active: boolean }).active === false))
      .toBe(true);

    await act(async () => unlock(true));

    expect(mockUseReaders.mock.calls.at(-1)?.[0]).toMatchObject({ eventId: 'evt-1', active: true });
  });

  it('says so when the reader being followed has no recent scans', async () => {
    busyDoors();
    jest.mocked(getReaderNames).mockResolvedValue({ 'door-9': 'Loading Bay' });
    const tree = await renderScreen();

    await press(tree, 'Loading Bay');

    expect(texts(tree).join(' ')).toContain('None of the latest scans came from Loading Bay.');
  });

  it('asks Attend for one scan point when one is chosen', async () => {
    busyDoors();
    const tree = await renderScreen();
    expect(lastFeedOptions().scanContextId).toBeNull();

    await press(tree, 'Lunch');

    expect(lastFeedOptions().scanContextId).toBe('ctx-lunch');
    expect(setReaderMonitorView).toHaveBeenCalledWith('evt-1', { reader: null, scanContextId: 'ctx-lunch' });
  });

  it('picks up where it was left', async () => {
    busyDoors();
    jest.mocked(getReaderMonitorView).mockResolvedValue({ reader: 'door-2', scanContextId: 'ctx-doors' });

    const tree = await renderScreen();

    expect(lastFeedOptions().scanContextId).toBe('ctx-doors');
    expect(texts(tree)).toContain('Sam Okafor');
    expect(texts(tree)).not.toContain('Alex Rivera');
  });

  it('drops a remembered scan point the event no longer has', async () => {
    jest.mocked(getReaderMonitorView).mockResolvedValue({ reader: null, scanContextId: 'ctx-gone' });

    await renderScreen();

    expect(lastFeedOptions().scanContextId).toBeNull();
  });

  it('follows the reader it was opened for, over what it remembers', async () => {
    busyDoors();
    jest.mocked(getReaderMonitorView).mockResolvedValue({ reader: 'door-2', scanContextId: null });

    const tree = await renderScreen({ reader: 'door-1', scanContextId: 'ctx-doors' });

    expect(lastFeedOptions().scanContextId).toBe('ctx-doors');
    expect(texts(tree)).toContain('Alex Rivera');
    expect(texts(tree)).not.toContain('Sam Okafor');
  });

  it('opens the existing participant detail from the card and from the history', async () => {
    busyDoors();
    const tree = await renderScreen();

    await press(tree, 'Details');
    expect(navigation.navigate).toHaveBeenLastCalledWith('ParticipantDetail', {
      participant: mockPeople['reg-alex'],
    });

    await press(tree, 'Sam Okafor');
    expect(navigation.navigate).toHaveBeenLastCalledWith('ParticipantDetail', {
      participant: mockPeople['reg-sam'],
    });
  });

  it('gives a scan no details link while its person isn’t loaded', async () => {
    busyDoors();
    delete mockPeople['reg-sam'];

    const tree = await renderScreen();

    expect(texts(tree)).toContain('Record not loaded');
    const row = tree.root.findAll(node => String(node.props.accessibilityLabel ?? '').startsWith('Record not loaded'))[0];
    expect(row.props.accessibilityRole).toBeUndefined();
  });

  it('looks people up only for the scans on screen', async () => {
    busyDoors();
    const tree = await renderScreen();
    await press(tree, 'door-2');

    const options = mockUseReaderParticipants.mock.calls.at(-1)?.[0] as { scans: ReaderScan[]; visible: ReaderScan[] };
    expect(options.scans).toHaveLength(3);
    expect(options.visible.map(item => item.id)).toEqual(['s2']);
  });
});

describe('on an Attend that narrows the scan list by reader', () => {
  const DOOR_2 = '11111111-2222-4333-8444-555555555555';

  beforeEach(() => {
    mockEvent.can_manage_readers = true;
  });

  it('asks for reader scans only, and for the followed reader’s once one is chosen', async () => {
    busyDoors();
    mockPaired.readers = [{ id: DOOR_2, name: 'Lunch line' }];
    const tree = await renderScreen();
    expect(lastFeedOptions()).toMatchObject({ narrowed: true, reader: null });

    await press(tree, 'Lunch line');

    expect(lastFeedOptions()).toMatchObject({ narrowed: true, reader: `id:${DOOR_2}` });
  });

  it('asks an Attend that can’t for nothing it wouldn’t understand', async () => {
    delete mockEvent.can_manage_readers;

    await renderScreen({ reader: 'door-1' });

    expect(lastFeedOptions()).toMatchObject({ narrowed: false });
  });

  it('follows a reader whether or not the role can manage readers', async () => {
    mockEvent.can_manage_readers = false;

    await renderScreen();

    expect(lastFeedOptions()).toMatchObject({ narrowed: true });
  });

  it('says outright that no reader has scanned, since Attend was asked for exactly that', async () => {
    mockFeed.status = live();

    const shown = texts(await renderScreen());

    expect(shown).toContain('No reader scans yet');
    expect(shown.join(' ')).toContain('No reader has recorded a scan yet. This screen is live');
    expect(shown.join(' ')).not.toContain('None of the latest scans');
  });

  it('says the followed reader has recorded nothing, by the name staff know it by', async () => {
    mockFeed.status = live();
    mockPaired.readers = [{ id: DOOR_2, name: 'Lunch line' }];

    const shown = texts(await renderScreen({ reader: `id:${DOOR_2}` })).join(' ');

    expect(shown).toContain('Lunch line hasn’t recorded a scan yet.');
  });

  it('claims no more than before about a reader it couldn’t ask Attend for by name', async () => {
    mockFeed.status = live();

    const shown = texts(await renderScreen({ reader: 'id:not-an-attend-id' }));

    expect(shown).toContain('No recent reader scans');
    expect(shown.join(' ')).toContain('None of the latest scans came from');
  });

  it('keeps the other readers in the picker while one is followed', async () => {
    // Following Door 2, the feed holds Door 2's scans and nobody else's.
    mockPeople['reg-sam'] = person('reg-sam', 'Sam Okafor');
    mockFeed.scans = [{ ...scan('s2', 'reg-sam', `id:${DOOR_2}`, 20), readerName: 'Lunch line' }];
    mockFeed.seenReaders = [
      { key: `id:${DOOR_2}`, name: 'Lunch line' },
      { key: 'door-1', name: null },
      { key: 'id:99999999-2222-4333-8444-555555555555', name: 'Side door' },
    ];
    mockFeed.status = live();

    const tree = await renderScreen({ reader: `id:${DOOR_2}` });

    expect(texts(tree)).toEqual(expect.arrayContaining(['All readers', 'Lunch line', 'door-1', 'Side door']));
    await press(tree, 'door-1');
    expect(lastFeedOptions()).toMatchObject({ reader: 'door-1' });
  });
});
