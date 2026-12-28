import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

interface AlertButton {
  text: string;
  style?: string;
  onPress?: () => void;
}
const mockAlert = jest.fn((_title: string, _message?: string, _buttons?: AlertButton[]) => {});

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  ScrollView: 'ScrollView',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  TouchableOpacity: 'TouchableOpacity',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Modal: 'Modal',
  Switch: 'Switch',
  Alert: { alert: (title: string, message?: string, buttons?: AlertButton[]) => mockAlert(title, message, buttons) },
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
jest.mock('../../hooks/useForeground', () => ({
  useForeground: () => true,
  useNow: () => NOW,
}));

const mockAccess = { canViewParticipantRecords: true };
jest.mock('../../hooks/useEventAccess', () => ({ useEventAccess: () => mockAccess }));
jest.mock('../../hooks/useEventScanContexts', () => ({
  useEventScanContexts: () => ({
    contexts: [
      { id: 'ctx-doors', name: 'Check-in', checks_in: true, is_airport: false },
      { id: 'ctx-lunch', name: 'Lunch', checks_in: false, is_airport: false },
    ],
    isLoading: false,
  }),
}));

const mockReaders: {
  readers: Reader[] | null;
  loadedAt: number | null;
  error: unknown;
  refresh: jest.Mock;
  put: jest.Mock;
} = { readers: null, loadedAt: null, error: null, refresh: jest.fn(), put: jest.fn() };
// How the screen last asked for its reader.
const mockAsked: { eventId?: string | null; readerId?: string; single?: boolean } = {};
jest.mock('../../hooks/useReaders', () => ({
  // The reader on screen is the one with its id among what Attend last said;
  // an answer without it means the reader is no longer this event's.
  useReader: (options: { eventId?: string | null; readerId: string; single: boolean }) => {
    Object.assign(mockAsked, options);
    const found = mockReaders.readers?.find(item => item.id === options.readerId) ?? null;
    return {
      reader: found,
      gone: mockReaders.readers !== null && !found,
      loadedAt: mockReaders.loadedAt,
      error: mockReaders.error,
      refresh: mockReaders.refresh,
      put: mockReaders.put,
    };
  },
}));

interface MockEvent {
  id: string;
  name: string;
  role?: string;
  can_view_sensitive_data?: boolean;
  can_manage_readers?: boolean;
  can_show_freedom_waiver_on_readers?: boolean;
  groups_enabled?: boolean;
  freedom_waivers_enabled?: boolean;
}
const mockApp: { event: MockEvent | null; events: MockEvent[]; user: { id: string; global_admin?: boolean } } = {
  event: null,
  events: [],
  user: { id: 'user-1' },
};
jest.mock('../../context/AppContext', () => ({
  useApp: () => ({ state: { currentEvent: mockApp.event, events: mockApp.events, auth: { user: mockApp.user } } }),
}));

jest.mock('../../services/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return { api: { updateReader: jest.fn(), unpairReader: jest.fn() }, ApiError };
});

import { api, ApiError } from '../../services/api';
import { ReaderDetailScreen } from '../ReaderDetailScreen';
import type { Reader } from '../../types';

const updateReader = jest.mocked(api.updateReader);
const unpairReader = jest.mocked(api.unpairReader);
const navigation = { navigate: jest.fn(), goBack: jest.fn() };

type Tree = renderer.ReactTestRenderer;
type Node = renderer.ReactTestInstance;

const screen = (readerId: string) => (
  <ReaderDetailScreen
    navigation={navigation as never}
    route={{ key: 'k', name: 'ReaderDetail', params: { readerId } } as never}
  />
);

async function renderScreen(readerId = 'r-1'): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = renderer.create(screen(readerId));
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
  const [target] = buttons(tree, title);
  expect(target.props.disabled).toBeFalsy();
  await act(async () => target.props.onPress());
}

function field(tree: Tree, label: string): Node {
  return tree.root.find(node => isType(node, 'TextInput') && node.props.accessibilityLabel === label);
}

async function type(tree: Tree, label: string, value: string) {
  await act(async () => field(tree, label).props.onChangeText(value));
}

