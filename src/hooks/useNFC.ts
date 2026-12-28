import { useState, useCallback, useEffect } from 'react';
import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import { nfcService, NFCWriteData } from '../services/nfc';

interface UseNFCReturn {
  isSupported: boolean;
  isEnabled: boolean;
  isWriting: boolean;
  writeTag: (data: NFCWriteData) => Promise<{ success: boolean; error?: string }>;
  cancelOperation: () => Promise<void>;
}

export function useNFC(): UseNFCReturn {
  const [isSupported, setIsSupported] = useState(false);
  const [isEnabled, setIsEnabled] = useState(false);
  const [isWriting, setIsWriting] = useState(false);

  useEffect(() => {
    async function init() {
      if (Platform.OS !== 'ios') {
        setIsSupported(false);
        return;
      }

      const supported = await nfcService.init();
      setIsSupported(supported);

      if (supported) {
        const enabled = await nfcService.isEnabled();
        setIsEnabled(enabled);
      }
    }

    init();
  }, []);

  const writeTag = useCallback(async (data: NFCWriteData): Promise<{ success: boolean; error?: string }> => {
    if (!isSupported) {
      return { success: false, error: 'NFC not supported on this device' };
    }

    setIsWriting(true);
    try {
      const result = await nfcService.writeTag(data);

      if (result.success) {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } else if (result.error !== 'Cancelled') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }

      return result;
    } finally {
      setIsWriting(false);
    }
  }, [isSupported]);

  const cancelOperation = useCallback(async () => {
    await nfcService.cancelOperation();
    setIsWriting(false);
  }, []);

  return {
    isSupported,
    isEnabled,
    isWriting,
    writeTag,
    cancelOperation,
  };
}
