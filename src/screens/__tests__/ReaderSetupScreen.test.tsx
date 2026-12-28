import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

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
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios' },
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: 'DateTimePicker',
  DateTimePickerAndroid: {},
}));
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn() }));
jest.mock('@expo/vector-icons/Ionicons', () => ({ __esModule: true, default: 'Ionicons' }));
jest.mock('@sentry/react-native', () => ({ Mask: 'SentryMask' }));
jest.mock('react-native-qrcode-svg', () => ({ __esModule: true, default: 'QRCode' }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn().mockResolvedValue(undefined),
}));

const mockAccess = { canViewParticipantRecords: true };
jest.mock('../../hooks/useEventAccess', () => ({ useEventAccess: () => mockAccess }));
jest.mock('../../hooks/useEventScanContexts', () => ({
  useEventScanContexts: () => ({
    contexts: [
      { id: 'ctx-lunch', name: 'Lunch', checks_in: false, is_airport: false },
      { id: 'ctx-doors', name: 'Doors', checks_in: true, is_airport: false },
    ],
    isLoading: false,
  }),
}));
jest.mock('../../context/AppContext', () => ({
  useApp: () => ({ state: { currentEvent: { id: 'evt-1', name: 'Parthenon' } } }),
}));
jest.mock('../../services/storage', () => ({
  secureStorage: {
    getReaderSetupKey: jest.fn(),
    setReaderSetupKey: jest.fn(),
    removeReaderSetupKey: jest.fn(),
  },
}));
jest.mock('../../services/readerStore', () => ({ rememberReaderName: jest.fn() }));

import { activateKeepAwakeAsync } from 'expo-keep-awake';
import { rememberReaderName } from '../../services/readerStore';
import { secureStorage } from '../../services/storage';
import { ReaderSetupScreen } from '../ReaderSetupScreen';

const storage = jest.mocked(secureStorage);
const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const SECRET = 'hunter2 & co';

type Tree = renderer.ReactTestRenderer;

async function renderScreen(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = renderer.create(
      <ReaderSetupScreen navigation={navigation as never} route={{ key: 'k', name: 'ReaderSetup' } as never} />
    );
  });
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

async function type(tree: Tree, field: 'name' | 'key', value: string) {
  const input = tree.root.find(
    node =>
      (node.type as unknown) === 'TextInput'
      && (field === 'name' ? node.props.placeholder === 'Door 1' : node.props.accessibilityLabel === 'Setup key')
  );
  await act(async () => input.props.onChangeText(value));
}

async function setRemember(tree: Tree, value: boolean) {
  const toggle = tree.root.find(node => (node.type as unknown) === 'Switch');
  await act(async () => toggle.props.onValueChange(value));
}

function codeValue(tree: Tree): string {
  return tree.root.find(node => (node.type as unknown) === 'QRCode').props.value;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.canViewParticipantRecords = true;
  storage.getReaderSetupKey.mockResolvedValue(null);
  storage.setReaderSetupKey.mockResolvedValue(undefined);
  storage.removeReaderSetupKey.mockResolvedValue(undefined);
  jest.mocked(rememberReaderName).mockResolvedValue({});
});

