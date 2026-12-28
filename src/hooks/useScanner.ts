import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { api } from '../services/api';
import { checkinCodes } from '../services/checkinCodes';
import { nfcService, type NFCReadResult } from '../services/nfc';
import { offlineScans, type QueuedVerdict } from '../services/offlineScans';
import { ParticipantIndex } from '../services/participantIndex';
import {
  SameCodeGate,
  confirmingResult,
  createAttemptId,
  failedResult,
  invalidTicketResult,
  nfcSheetMessage,
  parseQRCode,
  resultFromResponse,
  retryableFailure,
  savedResult,
  scannableContexts,
  selectedContextAfterRefresh,
  type ScannerResult,
} from '../services/scannerCore';
import { verifySignedTicket, type CheckinCodeMaterial } from '../services/signedTicket';
import { syncService } from '../services/sync';
import type { QRCodeData, ScanContext, ScanSource } from '../types';

// How stale the keys and cancelled list may get while the scanner is in use
// online before a successful scan fetches them again.
const CHECKIN_CODES_REFRESH_MS = 5 * 60_000;
// Past this, a saved copy can't vouch for a ticket any more: someone may have
// withdrawn since, or a key may have been retired. A ticket that checks out
// against it is treated as unchecked. A forged one is still turned away.
const CHECKIN_CODES_TRUSTED_MS = 24 * 60 * 60_000;

// Reads in a row with nothing on them before a badge counts as blank.
const NFC_MISSES_BEFORE_FAILING = 3;

interface ScanRequest {
  kind: 'participant' | 'badge';
  identifier: string;
  // Where to look the attendee up locally, when it isn't `identifier`
  // (a signed ticket's registration id).
  lookupId?: string;
  rawData: string;
  source: ScanSource;
  scanContext?: ScanContext;
  attemptId?: string;
  startedAt?: string;
  // What the device made of the code on its own; see services/signedTicket.
  verdict?: QueuedVerdict;
}