function toggles(tree: Tree, label: string): Node[] {
  return tree.root.findAll(
    node =>
      isType(node, 'Switch')
      && !!node.parent
      && node.parent.findAll(child => isType(child, 'Text') && child.children.includes(label)).length > 0
  );
}

/** Picks an option in a select, by the value the screen would be given. */
async function choose(tree: Tree, value: string) {
  const list = tree.root.find(
    node => isType(node, 'FlatList') && (node.props.data as { value: string }[]).some(item => item.value === value)
  );
  const item = (list.props.data as { value: string }[]).find(option => option.value === value);
  const row = list.props.renderItem({ item }) as React.ReactElement<{ onPress: () => void }>;
  await act(async () => row.props.onPress());
}

/** Answers the confirmation on screen with one of its buttons. */
async function answer(text: string) {
  const [, , options] = mockAlert.mock.calls.at(-1) as [string, string, AlertButton[]];
  const option = options.find(item => item.text === text) as AlertButton;
  await act(async () => option.onPress?.());
}

function reader(overrides: Partial<Reader> = {}): Reader {
  return {
    id: 'r-1',
    name: 'Front door',
    event_id: 'evt-1',
    scan_context: { id: 'ctx-doors', name: 'Check-in', checks_in: true },
    settings: {},
    hardware: 'proxmobil3',
    serial: 'PM3-0042',
    firmware_version: null,
    paired_at: '2026-12-27T09:00:00Z',
    paired_by: { id: 'user-2', name: 'Sam Okafor' },
    operator: { id: 'user-1', name: 'Robin Hartley' },
    status: 'active',
    status_message: null,
    online: true,
    last_seen_at: '2026-12-28T11:59:50Z',
    queued_scans: 0,
    nfc: 'ready',
    uptime_seconds: 3 * 3600,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.canViewParticipantRecords = true;
  mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_view_sensitive_data: false };
  mockApp.events = [
    mockApp.event,
    { id: 'evt-2', name: 'Athena', role: 'ops' },
    { id: 'evt-3', name: 'Boreal', role: 'read_only' },
  ];
  mockApp.user = { id: 'user-1', global_admin: false };
  mockReaders.readers = [reader()];
  mockReaders.loadedAt = NOW;
  mockReaders.error = null;
  updateReader.mockImplementation(async (_eventId, _readerId, update) => ({
    ...reader(),
    ...(update.name ? { name: update.name } : {}),
    ...(update.move_to_event_id ? { event_id: update.move_to_event_id } : {}),
  }));
  unpairReader.mockResolvedValue(undefined);
});

describe('what the reader last reported', () => {
  it('says how the reader is doing, in words', async () => {
    const shown = texts(await renderScreen());

    expect(shown).toEqual(
      expect.arrayContaining([
        'Front door',
        'Online',
        'Check-in · Parthenon',
        'Online now',
        'Ready',
        '3 h',
        'Robin Hartley (you)',
      ])
    );
    expect(shown.join(' ')).toContain('by Sam Okafor');
  });

  it('shows what the device says about itself as a claim', async () => {
    const shown = texts(await renderScreen());

    expect(shown).toContain('This comes from the device and isn’t checked.');
    expect(shown).toEqual(expect.arrayContaining(['proxmobil3', 'PM3-0042', 'Not reported']));
  });

  it('never says zero or ready for what the reader didn’t report', async () => {
    mockReaders.readers = [
      reader({ online: false, last_seen_at: null, queued_scans: null, nfc: null, uptime_seconds: null, operator: null }),
    ];

    const shown = texts(await renderScreen());

    expect(shown).toEqual(expect.arrayContaining(['Not heard from yet', 'Not reported in yet', 'Nobody']));
    expect(shown.filter(text => text === 'Not reported').length).toBeGreaterThanOrEqual(3);
    expect(shown).not.toContain('0');
    expect(shown).not.toContain('Ready');
  });

  it('says the list is old when it couldn’t be refreshed', async () => {
    mockReaders.error = new TypeError('Network request failed');

    expect(texts(await renderScreen()).join(' ')).toContain('Couldn’t refresh.');
  });

  it('follows the reader in the monitor by Attend’s id for it', async () => {
    const tree = await renderScreen();

    await press(tree, 'Watch this reader');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderMonitor', {
      reader: 'id:r-1',
      scanContextId: 'ctx-doors',
    });
  });

  it('doesn’t offer the monitor to a role without participant records', async () => {
    mockAccess.canViewParticipantRecords = false;

    expect(buttons(await renderScreen(), 'Watch this reader')).toHaveLength(0);
  });

  it('says so when the reader is no longer this event’s', async () => {
    const tree = await renderScreen('r-gone');

    expect(texts(tree)).toContain('This reader isn’t paired to this event');
    await press(tree, 'Back to readers');
    expect(navigation.navigate).toHaveBeenCalledWith('Readers', undefined, { pop: true });
  });

  it('says it couldn’t load instead of saying the reader is gone', async () => {
    mockReaders.readers = null;
    mockReaders.error = new TypeError('Network request failed');
    const tree = await renderScreen();

    expect(texts(tree)).toContain('Couldn’t load this reader');
    expect(texts(tree)).not.toContain('This reader isn’t paired to this event');
    await press(tree, 'Try again');
    expect(mockReaders.refresh).toHaveBeenCalled();
  });
});

