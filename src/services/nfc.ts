import NfcManager, { NfcError, NfcEvents, NfcTech, Ndef, type TagEvent } from 'react-native-nfc-manager';

export interface NFCReadResult {
  success: boolean;
  type?: 'uri' | 'text' | 'external' | 'unknown';
  payload?: string;
  error?: string;
  tagId?: string;
}

export interface NFCWriteData {
  badgeUrl: string;
  attendToken: string;
}

// Called for each tag held to the phone. `show` puts text on the iOS NFC
// sheet, which covers the lower half of the screen while reading. Resolves
// true when the tag was a new scan, false when there was nothing to do.
export type NFCTagHandler = (
  read: NFCReadResult,
  show: (message: string) => Promise<void>
) => Promise<boolean>;

const READ_PROMPT = 'Hold a badge near the top of your iPhone';
// iOS ends every reading session after 60 seconds, and refuses a new one
// until the old sheet has finished closing.
const REOPEN_DELAY_MS = 1000;
const MAX_BUSY_RETRIES = 5;
// A tag still in range is found again as soon as polling restarts.
const REPEAT_TAG_DELAY_MS = 300;

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// The library's typed errors carry no message, so go by class.
function isCancelled(error: unknown): boolean {
  return error instanceof NfcError.UserCancel;
}

class NFCService {
  private isInitialized = false;
  private isSupported = false;

  async init(): Promise<boolean> {
    if (this.isInitialized) {
      return this.isSupported;
    }

    try {
      this.isSupported = await NfcManager.isSupported();
      if (this.isSupported) {
        await NfcManager.start();
      }
      this.isInitialized = true;
      return this.isSupported;
    } catch (error) {
      console.error('[NFC] Init error:', error);
      this.isInitialized = true;
      this.isSupported = false;
      return false;
    }
  }

  async isEnabled(): Promise<boolean> {
    if (!this.isSupported) return false;
    try {
      return await NfcManager.isEnabled();
    } catch {
      return false;
    }
  }

