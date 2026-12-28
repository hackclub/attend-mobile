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
  Alert: { alert: (title: string, message?: string, buttons?: AlertButton[]) => mockAlert(title, message, buttons) },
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

const mockCamera: { permission: { granted: boolean } | null } = { permission: { granted: true } };
const mockRequestPermission = jest.fn();
jest.mock('expo-camera', () => ({
  CameraView: 'CameraView',
  useCameraPermissions: () => [mockCamera.permission, mockRequestPermission],
}));

const mockClock = { now: 0, foreground: true };
jest.mock('../../hooks/useForeground', () => ({
  useForeground: () => mockClock.foreground,
  useNow: () => mockClock.now,
}));

const mockAccess = { canViewParticipantRecords: true };
jest.mock('../../hooks/useEventAccess', () => ({ useEventAccess: () => mockAccess }));

const mockContexts: { contexts: { id: string; name: string; checks_in: boolean; is_airport: boolean }[] } = {
  contexts: [],
};
jest.mock('../../hooks/useEventScanContexts', () => ({
  useEventScanContexts: () => ({ contexts: mockContexts.contexts, isLoading: false }),
}));

const mockApp: {
  event: {
    id: string;
    name: string;
    role?: string;
    can_view_sensitive_data?: boolean;
    can_manage_readers?: boolean;
    can_show_freedom_waiver_on_readers?: boolean;
    groups_enabled?: boolean;
    freedom_waivers_enabled?: boolean;
  } | null;
  user: { id: string; global_admin?: boolean };
} = { event: null, user: { id: 'user-1' } };
jest.mock('../../context/AppContext', () => ({
  useApp: () => ({ state: { currentEvent: mockApp.event, events: [], auth: { user: mockApp.user } } }),
}));

jest.mock('../../services/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return { api: { getReaderPairing: jest.fn(), pairReader: jest.fn(), denyReaderPairing: jest.fn() }, ApiError };
});

import { api, ApiError } from '../../services/api';
import { ReaderPairScreen } from '../ReaderPairScreen';

const getReaderPairing = jest.mocked(api.getReaderPairing);
const pairReader = jest.mocked(api.pairReader);
const denyReaderPairing = jest.mocked(api.denyReaderPairing);
const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const NOW = Date.parse('2026-12-28T12:00:00Z');

type Tree = renderer.ReactTestRenderer;
type Node = renderer.ReactTestInstance;

let mounted: Tree | null = null;

async function renderScreen(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = renderer.create(
      <ReaderPairScreen navigation={navigation as never} route={{ key: 'k', name: 'ReaderPair' } as never} />
    );
  });
  mounted = tree;
  return tree;
}

const isType = (node: Node, type: string) => (node.type as unknown) === type;

function texts(tree: Tree): string[] {
  return tree.root
    .findAll(node => isType(node, 'Text'))
    .map(node => node.children.filter(child => typeof child === 'string').join(''))
    .filter(Boolean);
}

function button(tree: Tree, title: string): Node {
  return tree.root.find(
    node =>
      isType(node, 'TouchableOpacity')
      && node.findAll(child => isType(child, 'Text') && child.children.includes(title)).length > 0
  );
}

function hasButton(tree: Tree, title: string): boolean {
  return tree.root.findAll(
    node =>
      isType(node, 'TouchableOpacity')
      && node.findAll(child => isType(child, 'Text') && child.children.includes(title)).length > 0
  ).length > 0;
}

async function press(tree: Tree, title: string) {
  const target = button(tree, title);
  expect(target.props.disabled).toBeFalsy();
  await act(async () => target.props.onPress());
}

async function type(tree: Tree, label: string, value: string) {
  const input = tree.root.find(node => isType(node, 'TextInput') && node.props.accessibilityLabel === label);
  await act(async () => input.props.onChangeText(value));
}