describe('a suspended reader', () => {
  const MESSAGE = 'Reader paused. A staff member needs to take it over in Attend.';

  beforeEach(() => {
    mockReaders.readers = [
      reader({ status: 'suspended', status_message: MESSAGE, operator: { id: 'user-9', name: 'Kit Tanaka' } }),
    ];
  });

  it('shows why Attend stopped it, in Attend’s words', async () => {
    const shown = texts(await renderScreen());

    expect(shown).toEqual(expect.arrayContaining(['Paused', 'This reader has stopped scanning', MESSAGE]));
  });

  it('is resumed by taking it over, which says whose name its scans go under', async () => {
    const tree = await renderScreen();
    expect(texts(tree)).toContain('Taking it over records its scans under your name from now on.');

    await press(tree, 'Take it over');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { take_over: true });
    expect(mockReaders.put).toHaveBeenCalledWith(expect.objectContaining({ id: 'r-1' }));
  });

  it('shows why a takeover was refused', async () => {
    updateReader.mockRejectedValue(new ApiError('You can’t change this event', 403));
    const tree = await renderScreen();

    await press(tree, 'Take it over');

    expect(texts(tree)).toContain('You can’t change this event');
    expect(mockReaders.put).not.toHaveBeenCalled();
  });

  it('isn’t offered to a role that can’t change the event', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only' };
    const tree = await renderScreen();

    expect(texts(tree)).toContain(MESSAGE);
    expect(buttons(tree, 'Take it over')).toHaveLength(0);
  });
});

describe('whose name its scans go under', () => {
  it('can be taken on when it is someone else’s', async () => {
    mockReaders.readers = [reader({ operator: { id: 'user-9', name: 'Kit Tanaka' } })];
    const tree = await renderScreen();
    expect(texts(tree)).toContain('Kit Tanaka');

    await press(tree, 'Record them under my name');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { take_over: true });
  });

  it('isn’t offered when it is already theirs', async () => {
    expect(buttons(await renderScreen(), 'Record them under my name')).toHaveLength(0);
  });
});