describe('ReaderSetupScreen', () => {
  it('says which readers a setup code is for', async () => {
    const shown = texts(await renderScreen()).join(' ');

    expect(shown).toContain('Setup codes are for readers set up with a token.');
    expect(shown).toContain('A reader showing a pairing code is managed in Attend');
    expect(shown).not.toContain('Hold this code up');
  });

  it('sends a reader that shows a pairing code to pairing instead', async () => {
    const tree = await renderScreen();

    await press(tree, 'Pair a reader');

    expect(navigation.navigate).toHaveBeenCalledWith('ReaderPair');
  });

  it('starts on the scan point that checks people in', async () => {
    const tree = await renderScreen();
    expect(tree.root.findByProps({ accessibilityLabel: 'Scan point: Doors' })).toBeTruthy();
  });

  it('shows a code with the event and scan point ids and nothing else when that is all there is', async () => {
    const tree = await renderScreen();

    await press(tree, 'Show setup code');

    expect(codeValue(tree)).toBe('attend://terminal/setup?v=1&event=evt-1&context=ctx-doors');
    const shown = texts(tree).join(' ');
    expect(shown).toContain('Hold this code up to the reader’s scanner');
    expect(shown).toContain('Doors · Parthenon');
    expect(shown).toContain('This code has no setup key.');
    expect(shown).toContain('first 10 minutes');
    expect(shown).toContain('It shows “Ready” with the event and scan point, or says why not.');
    expect(shown).toContain('The code carries no token.');
    expect(shown).toContain('answers “Managed in Attend”');
    expect(activateKeepAwakeAsync).toHaveBeenCalled();
  });

  it('puts the name and the key in the code, URL-encoded', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', '  Door 1 ');
    await type(tree, 'key', ` ${SECRET} `);

    await press(tree, 'Show setup code');

    expect(codeValue(tree)).toBe(
      'attend://terminal/setup?v=1&event=evt-1&context=ctx-doors&name=Door%201&key=hunter2%20%26%20co'
    );
    const shown = texts(tree).join(' ');
    expect(shown).toContain('Door 1 · Doors · Parthenon');
    expect(shown).toContain('This code carries the setup key you entered.');
    expect(shown).toContain('as “Door 1” on this device, and as “door-1” on others');
  });

  it('never shows the key as text, in a label, or to the next screen', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', 'Door 1');
    await type(tree, 'key', SECRET);
    await press(tree, 'Show setup code');
    await press(tree, 'Watch this reader');

    expect(texts(tree).join(' ')).not.toContain('hunter2');
    const labels = tree.root
      .findAll(node => typeof node.props.accessibilityLabel === 'string')
      .map(node => node.props.accessibilityLabel);
    expect(labels.join(' ')).not.toContain('hunter2');
    expect(JSON.stringify(navigation.navigate.mock.calls)).not.toContain('hunter2');
    expect(JSON.stringify(jest.mocked(rememberReaderName).mock.calls)).not.toContain('hunter2');
  });

  it('hides the key as it is typed, behind the replay mask', async () => {
    const tree = await renderScreen();
    const input = tree.root.findByProps({ accessibilityLabel: 'Setup key' });

    expect(input.props.secureTextEntry).toBe(true);
    expect(input.props.autoCorrect).toBe(false);
    let parent = input.parent;
    while (parent && (parent.type as unknown) !== 'SentryMask') parent = parent.parent;
    expect(parent).not.toBeNull();
  });

  it('keeps the code itself behind the replay mask', async () => {
    const tree = await renderScreen();
    await press(tree, 'Show setup code');

    let parent = tree.root.find(node => (node.type as unknown) === 'QRCode').parent;
    while (parent && (parent.type as unknown) !== 'SentryMask') parent = parent.parent;
    expect(parent).not.toBeNull();
  });

  it('does not keep the key unless asked to', async () => {
    const tree = await renderScreen();
    await type(tree, 'key', SECRET);

    await press(tree, 'Show setup code');

    expect(storage.setReaderSetupKey).not.toHaveBeenCalled();
    expect(storage.removeReaderSetupKey).toHaveBeenCalledTimes(1);
  });

  it('keeps the key in secure storage when asked to', async () => {
    const tree = await renderScreen();
    await type(tree, 'key', ` ${SECRET} `);
    await setRemember(tree, true);
    expect(storage.setReaderSetupKey).not.toHaveBeenCalled();

    await press(tree, 'Show setup code');

    expect(storage.setReaderSetupKey).toHaveBeenCalledWith(SECRET);
  });

  it('brings a remembered key back, and forgets it the moment that is turned off', async () => {
    storage.getReaderSetupKey.mockResolvedValue(SECRET);
    const tree = await renderScreen();

    expect(tree.root.findByProps({ accessibilityLabel: 'Setup key' }).props.value).toBe(SECRET);
    expect(tree.root.find(node => (node.type as unknown) === 'Switch').props.value).toBe(true);

    await setRemember(tree, false);

    expect(storage.removeReaderSetupKey).toHaveBeenCalledTimes(1);
  });

  it('says so when the key could not be saved', async () => {
    storage.setReaderSetupKey.mockRejectedValue(new Error('keychain locked'));
    const tree = await renderScreen();
    await type(tree, 'key', SECRET);
    await setRemember(tree, true);

    await press(tree, 'Show setup code');

    expect(texts(tree).join(' ')).toContain('The setup key couldn’t be saved on this device.');
    expect(codeValue(tree)).toContain('key=hunter2');
  });

  it('remembers the reader’s name for the monitor', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', 'Door 1');

    await press(tree, 'Show setup code');

    expect(rememberReaderName).toHaveBeenCalledWith('evt-1', 'Door 1');
  });

  it('tells staff what the reader will keep of a long name', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', 'Main entrance, north side, left-hand reader by the stairs');

    const hint = texts(tree).join(' ');
    expect(hint).toContain('The reader has room for “Main entrance, north side, left-hand rea”.');
    expect(hint).toContain('Its scans are tagged “main-entrance-north-side-left-ha”.');

    await press(tree, 'Show setup code');
    expect(codeValue(tree)).toContain('&name=Main%20entrance%2C%20north%20side%2C%20left-hand%20rea');
  });

  it('opens the monitor on the reader it just set up', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', 'Door 1');
    await press(tree, 'Show setup code');

    await press(tree, 'Watch this reader');

    expect(navigation.navigate).toHaveBeenCalledWith(
      'ReaderMonitor',
      { reader: 'door-1', scanContextId: 'ctx-doors' },
      { pop: true }
    );
  });

  it('offers no monitor to a role without participant records', async () => {
    mockAccess.canViewParticipantRecords = false;
    const tree = await renderScreen();
    await press(tree, 'Show setup code');

    const shown = texts(tree);
    expect(shown).not.toContain('Watch this reader');
    expect(shown).not.toContain('Open reader monitor');
    expect(shown).toContain('Next reader');
  });

  it('goes on to the next reader with the scan point and key kept', async () => {
    const tree = await renderScreen();
    await type(tree, 'name', 'Door 1');
    await type(tree, 'key', SECRET);
    await press(tree, 'Show setup code');

    await press(tree, 'Next reader');
    await type(tree, 'name', 'Door 2');
    await press(tree, 'Show setup code');

    expect(codeValue(tree)).toBe(
      'attend://terminal/setup?v=1&event=evt-1&context=ctx-doors&name=Door%202&key=hunter2%20%26%20co'
    );
  });
});