function field(tree: Tree, label: string): Node {
  return tree.root.find(node => isType(node, 'TextInput') && node.props.accessibilityLabel === label);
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

/** Gets as far as the approval step for the reader showing KQ7M-2XWP. */
async function findReader(tree: Tree) {
  await type(tree, 'Pairing code', 'kq7m2xwp');
  await press(tree, 'Find this reader');
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  jest.clearAllMocks();
  mockClock.now = NOW;
  mockClock.foreground = true;
  mockCamera.permission = { granted: true };
  mockAccess.canViewParticipantRecords = true;
  mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_view_sensitive_data: false };
  mockApp.user = { id: 'user-1', global_admin: false };
  mockContexts.contexts = [
    { id: 'ctx-lunch', name: 'Lunch', checks_in: false, is_airport: false },
    { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false },
  ];
  getReaderPairing.mockResolvedValue({
    user_code: 'KQ7M-2XWP',
    hardware: 'proxmobil3',
    serial: 'PM3-0042',
    firmware_version: null,
    expires_in: 840,
  });
  pairReader.mockResolvedValue({
    id: 'r-1',
    name: 'Front door',
    event_id: 'evt-1',
    scan_context: { id: 'ctx-doors', name: 'Doors', checks_in: true },
  });
});

afterEach(async () => {
  if (mounted) await act(async () => mounted?.unmount());
  mounted = null;
  jest.useRealTimers();
});

describe('entering the code', () => {
  it('leads with the warning, before anything can be entered', async () => {
    const shown = texts(await renderScreen());

    expect(shown[0]).toBe('Only pair a reader that is in front of you');
    expect(shown[1]).toContain('If someone sent you a code or a link, don’t use it');
    expect(shown.indexOf('Only pair a reader that is in front of you')).toBeLessThan(shown.indexOf('Pairing code'));
  });

  it('shows the code the way the reader does, and waits for a whole one', async () => {
    const tree = await renderScreen();

    await type(tree, 'Pairing code', 'kq7m2');

    expect(field(tree, 'Pairing code').props.value).toBe('KQ7M-2');
    expect(button(tree, 'Find this reader').props.disabled).toBe(true);

    await type(tree, 'Pairing code', 'kq7m 2xwp');

    expect(field(tree, 'Pairing code').props.value).toBe('KQ7M-2XWP');
    expect(button(tree, 'Find this reader').props.disabled).toBe(false);
    expect(getReaderPairing).not.toHaveBeenCalled();
  });

  it('says which characters no code has, without asking Attend', async () => {
    const tree = await renderScreen();

    await type(tree, 'Pairing code', 'KQ7M-2XW0');

    expect(texts(tree).join(' ')).toContain('Pairing codes never contain 0.');
    expect(button(tree, 'Find this reader').props.disabled).toBe(true);
    expect(getReaderPairing).not.toHaveBeenCalled();
  });

  it('says so when no reader is waiting with the code, and approves nothing', async () => {
    getReaderPairing.mockRejectedValue(new ApiError('No reader is waiting with that code', 404));
    const tree = await renderScreen();

    await findReader(tree);

    const shown = texts(tree).join(' ');
    expect(shown).toContain('No reader is waiting with the code KQ7M-2XWP.');
    expect(shown).toContain('it shows a new one when the old one runs out');
    expect(shown).not.toContain('Pair this reader?');
    expect(pairReader).not.toHaveBeenCalled();
  });

  it('shows Attend’s own words when it refuses the lookup', async () => {
    getReaderPairing.mockRejectedValue(new ApiError('Too many lookups. Wait a minute.', 429));
    const tree = await renderScreen();

    await findReader(tree);

    expect(texts(tree)).toContain('Too many lookups. Wait a minute.');
  });

  it('offers nothing to a role that can’t change the event', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only' };

    const tree = await renderScreen();

    expect(texts(tree)).toContain('Your role can’t pair readers');
    expect(tree.root.findAll(node => isType(node, 'TextInput'))).toHaveLength(0);
    expect(hasButton(tree, 'Find this reader')).toBe(false);
  });

  it('points a token reader at setup codes', async () => {
    const tree = await renderScreen();

    await press(tree, 'Show a setup code');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderSetup');
  });
});

