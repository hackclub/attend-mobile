import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { AppState, Pressable } from 'react-native';
import { CameraView } from 'expo-camera';
import { useScannerCamera } from '../ScannerCamera';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let mockFocused = true;
let mockNotify: () => void;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('expo-camera', () => ({ CameraView: 'CameraView' }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, notify: () => void) => {
      mockNotify = notify;
      return { remove: jest.fn() };
    },
  },
  Pressable: 'Pressable',
  Text: 'Text',
  StyleSheet: { create: (styles: unknown) => styles },
}));

function Screen({ available = true, front = false, read = null }: {
  available?: boolean;
  front?: boolean;
  read?: ((data: string) => void) | null;
}) {
  const { preview, lightButton } = useScannerCamera(available, front ? 'front' : 'back', read);
  return <>{preview}{lightButton}</>;
}

let tree: renderer.ReactTestRenderer;
beforeEach(() => {
  mockFocused = true;
  act(() => { tree = renderer.create(<Screen />); });
});
afterEach(() => { act(() => tree.unmount()); });

it('keeps the native handler stable and only forwards reads while enabled', () => {
  const read = jest.fn();
  const camera = () => tree.root.findByType(CameraView).props;
  const initial = camera();
  initial.onBarcodeScanned({ data: 'paused' });
  act(() => tree.update(<Screen read={read} />));
  expect(camera().onBarcodeScanned).toBe(initial.onBarcodeScanned);
  expect(camera().barcodeScannerSettings).toBe(initial.barcodeScannerSettings);
  initial.onBarcodeScanned({ data: 'ticket' });
  act(() => tree.update(<Screen />));
  initial.onBarcodeScanned({ data: 'paused' });
  expect(read.mock.calls).toEqual([['ticket']]);
});

it.each(['blur', 'hidden', 'front', 'background'])('resets the light on %s', reason => {
  act(() => tree.root.findByType(Pressable).props.onPress());
  expect(tree.root.findByType(CameraView).props.enableTorch).toBe(true);
  act(() => {
    mockFocused = reason !== 'blur';
    if (reason === 'background') {
      Object.assign(AppState, { currentState: 'background' });
      mockNotify();
    }
    tree.update(<Screen available={reason !== 'hidden'} front={reason === 'front'} />);
  });
  expect(tree.root.findAllByType(Pressable)).toHaveLength(0);
  // The preview survives a camera flip and a trip to the background; it only
  // goes away with the screen itself.
  if (reason === 'front' || reason === 'background') {
    expect(tree.root.findByType(CameraView).props.enableTorch).toBe(false);
  } else {
    expect(tree.root.findAllByType(CameraView)).toHaveLength(0);
  }
  act(() => {
    mockFocused = true;
    Object.assign(AppState, { currentState: 'active' });
    mockNotify();
    tree.update(<Screen />);
  });
  expect(tree.root.findByType(CameraView).props.enableTorch).toBe(false);
});

it('keeps the preview and the light through an iOS "inactive" interruption', () => {
  act(() => tree.root.findByType(Pressable).props.onPress());
  act(() => {
    Object.assign(AppState, { currentState: 'inactive' });
    mockNotify();
  });
  expect(tree.root.findByType(CameraView).props.enableTorch).toBe(true);
  act(() => {
    Object.assign(AppState, { currentState: 'active' });
    mockNotify();
  });
  expect(tree.root.findByType(CameraView).props.enableTorch).toBe(true);
});