describe('changing a reader', () => {
  it('has nothing to save until something changes', async () => {
    const tree = await renderScreen();

    expect(buttons(tree, 'Save changes')[0].props.disabled).toBe(true);
    expect(buttons(tree, 'Discard changes')).toHaveLength(0);
  });

  it('sends only the name for a rename, and shows the reader as Attend returns it', async () => {
    mockReaders.readers = [reader({ settings: { show_freedom_waiver: true, brightness: 4000 } })];
    const tree = await renderScreen();

    await type(tree, 'Reader name', ' Door 1 ');
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledTimes(1);
    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { name: 'Door 1' });
    expect(mockReaders.put).toHaveBeenCalledWith(expect.objectContaining({ name: 'Door 1' }));
    expect(texts(tree).join(' ')).toContain('Saved. The reader picks it up within 15 seconds');
  });

  it('shows a setting nobody set as the reader’s default, and clears one back to it', async () => {
    mockReaders.readers = [reader({ settings: { beep: false, brightness: 0 } })];
    const tree = await renderScreen();

    expect(field(tree, 'Seconds a result stays on screen').props.value).toBe('');
    expect(field(tree, 'Seconds a result stays on screen').props.placeholder).toBe('Reader’s default');
    expect(field(tree, 'Screen brightness').props.value).toBe('0');
    expect(tree.root.findAll(node => node.props.accessibilityLabel === 'Beep on each scan: Off')).not.toHaveLength(0);
    expect(
      tree.root.findAll(
        node => node.props.accessibilityLabel === 'When the reader can’t reach Attend: Reader’s default'
      )
    ).not.toHaveLength(0);

    await type(tree, 'Screen brightness', '');
    await choose(tree, 'queue');
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', {
      settings: { brightness: null, offline: 'queue' },
    });
  });

  it('moves a reader to another scan point of the event', async () => {
    const tree = await renderScreen();

    await choose(tree, 'ctx-lunch');
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { scan_context_id: 'ctx-lunch' });
  });

  it('says a reader whose scan point was deleted needs another', async () => {
    mockReaders.readers = [reader({ scan_context: null })];
    const tree = await renderScreen();

    expect(texts(tree).join(' ')).toContain('This reader’s scan point was deleted.');
    expect(texts(tree)).toContain('No scan point · Parthenon');

    await choose(tree, 'ctx-doors');
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { scan_context_id: 'ctx-doors' });
  });

  it('won’t save a reader with no name or a setting Attend would refuse', async () => {
    const tree = await renderScreen();

    await type(tree, 'Reader name', '  ');
    expect(texts(tree)).toContain('A reader needs a name.');
    expect(buttons(tree, 'Save changes')[0].props.disabled).toBe(true);

    await type(tree, 'Reader name', 'Door 1');
    await type(tree, 'Seconds a result stays on screen', '45');
    expect(texts(tree).join(' ')).toContain('From 0.5 to 30 seconds');
    expect(buttons(tree, 'Save changes')[0].props.disabled).toBe(true);
    expect(updateReader).not.toHaveBeenCalled();
  });

  it('shows why Attend refused a change and keeps what was typed', async () => {
    updateReader.mockRejectedValue(new ApiError('Name has already been taken', 422));
    const tree = await renderScreen();
    await type(tree, 'Reader name', 'Door 1');

    await press(tree, 'Save changes');

    expect(texts(tree)).toContain('Name has already been taken');
    expect(field(tree, 'Reader name').props.value).toBe('Door 1');
    expect(mockReaders.put).not.toHaveBeenCalled();
    expect(texts(tree).join(' ')).not.toContain('Saved.');
  });

  it('never says a change failed when Attend only didn’t answer', async () => {
    updateReader.mockRejectedValue(new ApiError('Request timed out. No scan was confirmed.', 0));
    const tree = await renderScreen();
    await type(tree, 'Reader name', 'Door 1');

    await press(tree, 'Save changes');

    const shown = texts(tree).join(' ');
    expect(shown).toContain('the app can’t tell whether it did save the changes');
    expect(shown).not.toContain('No scan was confirmed');
  });

  it('follows Attend until staff start typing, then leaves their edit alone', async () => {
    const tree = await renderScreen();
    expect(field(tree, 'Reader name').props.value).toBe('Front door');

    // Someone renames it on the web: the untouched form follows.
    mockReaders.readers = [reader({ name: 'Main door' })];
    await act(async () => tree.update(screen('r-1')));
    expect(field(tree, 'Reader name').props.value).toBe('Main door');

    // Now staff are typing: a refresh must not wipe it.
    await type(tree, 'Reader name', 'Door 1');
    mockReaders.readers = [reader({ name: 'Main entrance', online: false })];
    await act(async () => tree.update(screen('r-1')));

    expect(field(tree, 'Reader name').props.value).toBe('Door 1');
    expect(texts(tree)).toContain('Offline');

    await press(tree, 'Discard changes');
    expect(field(tree, 'Reader name').props.value).toBe('Main entrance');
  });

  it('gives a read-only role nothing to change, and says why', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only' };
    const tree = await renderScreen();

    expect(texts(tree)).toContain('Your role on this event can see its readers but not change them.');
    expect(tree.root.findAll(node => isType(node, 'TextInput'))).toHaveLength(0);
    expect(tree.root.findAll(node => isType(node, 'Switch'))).toHaveLength(0);
    for (const title of ['Save changes', 'Move reader', 'Unpair this reader', 'Record them under my name']) {
      expect(buttons(tree, title)).toHaveLength(0);
    }
  });
});