describe('scanning the reader’s QR code', () => {
  function camera(tree: Tree): Node {
    return tree.root.find(node => isType(node, 'CameraView'));
  }

  it('reads the pairing link off the reader and looks its code up', async () => {
    const tree = await renderScreen();
    await press(tree, 'Scan the QR code on the reader');

    expect(camera(tree).props.barcodeScannerSettings).toEqual({ barcodeTypes: ['qr'] });
    await act(async () =>
      camera(tree).props.onBarcodeScanned({ data: 'https://attend.hackclub.com/readers/pair?code=KQ7M-2XWP' })
    );

    expect(getReaderPairing).toHaveBeenCalledWith('KQ7M2XWP', expect.anything());
    expect(texts(tree)).toContain('Pair this reader?');
  });

  it('looks nothing up for a code that isn’t a reader’s, and says so', async () => {
    const tree = await renderScreen();
    await press(tree, 'Scan the QR code on the reader');

    await act(async () =>
      camera(tree).props.onBarcodeScanned({ data: 'attend://terminal/setup?v=1&event=e&context=c' })
    );
    await act(async () =>
      camera(tree).props.onBarcodeScanned({ data: 'https://evil.example/login?code=KQ7M-2XWP' })
    );

    expect(getReaderPairing).not.toHaveBeenCalled();
    expect(texts(tree).join(' ')).toContain('That isn’t a reader’s pairing code.');
  });

  it('looks a code up once, however many frames show it', async () => {
    const tree = await renderScreen();
    await press(tree, 'Scan the QR code on the reader');
    const read = camera(tree).props.onBarcodeScanned;

    await act(async () => {
      read({ data: 'https://attend.hackclub.com/readers/pair?code=KQ7M-2XWP' });
      read({ data: 'https://attend.hackclub.com/readers/pair?code=KQ7M-2XWP' });
    });

    expect(getReaderPairing).toHaveBeenCalledTimes(1);
  });

  it('turns the camera off while the screen isn’t on show', async () => {
    mockClock.foreground = false;
    const tree = await renderScreen();

    await press(tree, 'Scan the QR code on the reader');

    expect(tree.root.findAll(node => isType(node, 'CameraView'))).toHaveLength(0);
  });

  it('asks for the camera, and lets staff type the code instead', async () => {
    mockCamera.permission = { granted: false };
    const tree = await renderScreen();
    await press(tree, 'Scan the QR code on the reader');

    expect(tree.root.findAll(node => isType(node, 'CameraView'))).toHaveLength(0);
    await press(tree, 'Allow camera');
    expect(mockRequestPermission).toHaveBeenCalled();

    await press(tree, 'Type the code instead');
    expect(field(tree, 'Pairing code')).toBeDefined();
  });
});