  // Reads tag after tag with one NFC sheet, until `signal` aborts, staff
  // cancel the sheet, or a whole session passes with nothing new. Rejects if
  // NFC stops for any other reason.
  async readTags(onTag: NFCTagHandler, signal: AbortSignal): Promise<void> {
    const stop = () => { void this.cleanup(); };
    signal.addEventListener('abort', stop);
    let prompt = READ_PROMPT;
    let busyRetries = 0;

    try {
      while (!signal.aborted) {
        const session = await this.runReadSession(prompt, onTag, signal);
        if (signal.aborted || isCancelled(session.error)) return;

        if (session.error instanceof NfcError.SystemBusy && busyRetries < MAX_BUSY_RETRIES) {
          busyRetries += 1;
        } else if (session.error instanceof NfcError.Timeout) {
          if (session.newScans === 0) return;
          busyRetries = 0;
        } else {
          throw session.error;
        }
        prompt = session.prompt;
        await wait(REOPEN_DELAY_MS);
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  private async runReadSession(
    firstPrompt: string,
    onTag: NFCTagHandler,
    signal: AbortSignal
  ): Promise<{ prompt: string; newScans: number; error: unknown }> {
    let prompt = firstPrompt;
    let newScans = 0;
    // Why the session closed. If it closes while a scan is being sent, the
    // next call only says there is no session, so the event is the one source.
    let closedBy: unknown;
    const show = async (message: string) => {
      prompt = message;
      // The sheet may have closed; the result card still shows the outcome.
      await NfcManager.setAlertMessage(message).catch(() => {});
    };

    NfcManager.setEventListener(NfcEvents.SessionClosed, (error: unknown) => {
      closedBy = error ?? new NfcError.UserCancel();
    });
    try {
      await NfcManager.requestTechnology(NfcTech.Ndef, { alertMessage: prompt });
      while (!signal.aborted) {
        const isNew = await onTag(this.parseTag(await NfcManager.getTag()), show);
        if (isNew) newScans += 1;
        else await wait(REPEAT_TAG_DELAY_MS);
        if (signal.aborted) break;
        await NfcManager.restartTechnologyRequestIOS();
      }
      return { prompt, newScans, error: undefined };
    } catch (error) {
      return { prompt, newScans, error: closedBy ?? error };
    } finally {
      NfcManager.setEventListener(NfcEvents.SessionClosed, null);
      await this.cleanup();
    }
  }

  private parseTag(tag: TagEvent | null | undefined): NFCReadResult {
    if (!tag) return { success: false, error: 'No tag found' };

    const tagId = tag.id;
    const ndefRecords = tag.ndefMessage;

    if (!ndefRecords || ndefRecords.length === 0) {
      return { success: false, error: 'No NDEF data on tag', tagId };
    }

    // First pass: look for hackclub.com:attend external record (priority)
    for (const record of ndefRecords) {
      const tnf = record.tnf;
      const type = record.type;
      const payload = record.payload;

      if (!payload || payload.length === 0) continue;

      const typeBytes = Array.isArray(type) ? type : [];
      const payloadBytes = Array.isArray(payload) ? payload : [];

      // External type record (TNF 0x04) - for hackclub.com:attend token
      if (tnf === 0x04) {
        const typeStr = this.bytesToString(typeBytes);
        if (typeStr === 'hackclub.com:attend') {
          const token = this.bytesToString(payloadBytes);
          return { success: true, type: 'external', payload: token, tagId };
        }
      }
    }

    // Second pass: fall back to URI or text records
    for (const record of ndefRecords) {
      const tnf = record.tnf;
      const type = record.type;
      const payload = record.payload;

      if (!payload || payload.length === 0) continue;

      const typeBytes = Array.isArray(type) ? type : [];
      const payloadBytes = Array.isArray(payload) ? payload : [];

      // URI record (TNF 0x01, Type 'U')
      if (tnf === 0x01 && typeBytes.length > 0 && this.bytesToString(typeBytes) === 'U') {
        const uri = this.decodeUriPayload(payloadBytes);
        return { success: true, type: 'uri', payload: uri, tagId };
      }

      // Text record (TNF 0x01, Type 'T')
      if (tnf === 0x01 && typeBytes.length > 0 && this.bytesToString(typeBytes) === 'T') {
        const text = this.decodeTextPayload(payloadBytes);
        return { success: true, type: 'text', payload: text, tagId };
      }
    }

    // Try to find any readable payload
    const firstRecord = ndefRecords[0];
    if (firstRecord.payload) {
      return {
        success: true,
        type: 'unknown',
        payload: this.bytesToString(firstRecord.payload),
        tagId,
      };
    }

    return { success: false, error: 'Could not parse NDEF data', tagId };
  }

  async writeTag(data: NFCWriteData): Promise<{ success: boolean; error?: string }> {
    try {
      await NfcManager.requestTechnology(NfcTech.Ndef, {
        alertMessage: 'Hold your device near the NFC tag to write',
      });

      const uriRecord = Ndef.uriRecord(data.badgeUrl);
      const externalRecord = Ndef.record(
        Ndef.TNF_EXTERNAL_TYPE,
        'hackclub.com:attend',
        [],
        this.stringToBytes(data.attendToken)
      );

      const bytes = Ndef.encodeMessage([uriRecord, externalRecord]);
      await NfcManager.ndefHandler.writeNdefMessage(bytes);

      return { success: true };
    } catch (error: any) {
      if (isCancelled(error)) return { success: false, error: 'Cancelled' };
      return { success: false, error: error?.message || 'NFC write failed' };
    } finally {
      await this.cleanup();
    }
  }

  async cancelOperation(): Promise<void> {
    try {
      await NfcManager.cancelTechnologyRequest();
    } catch {
      // Ignore cancel errors
    }
  }

  private async cleanup(): Promise<void> {
    try {
      await NfcManager.cancelTechnologyRequest();
    } catch {
      // Ignore cleanup errors
    }
  }

  private decodeUriPayload(payload: number[]): string {
    const prefixByte = payload[0];
    const uriBody = this.bytesToString(payload.slice(1));
    const prefixes: { [key: number]: string } = {
      0x00: '',
      0x01: 'http://www.',
      0x02: 'https://www.',
      0x03: 'http://',
      0x04: 'https://',
      0x05: 'tel:',
      0x06: 'mailto:',
    };
    const prefix = prefixes[prefixByte] || '';
    return prefix + uriBody;
  }

  private decodeTextPayload(payload: number[]): string {
    const statusByte = payload[0];
    const langCodeLen = statusByte & 0x3f;
    return this.bytesToString(payload.slice(1 + langCodeLen));
  }

  private bytesToString(bytes: number[]): string {
    return bytes.map(b => String.fromCharCode(b)).join('');
  }

  private stringToBytes(str: string): number[] {
    return str.split('').map(c => c.charCodeAt(0));
  }
}

export const nfcService = new NFCService();
