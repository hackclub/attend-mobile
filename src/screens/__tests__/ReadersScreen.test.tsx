import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  ScrollView: 'ScrollView',
  RefreshControl: 'RefreshControl',
  TouchableOpacity: 'TouchableOpacity',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Modal: 'Modal',
  Switch: 'Switch',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios' },
  useColorScheme: () => 'light',
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: 'DateTimePicker',
  DateTimePickerAndroid: {},
}));
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn() }));
jest.mock('@expo/vector-icons/Ionicons', () => ({ __esModule: true, default: 'Ionicons' }));

const NOW = Date.parse('2026-12-28T12:00:00Z');
const mockClock = { foreground: true };
jest.mock('../../hooks/useForeground', () => ({
  useForeground: () => mockClock.foreground,
  useNow: () => NOW,
}));

const mockAccess = { canViewParticipantRecords: true };
jest.mock('../../hooks/useEventAccess', () => ({ useEventAccess: () => mockAccess }));

const mockReaders: {
  readers: Reader[] | null;
  loadedAt: number | null;
  error: unknown;
  refresh: jest.Mock;
} = { readers: null, loadedAt: null, error: null, refresh: jest.fn() };
const mockUseReaders = jest.fn((_options: unknown) => mockReaders);
jest.mock('../../hooks/useReaders', () => ({ useReaders: (options: unknown) => mockUseReaders(options) }));

const mockApp: { event: { id: string; name: string; role?: string; can_manage_readers?: boolean } | null } = {
  event: null,
};
jest.mock('../../context/AppContext', () => ({
  useApp: () => ({ state: { currentEvent: mockApp.event } }),
}));

import { ReadersScreen } from '../ReadersScreen';
import type { Reader } from '../../types';

const navigation = { navigate: jest.fn(), goBack: jest.fn() };

type Tree = renderer.ReactTestRenderer;
type Node = renderer.ReactTestInstance;

async function renderScreen(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = renderer.create(
      <ReadersScreen navigation={navigation as never} route={{ key: 'k', name: 'Readers' } as never} />
    );
  });
  return tree;
}

const isType = (node: Node, type: string) => (node.type as unknown) === type;

function texts(tree: Tree): string[] {
  return tree.root
    .findAll(node => isType(node, 'Text'))
    .map(node => node.children.filter(child => typeof child === 'string').join(''))
    .filter(Boolean);
}

function buttons(tree: Tree, title: string): Node[] {
  return tree.root.findAll(
    node =>
      isType(node, 'TouchableOpacity')
      && node.findAll(child => isType(child, 'Text') && child.children.includes(title)).length > 0
  );
}

async function press(tree: Tree, title: string) {
  await act(async () => buttons(tree, title)[0].props.onPress());
}

function reader(id: string, overrides: Partial<Reader> = {}): Reader {
  return {
    id,
    name: `Reader ${id}`,
    event_id: 'evt-1',
    scan_context: { id: 'ctx-doors', name: 'Check-in', checks_in: true },
    settings: {},
    status: 'active',
    status_message: null,
    online: true,
    last_seen_at: '2026-12-28T11:59:50Z',
    queued_scans: 0,
    nfc: 'ready',
    ...overrides,
  };
}

function httpError(status: number, message = `API Error: ${status}`) {
  return Object.assign(new Error(message), { status });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockClock.foreground = true;
  mockAccess.canViewParticipantRecords = true;
  mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
  mockReaders.readers = null;
  mockReaders.loadedAt = null;
  mockReaders.error = null;
});

