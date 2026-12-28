import React, { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Pressable, StyleSheet, Text } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { CameraView, type BarcodeScanningResult, type BarcodeSettings, type CameraType } from 'expo-camera';
import Ionicons from '@expo/vector-icons/Ionicons';
import { colors } from '../theme/colors';

const QR_SETTINGS: BarcodeSettings = { barcodeTypes: ['qr'] };

const Preview = React.memo(function Preview({ facing, torch, onBarcode }: {
  facing: CameraType;
  torch: boolean;
  onBarcode: (result: BarcodeScanningResult) => void;
}) {
  return (
    <CameraView
      style={StyleSheet.absoluteFill}
      facing={facing}
      enableTorch={torch}
      barcodeScannerSettings={QR_SETTINGS}
      onBarcodeScanned={onBarcode}
    />
  );
});

function subscribeToAppState(notify: () => void) {
  const subscription = AppState.addEventListener('change', notify);
  return () => subscription.remove();
}

// iOS goes "inactive" under the NFC sheet, a Face ID prompt and Control
// Center without leaving the app, so only a real background counts here:
// tearing the preview down for those would cold-start the camera after each.
function isAppInForeground() {
  return AppState.currentState !== 'background';
}

export function useScannerCamera(
  available: boolean,
  facing: CameraType,
  onRead: ((data: string) => void) | null,
  // Phones have no room for a second labelled control beside the event name.
  options: { lightLabel?: boolean } = {}
) {
  const { lightLabel = true } = options;
  const focused = useIsFocused();
  const foreground = useSyncExternalStore(subscribeToAppState, isAppInForeground);
  const [torch, setTorch] = useState(false);
  const visible = available && focused;
  const canLight = visible && foreground && facing === 'back';

  // Discard the previous session's setting before rendering another camera.
  if (!canLight && torch) setTorch(false);

  // Removing the callback tells CameraX to recreate its camera. Keep the
  // analyzer attached and dispatch only to the current committed screen.
  const reader = useRef<typeof onRead>(null);
  useLayoutEffect(() => {
    reader.current = visible ? onRead : null;
    return () => { reader.current = null; };
  }, [visible, onRead]);
  const onBarcode = useCallback(({ data }: BarcodeScanningResult) => {
    if (AppState.currentState === 'active') reader.current?.(data);
  }, []);

  return {
    preview: visible ? <Preview facing={facing} torch={canLight && torch} onBarcode={onBarcode} /> : null,
    lightButton: canLight ? (
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel="Flashlight"
        accessibilityState={{ checked: torch }}
        onPress={() => setTorch(value => !value)}
        style={({ pressed }) => [
          styles.button,
          !lightLabel && styles.iconOnly,
          torch && styles.on,
          pressed && styles.pressed,
        ]}
      >
        <Ionicons name={torch ? 'flashlight' : 'flashlight-outline'} size={18}
          color={torch ? colors.gray[900] : colors.white} />
        {lightLabel ? (
          <Text style={[styles.label, torch && styles.activeLabel]}>Light</Text>
        ) : null}
      </Pressable>
    ) : null,
  };
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48, minWidth: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, paddingHorizontal: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)', backgroundColor: 'rgba(15,23,42,0.90)',
  },
  iconOnly: { width: 48, paddingHorizontal: 0 },
  on: { backgroundColor: colors.yellow, borderColor: colors.yellow },
  label: { color: colors.white, fontSize: 13, fontWeight: '700' },
  activeLabel: { color: colors.gray[900] },
  pressed: { opacity: 0.8 },
});