describe('approving', () => {
  it('names the exact code and warns before asking for anything else', async () => {
    const tree = await renderScreen();

    await findReader(tree);

    const shown = texts(tree);
    expect(shown).toContain('KQ7M-2XWP');
    expect(shown).toContain('is asking to be paired to Parthenon.');
    const warning = shown.indexOf('Only approve a reader that is in front of you');
    expect(warning).toBeGreaterThan(-1);
    expect(shown[warning + 1]).toContain('Check that its screen shows KQ7M-2XWP right now.');
    expect(shown[warning + 1]).toContain('don’t approve it');
    expect(warning).toBeLessThan(shown.indexOf('The reader says it is'));
    expect(warning).toBeLessThan(shown.indexOf('Name'));
  });

  it('shows what the device says about itself as a claim, not a fact', async () => {
    const tree = await renderScreen();

    await findReader(tree);

    const shown = texts(tree);
    expect(shown).toContain('This comes from the device and isn’t checked. The code on its screen is what counts.');
    expect(shown).toEqual(expect.arrayContaining(['proxmobil3', 'PM3-0042', 'Not reported']));
  });

  it('won’t pair a reader without a name', async () => {
    const tree = await renderScreen();
    await findReader(tree);

    expect(button(tree, 'Pair reader KQ7M-2XWP').props.disabled).toBe(true);
    await type(tree, 'Reader name', '   ');
    expect(button(tree, 'Pair reader KQ7M-2XWP').props.disabled).toBe(true);
    expect(pairReader).not.toHaveBeenCalled();
  });

  it('pairs to the check-in point with the reader’s own settings unless told otherwise', async () => {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', ' Front  door ');

    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(pairReader).toHaveBeenCalledTimes(1);
    expect(pairReader).toHaveBeenCalledWith('evt-1', {
      user_code: 'KQ7M2XWP',
      name: 'Front door',
      scan_context_id: 'ctx-doors',
    });
  });

  it('leaves the scan point to Attend when the event’s scan points couldn’t be loaded', async () => {
    mockContexts.contexts = [];
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(pairReader).toHaveBeenCalledWith('evt-1', { user_code: 'KQ7M2XWP', name: 'Front door' });
  });

  it('sends the scan point and settings staff chose', async () => {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Lunch line');
    await choose(tree, 'ctx-lunch');
    await press(tree, 'Change reader settings');
    await choose(tree, 'reject');
    await type(tree, 'Seconds a result stays on screen', '2,5');
    await act(async () => toggles(tree, 'Show the person’s groups')[0].props.onValueChange(false));

    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(pairReader).toHaveBeenCalledWith('evt-1', {
      user_code: 'KQ7M2XWP',
      name: 'Lunch line',
      scan_context_id: 'ctx-lunch',
      settings: { offline: 'reject', show_group: false, result_seconds: 2.5 },
    });
  });

  it('won’t send a setting Attend would refuse', async () => {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');
    await press(tree, 'Change reader settings');

    await type(tree, 'Screen brightness', '20000');

    expect(texts(tree).join(' ')).toContain('A whole number from 0 to 10000');
    expect(button(tree, 'Pair reader KQ7M-2XWP').props.disabled).toBe(true);
  });

  it('shows why Attend refused, in Attend’s words, and stays put', async () => {
    pairReader.mockRejectedValue(new ApiError('Name is too long (maximum is 60 characters)', 422));
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    await press(tree, 'Pair reader KQ7M-2XWP');

    const shown = texts(tree);
    expect(shown).toContain('Name is too long (maximum is 60 characters)');
    expect(shown).toContain('Pair this reader?');
    expect(shown).not.toContain('Front door is paired');
  });

  it('says so when the code ran out before it was approved', async () => {
    pairReader.mockRejectedValue(new ApiError('No reader is waiting with that code', 404));
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(texts(tree).join(' ')).toContain('No reader is waiting with the code KQ7M-2XWP any more.');
  });

  it('never says a pairing failed when Attend only didn’t answer', async () => {
    pairReader.mockRejectedValue(new ApiError('Request timed out. No scan was confirmed.', 0));
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    await press(tree, 'Pair reader KQ7M-2XWP');

    const shown = texts(tree).join(' ');
    expect(shown).toContain('the app can’t tell whether it did pair the reader');
    expect(shown).toContain('Check the reader list before trying again.');
    expect(shown).not.toContain('No scan was confirmed');
  });

  it('says how long the code has left, and stops when it has run out', async () => {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');
    expect(texts(tree)).toContain('This code can be approved for another 14 min.');

    mockClock.now = NOW + 841_000;
    await type(tree, 'Reader name', 'Front door 2');

    expect(texts(tree).join(' ')).toContain('This code has run out.');
    expect(button(tree, 'Pair reader KQ7M-2XWP').props.disabled).toBe(true);
    await press(tree, 'Enter the new code');
    expect(field(tree, 'Pairing code').props.value).toBe('');
  });

  it('backs out without pairing on an Attend that can’t refuse a code, asking it nothing', async () => {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    await press(tree, 'This isn’t the reader in front of me');

    expect(pairReader).not.toHaveBeenCalled();
    expect(denyReaderPairing).not.toHaveBeenCalled();
    expect(mockAlert).not.toHaveBeenCalled();
    expect(field(tree, 'Pairing code').props.value).toBe('');
    expect(texts(tree)[0]).toBe('Only pair a reader that is in front of you');
  });
});

