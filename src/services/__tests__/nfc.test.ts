jest.mock('react-native-nfc-manager', () => {
  class UserCancel extends Error {}
  class Timeout extends Error {}
  class SystemBusy extends Error {}
  return {
    __esModule: true,
    default: {
      requestTechnology: jest.fn(),
      restartTechnologyRequestIOS: jest.fn(),
      getTag: jest.fn(),
      setAlertMessage: jest.fn(),
      setEventListener: jest.fn(),
      cancelTechnologyRequest: jest.fn(),
    },
    NfcError: { UserCancel, Timeout, SystemBusy },
    NfcEvents: { SessionClosed: 'closed' },
    NfcTech: { Ndef: 'Ndef' },
    Ndef: {},
  };
});

import NfcManager, { NfcError, NfcTech, type TagEvent } from 'react-native-nfc-manager';
import { nfcService, type NFCReadResult } from '../nfc';

const nfc = jest.mocked(NfcManager);
const bytes = (text: string) => [...text].map(char => char.charCodeAt(0));

function badge(token: string): TagEvent {
  return {
    id: `tag-${token}`,
    ndefMessage: [{ tnf: 4, type: bytes('hackclub.com:attend'), payload: bytes(token), id: [] }],
  } as unknown as TagEvent;
}

function closeSession(error: Error | null) {
  const listener = nfc.setEventListener.mock.calls.filter(([, callback]) => callback).at(-1)?.[1];
  (listener as ((reason: Error | null) => void) | undefined)?.(error);
}

/** Runs a session to its end, letting any reopen delays pass. */
async function run(
  onTag: (read: NFCReadResult, show: (message: string) => Promise<void>) => Promise<boolean>,
  signal = new AbortController().signal
) {
  const outcome = nfcService.readTags(onTag, signal).then(() => 'ended', (error: unknown) => error);
  await jest.advanceTimersByTimeAsync(20_000);
  return outcome;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  nfc.requestTechnology.mockResolvedValue(NfcTech.Ndef);
  nfc.restartTechnologyRequestIOS.mockResolvedValue(NfcTech.Ndef);
  nfc.setAlertMessage.mockResolvedValue(undefined);
  nfc.cancelTechnologyRequest.mockResolvedValue(undefined);
});

afterEach(() => jest.useRealTimers());

describe('readTags', () => {
  it('reads badge after badge in one session until staff cancel', async () => {
    nfc.getTag.mockResolvedValueOnce(badge('a')).mockResolvedValueOnce(badge('b'));
    nfc.restartTechnologyRequestIOS
      .mockResolvedValueOnce(NfcTech.Ndef)
      .mockRejectedValueOnce(new NfcError.UserCancel());
    const onTag = jest.fn().mockResolvedValue(true);

    expect(await run(onTag)).toBe('ended');
    expect(onTag.mock.calls.map(([read]) => read.payload)).toEqual(['a', 'b']);
    expect(nfc.requestTechnology).toHaveBeenCalledTimes(1);
  });

  it('reopens after the iOS time limit, keeping the last message on the sheet', async () => {
    nfc.getTag.mockResolvedValue(badge('a'));
    nfc.restartTechnologyRequestIOS
      .mockRejectedValueOnce(new NfcError.Timeout())
      .mockRejectedValueOnce(new NfcError.UserCancel());

    expect(await run(async (_read, show) => {
      await show('✓ Scanned');
      return true;
    })).toBe('ended');
    expect(nfc.requestTechnology).toHaveBeenCalledTimes(2);
    expect(nfc.requestTechnology).toHaveBeenLastCalledWith('Ndef', { alertMessage: '✓ Scanned' });
  });

  it('does not reopen after a session with no new scans', async () => {
    nfc.getTag.mockResolvedValue(badge('a'));
    nfc.restartTechnologyRequestIOS.mockRejectedValueOnce(new NfcError.Timeout());

    expect(await run(async () => false)).toBe('ended');
    expect(nfc.requestTechnology).toHaveBeenCalledTimes(1);
  });

  it('waits out the previous sheet closing, but not forever', async () => {
    nfc.requestTechnology.mockRejectedValue(new NfcError.SystemBusy());

    expect(await run(jest.fn())).toBeInstanceOf(NfcError.SystemBusy);
    expect(nfc.requestTechnology).toHaveBeenCalledTimes(6);
  });

  it.each([
    ['ends when cancelled', null, 1],
    ['reopens when timed out', new Error('timeout'), 2],
  ])('%s while a scan is being sent', async (_name, reason, sessions) => {
    nfc.getTag.mockResolvedValue(badge('a'));
    nfc.restartTechnologyRequestIOS.mockRejectedValue(new Error('No active registration'));
    let tags = 0;

    expect(await run(async () => {
      tags += 1;
      closeSession(tags === 1 && reason ? new NfcError.Timeout() : null);
      return true;
    })).toBe('ended');
    expect(nfc.requestTechnology).toHaveBeenCalledTimes(sessions);
  });

  it('closes the sheet and stops when aborted', async () => {
    const controller = new AbortController();
    nfc.getTag.mockResolvedValue(badge('a'));

    expect(await run(async () => {
      controller.abort();
      return true;
    }, controller.signal)).toBe('ended');
    expect(nfc.cancelTechnologyRequest).toHaveBeenCalled();
    expect(nfc.restartTechnologyRequestIOS).not.toHaveBeenCalled();
  });

  it('reports any other failure', async () => {
    const failure = new Error('radio off');
    nfc.requestTechnology.mockRejectedValue(failure);
    expect(await run(jest.fn())).toBe(failure);
  });
});
