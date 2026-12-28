jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {
  getReaderMonitorView,
  getReaderNames,
  rememberReaderName,
  setReaderMonitorView,
  withReaderName,
} from '../readerStore';
import { secureStorage } from '../storage';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

describe('withReaderName', () => {
  it('files a name under the slug the reader will report', () => {
    expect(withReaderName({}, 'Door 1')).toEqual({ 'door-1': 'Door 1' });
    expect(withReaderName({ 'door-1': 'Door 1' }, '  Side Gate ')).toEqual({
      'door-1': 'Door 1',
      'side-gate': 'Side Gate',
    });
  });

  it('replaces the name when a reader is set up again under the same slug', () => {
    expect(withReaderName({ 'door-1': 'door 1' }, 'Door #1')).toEqual({ 'door-1': 'Door #1' });
  });

  it('keeps the name as the reader does, cut where the reader cuts it', () => {
    const names = withReaderName({}, 'x'.repeat(60));

    expect(names).toEqual({ ['x'.repeat(32)]: 'x'.repeat(40) });
  });

  it('changes nothing for a blank name or one already known', () => {
    const names = { 'door-1': 'Door 1' };

    expect(withReaderName(names, '')).toBe(names);
    expect(withReaderName(names, '   ')).toBe(names);
    expect(withReaderName(names, 'Door 1')).toBe(names);
  });
});

describe('reader names', () => {
  it('starts empty', async () => {
    await expect(getReaderNames('evt-1')).resolves.toEqual({});
  });

  it('remembers names per event', async () => {
    await rememberReaderName('evt-1', 'Door 1');
    await expect(rememberReaderName('evt-1', 'Door 2')).resolves.toEqual({
      'door-1': 'Door 1',
      'door-2': 'Door 2',
    });

    await expect(getReaderNames('evt-1')).resolves.toEqual({ 'door-1': 'Door 1', 'door-2': 'Door 2' });
    await expect(getReaderNames('evt-2')).resolves.toEqual({});
  });

  it('ignores something stored that is not a list of names', async () => {
    await AsyncStorage.setItem('reader_names_evt-1', JSON.stringify(['Door 1']));
    await expect(getReaderNames('evt-1')).resolves.toEqual({});

    await AsyncStorage.setItem('reader_names_evt-1', JSON.stringify({ 'door-1': 7 }));
    await expect(getReaderNames('evt-1')).resolves.toEqual({});

    await AsyncStorage.setItem('reader_names_evt-1', 'not json');
    await expect(getReaderNames('evt-1')).resolves.toEqual({});
  });
});

describe('reader monitor view', () => {
  it('is null until the monitor has been used', async () => {
    await expect(getReaderMonitorView('evt-1')).resolves.toBeNull();
  });

  it('remembers which reader and scan point were followed, per event', async () => {
    await setReaderMonitorView('evt-1', { reader: 'door-1', scanContextId: 'ctx-1' });
    await setReaderMonitorView('evt-2', { reader: null, scanContextId: null });

    await expect(getReaderMonitorView('evt-1')).resolves.toEqual({ reader: 'door-1', scanContextId: 'ctx-1' });
    await expect(getReaderMonitorView('evt-2')).resolves.toEqual({ reader: null, scanContextId: null });
  });

  it('reads anything unusable as "everything"', async () => {
    await AsyncStorage.setItem('reader_monitor_view_evt-1', JSON.stringify({ reader: 4, scanContextId: '' }));

    await expect(getReaderMonitorView('evt-1')).resolves.toEqual({ reader: null, scanContextId: null });
  });
});

describe('the reader setup key', () => {
  it('is kept in the keychain, readable after first unlock like the session', async () => {
    await secureStorage.setReaderSetupKey('s3cret');

    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('reader_setup_key', 's3cret', {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    });
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('is read back, and is simply absent when the keychain cannot be read', async () => {
    jest.mocked(SecureStore.getItemAsync).mockResolvedValueOnce('s3cret');
    await expect(secureStorage.getReaderSetupKey()).resolves.toBe('s3cret');

    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));
    await expect(secureStorage.getReaderSetupKey()).resolves.toBeNull();
  });

  it('can be forgotten', async () => {
    await secureStorage.removeReaderSetupKey();

    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('reader_setup_key');
  });

  it('goes with the session when staff sign out', async () => {
    await secureStorage.clear();

    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('reader_setup_key');
  });

  it('is never written to the log', async () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map(level =>
      jest.spyOn(console, level as 'log').mockImplementation(() => {})
    );
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('keychain full'));
    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error('locked'));

    await secureStorage.setReaderSetupKey('s3cret').catch(() => {});
    await secureStorage.getReaderSetupKey();

    for (const log of logs) {
      expect(JSON.stringify(log.mock.calls)).not.toContain('s3cret');
      log.mockRestore();
    }
  });
});