describe('refusing a code that isn’t the reader in front of them', () => {
  const PAIRING = {
    user_code: 'KQ7M-2XWP',
    hardware: 'proxmobil3',
    serial: 'PM3-0042',
    firmware_version: null,
    expires_in: 840,
    already_paired: [],
  };

  /** The approval step, on an Attend that refuses codes. */
  async function atApproval(): Promise<Tree> {
    getReaderPairing.mockResolvedValue(PAIRING);
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');
    return tree;
  }

  /** Answers the question the screen asked. */
  async function answer(text: 'Cancel' | 'Refuse') {
    const [, , choices] = mockAlert.mock.calls[mockAlert.mock.calls.length - 1];
    await act(async () => choices?.find(choice => choice.text === text)?.onPress?.());
  }

  it('asks first, naming the code, and does nothing when the answer is no', async () => {
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');

    expect(mockAlert.mock.calls[0][0]).toBe('Refuse this pairing?');
    expect(mockAlert.mock.calls[0][1]).toContain('KQ7M-2XWP');
    expect(denyReaderPairing).not.toHaveBeenCalled();

    await answer('Cancel');

    expect(denyReaderPairing).not.toHaveBeenCalled();
    expect(hasButton(tree, 'Pair reader KQ7M-2XWP')).toBe(true);
  });

  it('refuses the code in Attend, then says it no longer works', async () => {
    denyReaderPairing.mockResolvedValue(undefined);
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    expect(denyReaderPairing).toHaveBeenCalledTimes(1);
    expect(denyReaderPairing).toHaveBeenCalledWith('KQ7M2XWP');
    expect(pairReader).not.toHaveBeenCalled();
    expect(field(tree, 'Pairing code').props.value).toBe('');
    expect(texts(tree).join(' ')).toContain(
      'Refused. The code KQ7M-2XWP no longer works, and the reader that showed it starts over with a new one.'
    );
  });

  it('can’t pair the reader while the refusal is on its way', async () => {
    denyReaderPairing.mockReturnValue(new Promise(() => {}));
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    const pair = button(tree, 'Pair reader KQ7M-2XWP');
    expect(pair.props.disabled).toBe(true);
    await act(async () => pair.props.onPress());
    expect(pairReader).not.toHaveBeenCalled();
  });

  it('says so, without claiming a refusal, when nothing was waiting with the code any more', async () => {
    denyReaderPairing.mockRejectedValue(new ApiError('No reader is waiting with that code', 404));
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    const shown = texts(tree).join(' ');
    expect(shown).toContain('Nothing was waiting with the code KQ7M-2XWP any more');
    expect(shown).toContain('someone refused or approved it first');
    expect(shown).not.toContain('Refused. The code');
    expect(field(tree, 'Pairing code').props.value).toBe('');
  });

  it('says the code still works when Attend couldn’t be reached, and can try again', async () => {
    denyReaderPairing.mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValue(undefined);
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    let shown = texts(tree).join(' ');
    expect(shown).toContain('The code KQ7M-2XWP wasn’t refused');
    expect(shown).toContain('It still works until it runs out, so don’t approve it.');
    expect(shown).not.toContain('Refused. The code');

    await press(tree, 'Try refusing it again');

    expect(denyReaderPairing).toHaveBeenCalledTimes(2);
    expect(denyReaderPairing).toHaveBeenLastCalledWith('KQ7M2XWP');
    shown = texts(tree).join(' ');
    expect(shown).toContain('Refused. The code KQ7M-2XWP no longer works');
    expect(shown).not.toContain('wasn’t refused');
  });

  it('shows Attend’s own words when it won’t let this person refuse', async () => {
    denyReaderPairing.mockRejectedValue(new ApiError('You can’t manage readers', 403));
    const tree = await atApproval();

    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    expect(texts(tree).join(' ')).toContain('You can’t manage readers It still works until it runs out');
  });

  it('clears what it said about the last code when another is entered', async () => {
    denyReaderPairing.mockResolvedValue(undefined);
    const tree = await atApproval();
    await press(tree, 'This isn’t the reader in front of me');
    await answer('Refuse');

    await type(tree, 'Pairing code', 'a');

    expect(texts(tree).join(' ')).not.toContain('Refused.');
  });

  it('asks Attend nothing about a code that has already run out', async () => {
    const tree = await atApproval();
    mockClock.now = NOW + 15 * 60 * 1000;
    await type(tree, 'Reader name', 'Front door 2');

    await press(tree, 'Enter the new code');

    expect(mockAlert).not.toHaveBeenCalled();
    expect(denyReaderPairing).not.toHaveBeenCalled();
    expect(field(tree, 'Pairing code').props.value).toBe('');
  });
});