describe('the freedom waiver switch', () => {
  const LABEL = 'Show whether the person has a freedom waiver';

  it('isn’t offered to someone who can’t switch it on, while it is off', async () => {
    const tree = await renderScreen();

    expect(toggles(tree, LABEL)).toHaveLength(0);
    expect(texts(tree)).toEqual(
      expect.arrayContaining([
        'Freedom waiver is not shown',
        'Only a safeguarding lead or a global admin can switch this on.',
      ])
    );
  });

  it('lets anyone who can change the reader switch it off, and says it won’t come back', async () => {
    mockReaders.readers = [reader({ settings: { show_freedom_waiver: true } })];
    const tree = await renderScreen();

    expect(toggles(tree, LABEL)[0].props.value).toBe(true);
    expect(texts(tree).join(' ')).toContain(
      'You can switch it off, but only a safeguarding lead or a global admin can switch it back on.'
    );

    await act(async () => toggles(tree, LABEL)[0].props.onValueChange(false));
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { settings: { show_freedom_waiver: false } });
  });

  it('lets a safeguarding lead switch it on', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'safeguarding_lead', can_view_sensitive_data: true };
    const tree = await renderScreen();

    expect(toggles(tree, LABEL)[0].props.value).toBe(false);
    await act(async () => toggles(tree, LABEL)[0].props.onValueChange(true));
    await press(tree, 'Save changes');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { settings: { show_freedom_waiver: true } });
  });

  it('shows Attend’s refusal as it came when the app couldn’t tell', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
    updateReader.mockRejectedValue(
      new ApiError('Only a safeguarding lead or a global admin can show freedom waivers on a reader', 422)
    );
    const tree = await renderScreen();

    await act(async () => toggles(tree, LABEL)[0].props.onValueChange(true));
    await press(tree, 'Save changes');

    expect(texts(tree)).toContain(
      'Only a safeguarding lead or a global admin can show freedom waivers on a reader'
    );
  });
});