export function useScanner(options: {
  lockedContextId?: string;
} = {}) {
  const { lockedContextId } = options;
  const { state, confirmParticipant } = useApp();
  const [isProcessing, setIsProcessing] = useState(false);
  const [lastScan, setLastScan] = useState<ScannerResult | null>(null);
  const [scanContexts, setScanContexts] = useState<ScanContext[]>([]);
  const [contextsEventId, setContextsEventId] = useState<string | null>(null);
  const [selectedContextId, setSelectedContextId] = useState<string | null>(null);
  const [isLoadingContexts, setIsLoadingContexts] = useState(false);
  const processingRef = useRef(false);
  const codeGateRef = useRef(new SameCodeGate(3000));
  const lastRequestRef = useRef<ScanRequest | null>(null);
  const requestAbortRef = useRef<AbortController | null>(null);
  const nfcSessionRef = useRef<AbortController | null>(null);
  const nfcProgressRef = useRef<{ misses: number; missedTagId?: string; handledTagId?: string }>({ misses: 0 });
  const [isNfcActive, setIsNfcActive] = useState(false);
  const checkinCodesRef = useRef<{ eventId: string; material: CheckinCodeMaterial; fetchedAt: number } | null>(null);
  const currentEventId = state.currentEvent?.id ?? null;
  const currentEventIdRef = useRef<string | null>(currentEventId);
  currentEventIdRef.current = currentEventId;
  const participantIndex = useMemo(
    () => new ParticipantIndex(state.participants),
    [state.participants]
  );

  const applyContexts = useCallback((eventId: string, allContexts: ScanContext[]) => {
    const contexts = scannableContexts(allContexts);
    setScanContexts(contexts);
    setContextsEventId(eventId);
    setSelectedContextId(current =>
      selectedContextAfterRefresh(allContexts, contexts, current, lockedContextId)
    );
  }, [lockedContextId]);

  useEffect(() => {
    let cancelled = false;
    const eventId = state.currentEvent?.id;

    codeGateRef.current.reset();
    lastRequestRef.current = null;
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    nfcSessionRef.current?.abort();
    nfcSessionRef.current = null;
    setIsNfcActive(false);
    processingRef.current = false;
    setIsProcessing(false);
    setLastScan(null);
    setScanContexts([]);
    setContextsEventId(null);
    setSelectedContextId(null);
    setIsLoadingContexts(false);

    if (!eventId) {
      setScanContexts([]);
      setContextsEventId(null);
      setSelectedContextId(null);
      return () => {
        cancelled = true;
      };
    }
    const activeEventId = eventId;
    const cacheGeneration = syncService.getCacheGeneration();

    async function loadContexts() {
      setIsLoadingContexts(true);
      const cached = await syncService.getCachedScanContexts(activeEventId);
      if (!cancelled && cached.length > 0) {
        applyContexts(activeEventId, cached);
        setIsLoadingContexts(false);
      }

      try {
        const fresh = await api.getScanContexts(activeEventId);
        if (cancelled) return;
        applyContexts(activeEventId, fresh);
        void syncService.cacheScanContexts(activeEventId, fresh, cacheGeneration);
      } catch (error) {
        if (!cancelled && cached.length === 0) {
          console.error('Failed to load scan contexts:', error);
          setScanContexts([]);
        }
      } finally {
        if (!cancelled) setIsLoadingContexts(false);
      }
    }

    // The keys and cancelled list for checking signed tickets with no
    // connection: the saved copy straight away, a fresh one when online.
    async function loadCheckinCodes() {
      const cachedCodes = await checkinCodes.cached(activeEventId);
      if (!cancelled && cachedCodes) {
        checkinCodesRef.current = { eventId: activeEventId, ...cachedCodes };
      }
      try {
        const fresh = await checkinCodes.refresh(activeEventId);
        if (!cancelled) checkinCodesRef.current = { eventId: activeEventId, ...fresh };
      } catch {
        // Offline, or an Attend without the endpoint yet: the saved copy, or
        // none, which leaves every code to the server.
      }
    }

    checkinCodesRef.current = null;
    void loadContexts();
    void loadCheckinCodes();
    return () => {
      cancelled = true;
    };
  }, [applyContexts, state.currentEvent?.id]);

  // The device's own read of a code, before anything is sent.
  const checkCode = useCallback((parsed: QRCodeData) => {
    const eventId = currentEventIdRef.current;
    const codes = checkinCodesRef.current;
    if (!eventId) return verifySignedTicket(undefined, '', null);
    const check = verifySignedTicket(parsed.ticket, eventId, codes?.eventId === eventId ? codes.material : null);
    if (check.verdict === 'valid' && codes && Date.now() - codes.fetchedAt > CHECKIN_CODES_TRUSTED_MS) {
      return { verdict: 'unverified' as const };
    }
    return check;
  }, []);

  const refreshCheckinCodesIfStale = useCallback((eventId: string) => {
    const codes = checkinCodesRef.current;
    if (codes?.eventId === eventId && Date.now() - codes.fetchedAt < CHECKIN_CODES_REFRESH_MS) return;
    void checkinCodes.refresh(eventId)
      .then(fresh => {
        if (currentEventIdRef.current === eventId) {
          checkinCodesRef.current = { eventId, ...fresh };
        }
      })
      .catch(() => {});
  }, []);

  const contextRequiredResult = useCallback((
    source: ScanSource,
    rawData = ''
  ): ScannerResult => {
    const result = failedResult(new Error('Choose a context before scanning.'), {
      attemptId: createAttemptId(),
      rawData,
      source,
    });
    setLastScan(result);
    return result;
  }, []);

  // When this person was last scanned at this scan point, as far as the
  // device knows: a scan still waiting to send, or one already synced down.
  const earlierScan = useCallback(async (
    eventId: string,
    identifier: string,
    registrationId: string | undefined,
    scanContext: ScanContext | undefined
  ): Promise<string | undefined> => {
    const waiting = await offlineScans.findWaiting({
      eventId,
      scanContextId: scanContext?.id,
      identifier,
      registrationId,
    });
    if (waiting) return waiting.scannedAt;
    if (!registrationId || !scanContext) return undefined;
    const synced = (await syncService.getCachedScans(eventId)).find(scan =>
      scan.participant_event_id === registrationId && scan.scan_context?.id === scanContext.id
    );
    return synced?.scanned_at;
  }, []);

  const runRequest = useCallback(async (
    request: ScanRequest
  ): Promise<ScannerResult | null> => {
    const currentEvent = state.currentEvent;
    if (!currentEvent || processingRef.current) return null;
    const eventId = currentEvent.id;
    if (currentEventIdRef.current !== eventId) return null;

    const scanContext = request.scanContext;
    if (scanContexts.length > 0 && !scanContext) {
      return contextRequiredResult(request.source, request.rawData);
    }

    const cachedParticipant = request.kind === 'badge'
      ? participantIndex.findByNfcToken(request.identifier)
      : participantIndex.find(request.lookupId ?? request.identifier);
    const attemptId = request.attemptId ?? createAttemptId();
    const startedAt = request.startedAt ?? new Date().toISOString();
    const stableRequest = { ...request, attemptId, startedAt };
    const confirming = confirmingResult({
      attemptId,
      rawData: request.rawData,
      source: request.source,
      participant: cachedParticipant,
      scanContext,
    });

    processingRef.current = true;
    setIsProcessing(true);
    const requestController = new AbortController();
    requestAbortRef.current = requestController;
    lastRequestRef.current = stableRequest;
    setLastScan(confirming);

    try {
      const options = {
        scanContextId: scanContext?.id,
        clientScanId: attemptId,
        source: request.source,
        scannedAt: startedAt,
        signal: requestController.signal,
      };
      const response = request.kind === 'badge'
        ? await api.createNfcScan(eventId, request.identifier, options)
        : await api.createScan(eventId, request.identifier, options);
      if (requestController.signal.aborted || currentEventIdRef.current !== eventId) {
        return null;
      }
      const result = resultFromResponse({
        attemptId,
        rawData: request.rawData,
        source: request.source,
        response,
        cachedParticipant,
        scanContext,
      });

      setLastScan(result);
      void confirmParticipant(eventId, response.participant).catch(error => {
        console.warn('[Scanner] Failed to persist confirmed participant:', error);
      });
      // Attend is reachable, so anything saved while it wasn't can go too.
      void offlineScans.flush();
      refreshCheckinCodesIfStale(eventId);
      return result;
    } catch (error) {
      if (requestController.signal.aborted || currentEventIdRef.current !== eventId) {
        return null;
      }
      // No answer, or a server error: keep the scan on the device and send it
      // later, under the same id so it can never be counted twice.
      if (retryableFailure(error)) {
        try {
          const registrationId = request.lookupId ?? cachedParticipant?.participant_event_id;
          // The same ticket shown twice (or a copy of it) at this scan point,
          // caught on the device rather than only once the scans sync.
          const earlier = await earlierScan(eventId, request.identifier, registrationId, scanContext);
          await offlineScans.enqueue({
            clientScanId: attemptId,
            eventId,
            kind: request.kind,
            identifier: request.identifier,
            registrationId,
            scanContextId: scanContext?.id,
            source: request.source,
            scannedAt: startedAt,
            verdict: request.verdict ?? 'unverified',
          });
          if (currentEventIdRef.current !== eventId) return null;
          const saved = savedResult(request.verdict ?? 'unverified', {
            attemptId,
            rawData: request.rawData,
            source: request.source,
            participant: cachedParticipant,
            scanContext,
          }, earlier);
          setLastScan(saved);
          return saved;
        } catch (saveError) {
          console.error('[Scanner] Could not save the scan on this device:', saveError);
        }
      }
      const result = failedResult(error, {
        attemptId,
        rawData: request.rawData,
        source: request.source,
        participant: cachedParticipant,
        scanContext,
      });
      setLastScan(result);
      return result;
    } finally {
      if (requestAbortRef.current === requestController) {
        requestAbortRef.current = null;
        processingRef.current = false;
        setIsProcessing(false);
      }
    }
  }, [
    confirmParticipant,
    contextRequiredResult,
    earlierScan,
    participantIndex,
    refreshCheckinCodesIfStale,
    scanContexts.length,
    state.currentEvent,
  ]);

  // A parsed QR code (camera or NFC): turned away here if its signature
  // fails, otherwise sent with what the device made of it.
  const runParsed = useCallback((
    parsed: QRCodeData,
    rawData: string,
    source: ScanSource,
    scanContext?: ScanContext
  ): Promise<ScannerResult | null> => {
    const check = checkCode(parsed);
    if (check.verdict === 'invalid') {
      const result = invalidTicketResult({ attemptId: createAttemptId(), rawData, source, scanContext });
      setLastScan(result);
      return Promise.resolve(result);
    }

    return runRequest({
      kind: 'participant',
      identifier: parsed.id,
      lookupId: parsed.registrationId,
      rawData,
      source,
      scanContext,
      verdict: check.verdict,
    });
  }, [checkCode, runRequest]);

  const selectedContext = useMemo(() => {
    if (contextsEventId !== currentEventId) return undefined;
    return scanContexts.find(context => context.id === selectedContextId);
  }, [contextsEventId, currentEventId, scanContexts, selectedContextId]);
  const contextsReady = !!currentEventId && contextsEventId === currentEventId;
  const needsContext = scanContexts.length > 0 && !selectedContext;

  const handleScan = useCallback(async (
    data: string,
    source: ScanSource = 'qr'
  ): Promise<ScannerResult | null> => {
    if (processingRef.current) {
      if (source === 'qr') codeGateRef.current.observeWhileBusy(data);
      return null;
    }
    if (!contextsReady || !codeGateRef.current.accept(data)) return null;

    const parsed = parseQRCode(data);
    if (!parsed) {
      const result = failedResult(new Error('Unrecognised QR code'), {
        attemptId: createAttemptId(),
        rawData: data,
        source,
      });
      setLastScan(result);
      return result;
    }

    return runParsed(parsed, data, source, selectedContext);
  }, [contextsReady, runParsed, selectedContext]);

  // One tag from the open NFC session. True when it was a new scan.
  const handleNfcTag = useCallback(async (
    read: NFCReadResult,
    show: (message: string) => Promise<void>
  ): Promise<boolean> => {
    const fail = async (message: string, rawData = '') => {
      const result = failedResult(new Error(message), {
        attemptId: createAttemptId(),
        rawData,
        source: 'nfc',
      });
      setLastScan(result);
      await show(nfcSheetMessage(result));
    };
    const progress = nfcProgressRef.current;

    if (!read.success || !read.payload || !read.type) {
      // A badge lifted away mid-read looks the same as a blank one. Say
      // nothing if it was just scanned, and only fail it if it stays put.
      if (!read.tagId || read.tagId === progress.handledTagId) return false;
      progress.misses = read.tagId === progress.missedTagId ? progress.misses + 1 : 1;
      progress.missedTagId = read.tagId;
      if (progress.misses === 1) {
        await show('Hold the badge still for a moment longer');
      } else if (progress.misses === NFC_MISSES_BEFORE_FAILING) {
        await fail('No Attend data found on this NFC tag.');
      }
      return false;
    }

    progress.misses = 0;
    if (!codeGateRef.current.accept(`nfc:${read.payload}`)) return false;
    progress.handledTagId = read.tagId;

    const parsed = read.type === 'external' ? null : parseQRCode(read.payload);
    if (read.type !== 'external' && !parsed) {
      await fail('Unrecognized Attend NFC data.', read.payload);
      return true;
    }

    await show('Checking…');
    const result = parsed
      ? await runParsed(parsed, read.payload, 'nfc', selectedContext)
      : await runRequest({
        kind: 'badge',
        identifier: read.payload,
        rawData: read.payload,
        source: 'nfc',
        scanContext: selectedContext,
      });
    if (!result) {
      // Another scan was still being sent, so this one never went.
      codeGateRef.current.reset();
      await show('Tap that badge again');
      return false;
    }
    await show(nfcSheetMessage(result));
    return true;
  }, [runParsed, runRequest, selectedContext]);
  // The session outlives many renders; each tag needs the current context
  // and roster rather than the ones from when it opened.
  const handleNfcTagRef = useRef(handleNfcTag);
  useLayoutEffect(() => {
    handleNfcTagRef.current = handleNfcTag;
  }, [handleNfcTag]);

  const stopNFCScanning = useCallback(() => {
    nfcSessionRef.current?.abort();
    nfcSessionRef.current = null;
    setIsNfcActive(false);
  }, []);

  useEffect(() => stopNFCScanning, [stopNFCScanning]);

  // Scans badge after badge until staff cancel the sheet or stop using it.
  const startNFCScanning = useCallback(async (): Promise<void> => {
    if (processingRef.current || nfcSessionRef.current || !contextsReady) return;
    if (needsContext) {
      contextRequiredResult('nfc');
      return;
    }

    const session = new AbortController();
    nfcSessionRef.current = session;
    nfcProgressRef.current = { misses: 0 };
    setIsNfcActive(true);
    try {
      await nfcService.readTags(
        (read, show) => handleNfcTagRef.current(read, show),
        session.signal
      );
    } catch (error) {
      if (session.signal.aborted) return;
      console.warn('[Scanner] NFC session ended:', error);
      setLastScan(failedResult(new Error('NFC stopped. Tap NFC to start again.'), {
        attemptId: createAttemptId(),
        rawData: '',
        source: 'nfc',
      }));
    } finally {
      if (nfcSessionRef.current === session) {
        nfcSessionRef.current = null;
        setIsNfcActive(false);
      }
    }
  }, [contextRequiredResult, contextsReady, needsContext]);

  const retryLastScan = useCallback((): Promise<ScannerResult | null> => {
    const request = lastRequestRef.current;
    if (!request) return Promise.resolve(null);
    return runRequest(request);
  }, [runRequest]);

  const hideLastScan = useCallback(() => {
    setLastScan(null);
  }, []);

  const clearLastScan = useCallback(() => {
    hideLastScan();
    codeGateRef.current.reset();
  }, [hideLastScan]);

  const selectContext = useCallback((contextId: string) => {
    if (lockedContextId) return;
    setSelectedContextId(contextId);
  }, [lockedContextId]);

  return {
    handleScan,
    startNFCScanning,
    stopNFCScanning,
    isNfcActive,
    retryLastScan,
    isProcessing,
    lastScan,
    clearLastScan,
    hideLastScan,
    hasEvent: !!state.currentEvent,
    scanContexts,
    selectedContextId,
    selectContext,
    needsContext,
    isLoadingContexts,
    contextsReady,
  };
}