describe('a serial that is already paired', () => {
  const HERE = { id: 'r-7', name: 'Front door', event_id: 'evt-1', event_name: 'Parthenon' };
  const ELSEWHERE = { id: 'r-8', name: 'Side door', event_id: 'evt-2', event_name: 'Athena' };

  async function found(already: (typeof HERE)[] | undefined): Promise<Tree> {
    getReaderPairing.mockResolvedValue({
      user_code: 'KQ7M-2XWP',
      hardware: 'proxmobil3',
      serial: 'PM3-0042',
      firmware_version: null,
      expires_in: 840,
      already_paired: already,
    });
    const tree = await renderScreen();
    await findReader(tree);
    return tree;
  }

  it('says which reader has it and where, and that the old entry is the one to unpair', async () => {
    const shown = texts(await found([HERE, ELSEWHERE])).join(' ');

    expect(shown).toContain('Readers reporting this serial are already paired');
    expect(shown).toContain('Front door at this event, Side door at Athena.');
    expect(shown).toContain('unpair the old entry afterwards');
  });

  it('never lets a matching serial stand in for the code on the reader’s screen', async () => {
    const shown = texts(await found([HERE]));

    expect(shown).toContain('A reader reporting this serial is already paired');
    expect(shown.join(' ')).toContain(
      'The serial is whatever the device says, so it doesn’t show this reader is yours.'
    );
    // The approval warning still comes first, and still names the code.
    expect(shown.indexOf('Only approve a reader that is in front of you'))
      .toBeLessThan(shown.indexOf('A reader reporting this serial is already paired'));
  });

  it('opens the one paired to this event, and offers no way in to another event’s', async () => {
    const tree = await found([HERE, ELSEWHERE]);

    expect(hasButton(tree, 'Open Side door')).toBe(false);
    await press(tree, 'Open Front door');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderDetail', { readerId: 'r-7' });
  });

  it('says nothing when Attend names none, or doesn’t say', async () => {
    expect(texts(await found([])).join(' ')).not.toContain('already paired');
    await act(async () => mounted?.unmount());
    mounted = null;
    expect(texts(await found(undefined)).join(' ')).not.toContain('already paired');
  });
});

describe('what the event uses', () => {
  it('says the reader shows no groups at an event without them, in place of the switch', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: true, groups_enabled: false };
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');

    expect(texts(tree).join(' ')).toContain('Parthenon doesn’t use groups');
    await press(tree, 'Change reader settings');

    expect(toggles(tree, 'Show the person’s groups')).toHaveLength(0);
    expect(texts(tree)).toContain('Groups are not shown');
    await press(tree, 'Pair reader KQ7M-2XWP');
    expect(pairReader.mock.calls[0][1]).not.toHaveProperty('settings');
  });

  it('keeps the groups switch at an event with groups, and when Attend hasn’t said', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', groups_enabled: true };
    let tree = await renderScreen();
    await findReader(tree);
    await press(tree, 'Change reader settings');
    expect(toggles(tree, 'Show the person’s groups')).toHaveLength(1);

    await act(async () => mounted?.unmount());
    mounted = null;
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
    tree = await renderScreen();
    await findReader(tree);
    await press(tree, 'Change reader settings');
    expect(toggles(tree, 'Show the person’s groups')).toHaveLength(1);
  });

  it('doesn’t offer the freedom waiver display at an event without freedom waivers, even to a safeguarding lead', async () => {
    mockApp.event = {
      id: 'evt-1',
      name: 'Parthenon',
      role: 'safeguarding_lead',
      can_show_freedom_waiver_on_readers: true,
      freedom_waivers_enabled: false,
    };
    const tree = await renderScreen();
    await findReader(tree);
    await press(tree, 'Change reader settings');

    expect(toggles(tree, 'Show whether the person has a freedom waiver')).toHaveLength(0);
    expect(texts(tree)).toContain('Parthenon doesn’t use freedom waivers.');
  });
});

describe('what Attend says this person may do', () => {
  it('offers pairing to a role Attend says can manage readers, whatever the role is called', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'read_only', can_manage_readers: true };

    expect(hasButton(await renderScreen(), 'Find this reader')).toBe(true);
  });

  it('offers nothing to one Attend says can’t', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: false };

    const tree = await renderScreen();

    expect(hasButton(tree, 'Find this reader')).toBe(false);
    expect(texts(tree)).toContain('Your role can’t pair readers');
  });
});