describe('moving a reader to another event', () => {
  it('offers only the other events this person can change', async () => {
    const tree = await renderScreen();
    const list = tree.root.find(
      node => isType(node, 'FlatList') && (node.props.data as { value: string }[]).some(item => item.value === 'evt-2')
    );

    expect(list.props.data).toEqual([{ value: 'evt-2', label: 'Athena' }]);
    expect(buttons(tree, 'Move reader')[0].props.disabled).toBe(true);
  });

  it('isn’t offered when there is nowhere to move it', async () => {
    mockApp.events = [mockApp.event as MockEvent, { id: 'evt-3', name: 'Boreal', role: 'read_only' }];

    const tree = await renderScreen();

    expect(texts(tree)).not.toContain('Move to another event');
    expect(buttons(tree, 'Move reader')).toHaveLength(0);
  });

  it('asks first, and does nothing when the answer is no', async () => {
    const tree = await renderScreen();
    await choose(tree, 'evt-2');

    await press(tree, 'Move reader');

    expect(updateReader).not.toHaveBeenCalled();
    const [title, message] = mockAlert.mock.calls[0];
    expect(title).toBe('Move Front door to Athena?');
    expect(message).toContain('records its scans under your name there');
    expect(message).not.toContain('waiting to be sent');

    await answer('Cancel');
    expect(updateReader).not.toHaveBeenCalled();
  });

  it('warns before moving a reader that is holding scans', async () => {
    mockReaders.readers = [reader({ queued_scans: 3, settings: { show_freedom_waiver: true } })];
    const tree = await renderScreen();
    // The warning is on the page before the button is ever pressed.
    expect(texts(tree).join(' ')).toContain(
      'It last reported 3 scans waiting to be sent (just now). They were made for this event, so Attend will refuse them at the other one.'
    );
    await choose(tree, 'evt-2');

    await press(tree, 'Move reader');

    const [, message, options] = mockAlert.mock.calls[0];
    expect(message).toContain('It last reported 3 scans waiting to be sent');
    expect(message).toContain('Attend will refuse them at the other one');
    expect(message).toContain('Its freedom waiver display is switched off unless you may switch it on at that event.');
    expect(options?.find(option => option.text === 'Move reader')?.style).toBe('destructive');
  });

  it('moves it once confirmed, and says where it went', async () => {
    const tree = await renderScreen();
    await choose(tree, 'evt-2');
    await press(tree, 'Move reader');

    await answer('Move reader');

    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { move_to_event_id: 'evt-2' });
    expect(texts(tree)).toContain('Front door moved to Athena');
    await press(tree, 'Back to readers');
    expect(navigation.navigate).toHaveBeenCalledWith('Readers', undefined, { pop: true });
  });

  it('shows why Attend refused the move, and the reader stays', async () => {
    updateReader.mockRejectedValue(new ApiError('You can’t change that event', 403));
    const tree = await renderScreen();
    await choose(tree, 'evt-2');
    await press(tree, 'Move reader');

    await answer('Move reader');

    expect(texts(tree)).toContain('You can’t change that event');
    expect(texts(tree)).not.toContain('Front door moved to Athena');
  });
});

describe('unpairing a reader', () => {
  it('asks first, and does nothing when the answer is no', async () => {
    const tree = await renderScreen();

    await press(tree, 'Unpair this reader');

    const [title, message, options] = mockAlert.mock.calls[0];
    expect(title).toBe('Unpair Front door?');
    expect(message).toBe('Its token stops working at once, and the reader will show a pairing code again.');
    expect(options?.find(option => option.text === 'Unpair')?.style).toBe('destructive');
    expect(unpairReader).not.toHaveBeenCalled();

    await answer('Cancel');
    expect(unpairReader).not.toHaveBeenCalled();
  });

  it('warns that scans the reader is holding will be lost', async () => {
    mockReaders.readers = [reader({ queued_scans: 1, online: false, last_seen_at: '2026-12-28T11:40:00Z' })];
    const tree = await renderScreen();

    await press(tree, 'Unpair this reader');

    expect(mockAlert.mock.calls[0][1]).toContain(
      'It last reported 1 scan waiting to be sent (20 min ago). Unpairing loses them.'
    );
  });

  it('unpairs once confirmed', async () => {
    const tree = await renderScreen();
    await press(tree, 'Unpair this reader');

    await answer('Unpair');

    expect(unpairReader).toHaveBeenCalledWith('evt-1', 'r-1');
    expect(texts(tree)).toContain('Front door is unpaired');
  });

  it('doesn’t say it is unpaired when Attend didn’t answer', async () => {
    unpairReader.mockRejectedValue(new TypeError('Network request failed'));
    const tree = await renderScreen();
    await press(tree, 'Unpair this reader');

    await answer('Unpair');

    const shown = texts(tree);
    expect(shown.join(' ')).toContain('the app can’t tell whether it did unpair this reader');
    expect(shown).not.toContain('Front door is unpaired');
  });
});