describe('ReadersScreen', () => {
  it('asks for this event’s readers only while it is on show', async () => {
    await renderScreen();
    expect(mockUseReaders).toHaveBeenLastCalledWith({ eventId: 'evt-1', active: true });

    mockClock.foreground = false;
    await renderScreen();
    expect(mockUseReaders).toHaveBeenLastCalledWith({ eventId: 'evt-1', active: false });
  });

  it('holds the list’s place while the first answer is on its way', async () => {
    const tree = await renderScreen();

    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Loading readers')).not.toHaveLength(0);
    expect(texts(tree)).not.toContain('No readers paired yet');
  });

  it('says so when no reader is paired, and how to pair one', async () => {
    mockReaders.readers = [];
    mockReaders.loadedAt = NOW;

    const shown = texts(await renderScreen());

    expect(shown).toContain('No readers paired yet');
    expect(shown.join(' ')).toContain('A reader that isn’t set up shows a pairing code');
  });

  it('shows each reader’s state in words, and what needs attention', async () => {
    mockReaders.loadedAt = NOW;
    mockReaders.readers = [
      reader('door', { name: 'Front door' }),
      reader('lunch', {
        name: 'Lunch line',
        online: false,
        last_seen_at: '2026-12-28T11:48:00Z',
        queued_scans: 4,
        scan_context: { id: 'ctx-lunch', name: 'Lunch' },
      }),
      reader('gate', {
        name: 'Side gate',
        status: 'suspended',
        status_message: 'Reader paused. A staff member needs to take it over in Attend.',
        nfc: 'offline',
      }),
      reader('new', { name: 'Spare', online: false, last_seen_at: null, queued_scans: null, nfc: null }),
    ];

    const tree = await renderScreen();
    const shown = texts(tree);

    expect(shown).toEqual(expect.arrayContaining(['Front door', 'Online', 'Check-in']));
    expect(shown).toEqual(
      expect.arrayContaining(['Lunch line', 'Offline', 'Last seen 12 min ago · Lunch · 4 scans waiting to be sent'])
    );
    expect(shown).toEqual(
      expect.arrayContaining([
        'Side gate',
        'Paused',
        'Check-in · Badge reader not responding',
        'Reader paused. A staff member needs to take it over in Attend.',
      ])
    );
    expect(shown).toEqual(expect.arrayContaining(['Spare', 'Not heard from yet']));
    // A screen reader hears the state with the name, not after hunting for a colour.
    expect(buttons(tree, 'Lunch line')[0].props.accessibilityLabel).toBe(
      'Lunch line, Offline, Last seen 12 min ago · Lunch · 4 scans waiting to be sent'
    );
  });

  it('opens a reader', async () => {
    mockReaders.loadedAt = NOW;
    mockReaders.readers = [reader('door', { name: 'Front door' })];
    const tree = await renderScreen();

    await press(tree, 'Front door');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderDetail', { readerId: 'door' });
  });

  it('keeps the last list when a refresh fails, and says how old it is', async () => {
    mockReaders.readers = [reader('door', { name: 'Front door' })];
    mockReaders.loadedAt = NOW - 4 * 60_000;
    mockReaders.error = new TypeError('Network request failed');

    const shown = texts(await renderScreen());

    expect(shown).toContain('Front door');
    expect(shown.join(' ')).toContain('Couldn’t refresh. This is what Attend said 4 min ago');
  });

  it('says it couldn’t reach Attend instead of showing an empty list', async () => {
    mockReaders.error = new TypeError('Network request failed');
    const tree = await renderScreen();
    const shown = texts(tree);

    expect(shown).toContain('Couldn’t reach Attend to list this event’s readers. Check the connection and try again.');
    expect(shown).not.toContain('No readers paired yet');

    await press(tree, 'Try again');
    expect(mockReaders.refresh).toHaveBeenCalled();
  });

  it('says so plainly when this Attend doesn’t list readers', async () => {
    mockReaders.error = httpError(404, 'Not Found');

    const shown = texts(await renderScreen()).join(' ');

    expect(shown).toContain('Attend didn’t find a list of readers for this event.');
    expect(shown).toContain('a reader set up with a token still works');
    expect(shown).not.toContain('No readers paired yet');
  });

  it('doesn’t blame an Attend that does manage readers when the event isn’t found', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: true };
    mockReaders.error = httpError(404, 'Not Found');

    const shown = texts(await renderScreen()).join(' ');

    expect(shown).toContain('Attend didn’t find Parthenon.');
    expect(shown).not.toContain('may not manage readers yet');
    expect(shown).not.toContain('No readers paired yet');
  });

  it('goes by Attend’s answer on who may pair a reader, whatever the role is called', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only', can_manage_readers: true };
    expect(texts(await renderScreen())).toContain('Pair a reader');

    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: false };
    const shown = texts(await renderScreen());
    expect(shown).not.toContain('Pair a reader');
    expect(shown).toContain('Your role on this event can see its readers but not change them.');
  });

  it('shows Attend’s refusal for a role that can’t list readers', async () => {
    mockReaders.error = httpError(403, 'You do not have access to this event');

    expect(texts(await renderScreen())).toContain('You do not have access to this event');
  });

  it('refreshes on a pull, and shows it is working until Attend answers', async () => {
    mockReaders.readers = [reader('door', { name: 'Front door' })];
    mockReaders.loadedAt = NOW - 5_000;
    const tree = await renderScreen();
    const control = () =>
      (tree.root.find(node => isType(node, 'ScrollView')).props.refreshControl as React.ReactElement<{
        refreshing: boolean;
        onRefresh: () => void;
      }>).props;
    expect(control().refreshing).toBe(false);

    await act(async () => control().onRefresh());

    expect(mockReaders.refresh).toHaveBeenCalledTimes(1);
    expect(control().refreshing).toBe(true);

    mockReaders.loadedAt = NOW;
    await act(async () =>
      tree.update(<ReadersScreen navigation={navigation as never} route={{ key: 'k', name: 'Readers' } as never} />)
    );

    expect(control().refreshing).toBe(false);
  });

  it('offers pairing to a role that can change the event', async () => {
    const tree = await renderScreen();

    await press(tree, 'Pair a reader');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderPair');
  });

  it('doesn’t offer pairing to a read-only role, and says why', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only' };
    mockReaders.readers = [];

    const tree = await renderScreen();

    expect(buttons(tree, 'Pair a reader')).toHaveLength(0);
    expect(texts(tree)).toContain('Your role on this event can see its readers but not change them.');
  });

  it('offers the monitor only to a role with participant records', async () => {
    expect(buttons(await renderScreen(), 'Open reader monitor')).toHaveLength(1);

    mockAccess.canViewParticipantRecords = false;
    expect(buttons(await renderScreen(), 'Open reader monitor')).toHaveLength(0);
  });

  it('keeps setup codes within reach for token readers', async () => {
    const tree = await renderScreen();

    await press(tree, 'Show a setup code');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderSetup');
  });

  it('asks for an event when none is chosen', async () => {
    mockApp.event = null;

    expect(texts(await renderScreen())).toContain('No event selected');
  });
});