describe('the freedom waiver switch', () => {
  const LABEL = 'Show whether the person has a freedom waiver';

  async function openSettings(): Promise<Tree> {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');
    await press(tree, 'Change reader settings');
    return tree;
  }

  it('isn’t offered to someone Attend says can’t switch it on', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_view_sensitive_data: false };

    const tree = await openSettings();

    expect(toggles(tree, LABEL)).toHaveLength(0);
    expect(texts(tree)).toContain('Only a safeguarding lead or a global admin can switch this on.');
    await press(tree, 'Pair reader KQ7M-2XWP');
    expect(pairReader.mock.calls[0][1]).not.toHaveProperty('settings');
  });

  it('is off until a safeguarding lead switches it on', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'safeguarding_lead', can_view_sensitive_data: true };
    const tree = await openSettings();

    expect(toggles(tree, LABEL)[0].props.value).toBe(false);
    await act(async () => toggles(tree, LABEL)[0].props.onValueChange(true));
    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(pairReader.mock.calls[0][1].settings).toEqual({ show_freedom_waiver: true });
  });

  it('goes by Attend’s answer about the switch itself when it gives one', async () => {
    mockApp.event = {
      id: 'evt-1',
      name: 'Parthenon',
      role: 'event_admin',
      can_view_sensitive_data: false,
      can_show_freedom_waiver_on_readers: true,
    };
    let tree = await openSettings();
    expect(toggles(tree, LABEL)).toHaveLength(1);

    await act(async () => mounted?.unmount());
    mounted = null;
    mockApp.event = { ...mockApp.event, can_view_sensitive_data: true, can_show_freedom_waiver_on_readers: false };
    tree = await openSettings();
    expect(toggles(tree, LABEL)).toHaveLength(0);
  });

  it('is offered to a global admin whatever the event says', async () => {
    mockApp.user = { id: 'user-1', global_admin: true };

    const tree = await openSettings();

    expect(toggles(tree, LABEL)).toHaveLength(1);
  });

  it('is offered when Attend hasn’t said, and Attend’s refusal is shown as it came', async () => {
    mockApp.event = { id: 'evt-1', name: 'Parthenon', role: 'event_admin' };
    pairReader.mockRejectedValue(
      new ApiError('Only a safeguarding lead or a global admin can show freedom waivers on a reader', 422)
    );
    const tree = await openSettings();

    expect(texts(tree).join(' ')).toContain('Attend will say if you can’t.');
    await act(async () => toggles(tree, LABEL)[0].props.onValueChange(true));
    await press(tree, 'Pair reader KQ7M-2XWP');

    expect(texts(tree)).toContain(
      'Only a safeguarding lead or a global admin can show freedom waivers on a reader'
    );
  });
});

describe('once paired', () => {
  async function pair(): Promise<Tree> {
    const tree = await renderScreen();
    await findReader(tree);
    await type(tree, 'Reader name', 'Front door');
    await press(tree, 'Pair reader KQ7M-2XWP');
    return tree;
  }

  it('says what the reader now does and under whose name', async () => {
    const shown = texts(await pair());

    expect(shown).toContain('Front door is paired');
    expect(shown).toContain('It records scans for Parthenon at Doors, under your name.');
  });

  it('follows the new reader in the monitor by Attend’s id for it', async () => {
    const tree = await pair();

    await press(tree, 'Watch this reader');

    expect(navigation.navigate).toHaveBeenCalledWith(
      'ReaderMonitor',
      { reader: 'id:r-1', scanContextId: 'ctx-doors' },
      { pop: true }
    );
  });

  it('doesn’t offer the monitor to a role without participant records', async () => {
    mockAccess.canViewParticipantRecords = false;

    const tree = await pair();

    expect(hasButton(tree, 'Watch this reader')).toBe(false);
  });

  it('starts clean for the next reader', async () => {
    const tree = await pair();

    await press(tree, 'Pair another reader');

    expect(field(tree, 'Pairing code').props.value).toBe('');
    expect(texts(tree)[0]).toBe('Only pair a reader that is in front of you');
  });
});