describe('what Attend says with the event', () => {
  const GROUPS = 'Show the person’s groups';
  const WAIVER = 'Show whether the person has a freedom waiver';

  it('asks for the one reader on an Attend that answers for one, and for the list on one that doesn’t', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: true };
    await renderScreen();
    expect(mockAsked).toMatchObject({ eventId: 'evt-1', readerId: 'r-1', single: true });

    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
    await renderScreen();
    expect(mockAsked).toMatchObject({ eventId: 'evt-1', readerId: 'r-1', single: false });
  });

  it('lets someone Attend says can manage readers change this one, whatever their role is called', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only', can_manage_readers: true };

    const tree = await renderScreen();

    expect(buttons(tree, 'Save changes')).toHaveLength(1);
    expect(buttons(tree, 'Unpair this reader')).toHaveLength(1);
  });

  it('gives someone Attend says can’t nothing to change, whatever their role is called', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: false };
    mockReaders.readers = [reader({ status: 'suspended', status_message: 'Paused' })];

    const tree = await renderScreen();

    expect(texts(tree)).toContain('Your role on this event can see its readers but not change them.');
    expect(tree.root.findAll(node => isType(node, 'Switch'))).toHaveLength(0);
    for (const title of ['Save changes', 'Move reader', 'Unpair this reader', 'Take it over']) {
      expect(buttons(tree, title)).toHaveLength(0);
    }
  });

  it('offers a move only to events Attend says this person can manage readers at', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: true };
    mockApp.events = [
      mockApp.event,
      { id: 'evt-2', name: 'Athena', role: 'ops', can_manage_readers: false },
      { id: 'evt-3', name: 'Boreal', role: 'read_only', can_manage_readers: true },
    ];

    const tree = await renderScreen();
    const list = tree.root.find(
      node => isType(node, 'FlatList') && (node.props.data as { value: string }[]).some(item => item.value === 'evt-3')
    );

    expect((list.props.data as { value: string }[]).map(item => item.value)).toEqual(['evt-3']);
  });

  it('goes by Attend’s answer about the freedom waiver switch itself', async () => {
    mockApp.event = {
      id: 'evt-1',
      name: 'Parthenon',
      role: 'event_admin',
      can_view_sensitive_data: false,
      can_show_freedom_waiver_on_readers: true,
    };
    expect(toggles(await renderScreen(), WAIVER)).toHaveLength(1);

    mockApp.event = { ...mockApp.event, can_view_sensitive_data: true, can_show_freedom_waiver_on_readers: false };
    expect(toggles(await renderScreen(), WAIVER)).toHaveLength(0);
  });

  it('says the reader shows no groups at an event without them, and sends nothing about them', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', groups_enabled: false };
    const tree = await renderScreen();

    expect(toggles(tree, GROUPS)).toHaveLength(0);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Groups are not shown', 'Parthenon doesn’t use groups.']));

    await type(tree, 'Reader name', 'Main door');
    await press(tree, 'Save changes');
    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { name: 'Main door' });
  });

  it('keeps the groups switch when the event uses groups, and when Attend hasn’t said', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', groups_enabled: true };
    expect(toggles(await renderScreen(), GROUPS)).toHaveLength(1);

    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
    expect(toggles(await renderScreen(), GROUPS)).toHaveLength(1);
  });

  it('doesn’t offer the freedom waiver display at an event without freedom waivers', async () => {
    mockApp.event = {
      id: 'evt-1',
      name: 'Parthenon',
      role: 'safeguarding_lead',
      can_show_freedom_waiver_on_readers: true,
      freedom_waivers_enabled: false,
    };
    const tree = await renderScreen();

    expect(toggles(tree, WAIVER)).toHaveLength(0);
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['Freedom waiver is not shown', 'Parthenon doesn’t use freedom waivers.'])
    );
  });

  it('still lets a display that is on be switched off there, and says it shows nothing', async () => {
    mockApp.event = {
      id: 'evt-1',
      name: 'Parthenon',
      role: 'event_admin',
      can_show_freedom_waiver_on_readers: false,
      freedom_waivers_enabled: false,
    };
    mockReaders.readers = [reader({ settings: { show_freedom_waiver: true } })];
    const tree = await renderScreen();

    expect(toggles(tree, WAIVER)[0].props.value).toBe(true);
    expect(texts(tree).join(' ')).toContain('Parthenon doesn’t use freedom waivers, so the reader shows nothing');

    await act(async () => toggles(tree, WAIVER)[0].props.onValueChange(false));
    await press(tree, 'Save changes');
    expect(updateReader).toHaveBeenCalledWith('evt-1', 'r-1', { settings: { show_freedom_waiver: false } });
  });
});
