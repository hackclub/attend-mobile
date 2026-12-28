import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Ionicons from '@expo/vector-icons/Ionicons';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useApp } from '../context/AppContext';
import { useBiometric } from '../hooks/useBiometric';
import { useEventAccess } from '../hooks/useEventAccess';
import { useEventScanContexts } from '../hooks/useEventScanContexts';
import { useReaderFeed } from '../hooks/useReaderFeed';
import { useReaders } from '../hooks/useReaders';
import { useReaderParticipants } from '../hooks/useReaderParticipants';
import { useResponsiveLayout } from '../hooks/useResponsiveLayout';
import { Button, EmptyState, Notice } from '../components/forms';
import { FilterChip, makeCardSurface } from '../components/ui';
import { ReaderScanCard, formatClock, personName, standingDisplay } from '../components/ReaderScanCard';
import { ReaderScanRow } from '../components/ReaderScanRow';
import {
  POLL_INTERVAL_MS,
  feedFilter,
  feedHealth,
  formatAge,
  listReaders,
  scanStanding,
  scansForReader,
  type FeedHealth,
  type FeedStatus,
  type ReaderScan,
} from '../services/readerFeed';
import { attendManagesReaders } from '../services/readers';
import {
  getReaderMonitorView,
  getReaderNames,
  setReaderMonitorView,
  type ReaderMonitorView,
  type ReaderNames,
} from '../services/readerStore';
import { useTheme, useThemedStyles, type Theme, type ThemeColors } from '../theme';
import type { Participant, RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'ReaderMonitor'>;

const KEEP_AWAKE_TAG = 'attend-reader-monitor';
// The newest scan gets the card; this many before it are listed under it.
const HISTORY_LIMIT = 30;
const PAIRED_READERS_INTERVAL_MS = 60_000;

/**
 * Who just scanned at a check-in reader, for staff standing beside it.
 *
 * It shows what the scanner's result card shows plus a freedom waiver status,
 * so it opens the way participant details do: behind the device's lock, and
 * only for roles Attend gives participant records to.
 */
export function ReaderMonitorScreen({ route, navigation }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { state } = useApp();
  const event = state.currentEvent;
  const eventId = event?.id ?? null;
  const { canViewParticipantRecords } = useEventAccess();
  const { authenticate } = useBiometric();
  const { useSplitView, isRegular } = useResponsiveLayout();
  const isFocused = useIsFocused();
  const { contexts } = useEventScanContexts(eventId);

  // --- The lock -----------------------------------------------------------
  const [appState, setAppState] = useState(AppState.currentState);
  const [unlocked, setUnlocked] = useState(false);
  const authenticatingRef = useRef(false);
  const leavingRef = useRef(false);
  const appActive = appState === 'active';

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      setAppState(next);
      // Coming back from the background asks again. Within the five minutes
      // an unlock lasts everywhere else in the app, that passes silently.
      if (next === 'background') setUnlocked(false);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!isFocused || !appActive || unlocked || !eventId || !canViewParticipantRecords) return;
    if (authenticatingRef.current || leavingRef.current) return;
    authenticatingRef.current = true;
    void authenticate('Authenticate to open the reader monitor').then(success => {
      authenticatingRef.current = false;
      if (success) {
        setUnlocked(true);
      } else {
        leavingRef.current = true;
        navigation.goBack();
      }
    });
  }, [appActive, authenticate, canViewParticipantRecords, eventId, isFocused, navigation, unlocked]);

  const showing = unlocked && appActive && canViewParticipantRecords;
  const active = showing && isFocused && !!eventId;

  // A stand-mounted iPad must not go to sleep while someone is watching it.
  useEffect(() => {
    if (!active) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [active]);

  // --- Which reader and scan point to follow ------------------------------
  const paramReader = route.params?.reader;
  const paramContext = route.params?.scanContextId;
  const hasParams = paramReader !== undefined || paramContext !== undefined;
  const paramsKey = `${paramReader ?? ''}|${paramContext ?? ''}`;
  const [view, setView] = useState<ReaderMonitorView>({
    reader: paramReader ?? null,
    scanContextId: paramContext ?? null,
  });
  // Arriving again with a reader chosen elsewhere (reader setup's "Watch
  // this reader") follows that reader.
  const [appliedParams, setAppliedParams] = useState(paramsKey);
  if (appliedParams !== paramsKey) {
    setAppliedParams(paramsKey);
    if (hasParams) setView({ reader: paramReader ?? null, scanContextId: paramContext ?? null });
  }

  useEffect(() => {
    if (!eventId || hasParams) return;
    let cancelled = false;
    void getReaderMonitorView(eventId).then(stored => {
      if (!cancelled && stored) setView(stored);
    });
    return () => {
      cancelled = true;
    };
    // Only when the screen opens for an event: later choices are the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId]);

  const choose = useCallback(
    (next: ReaderMonitorView) => {
      setView(next);
      if (eventId) void setReaderMonitorView(eventId, next);
    },
    [eventId]
  );

  // A remembered scan point the event no longer has is not followed.
  const scanContextId =
    view.scanContextId && contexts.length > 0 && !contexts.some(context => context.id === view.scanContextId)
      ? null
      : view.scanContextId;
  const scanContextName = contexts.find(context => context.id === scanContextId)?.name ?? null;

  // The names staff gave readers in reader setup on this device.
  const [names, setNames] = useState<ReaderNames>({});
  useFocusEffect(
    useCallback(() => {
      if (!eventId) return;
      let cancelled = false;
      void getReaderNames(eventId).then(stored => {
        if (!cancelled) setNames(stored);
      });
      return () => {
        cancelled = true;
      };
    }, [eventId])
  );

  // --- The feed -----------------------------------------------------------
  // An Attend that manages readers lists reader scans only, or the followed
  // reader's only, so a busy event's phone scans can't crowd them out of the
  // latest it sends. An older one lists every scan, and reader scans are
  // sorted out of them here.
  const narrowed = attendManagesReaders(event);
  // A reader Attend can't be asked for by name is picked out of the latest
  // reader scans instead, and then an empty screen doesn't mean it has none.
  const askedExactly = narrowed && (!view.reader || !feedFilter(view.reader, true).readersOnly);
  const { scans, seenReaders, status, retry } = useReaderFeed({
    eventId,
    scanContextId,
    reader: view.reader,
    narrowed,
    active,
  });
  // The readers paired in Attend, so one that hasn't scanned anyone yet can
  // be followed, under the name Attend has for it now. They change rarely,
  // and a failure only means the picker lists the readers that have scanned.
  const { readers: paired } = useReaders({ eventId, active, intervalMs: PAIRED_READERS_INTERVAL_MS });
  const readers = useMemo(
    () => listReaders(scans, names, view.reader, paired ?? [], seenReaders),
    [scans, names, view.reader, paired, seenReaders]
  );
  const readerLabels = useMemo(
    () => new Map(readers.map(reader => [reader.key, reader.label])),
    [readers]
  );
  const visible = useMemo(
    () => scansForReader(scans, view.reader).slice(0, HISTORY_LIMIT + 1),
    [scans, view.reader]
  );
  const { find, isLookingUp } = useReaderParticipants({ eventId, scans, visible, active });
  const latest = visible[0];
  const history = useMemo(() => visible.slice(1), [visible]);
  const latestPerson = latest ? find(latest) : undefined;
  const latestStanding = latest ? scanStanding(latest, latestPerson, scans) : null;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  const health = feedHealth(status, now);

  // --- A new scan ---------------------------------------------------------
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => subscription.remove();
  }, []);

  const [arrival] = useState(() => new Animated.Value(1));
  const latestId = latest?.id;
  useEffect(() => {
    if (!latestId || reduceMotion) {
      arrival.setValue(1);
      return;
    }
    arrival.setValue(0.3);
    const animation = Animated.timing(arrival, { toValue: 1, duration: 220, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [arrival, latestId, reduceMotion]);

  // VoiceOver hears each new scan once, when its outcome is known or the app
  // has stopped trying to find out.
  const latestName = personName(latestPerson);
  const latestOutcome = latestStanding ? standingDisplay(latestStanding, colors).label : null;
  const latestContext = latest?.scanContext?.name;
  const latestIsSettling = latest ? isLookingUp(latest) : false;
  const announcedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !latestId || !latestName || latestIsSettling) return;
    if (announcedRef.current === latestId) return;
    announcedRef.current = latestId;
    if (Platform.OS !== 'ios') return;
    AccessibilityInfo.announceForAccessibility(
      [latestOutcome, latestName, latestContext].filter(Boolean).join('. ')
    );
  }, [active, latestContext, latestId, latestIsSettling, latestName, latestOutcome]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <TouchableOpacity
          onPress={() => navigation.navigate('Readers')}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Readers"
        >
          <Ionicons name="hardware-chip-outline" size={26} color={colors.text.accent} />
        </TouchableOpacity>
      ),
    });
  }, [navigation, colors]);

  const openDetails = useCallback(
    (participant: Participant) => navigation.navigate('ParticipantDetail', { participant }),
    [navigation]
  );

  if (!event) {
    return <EmptyState title="No event selected" message="Pick an event on the Events tab first." />;
  }
  if (!canViewParticipantRecords) {
    return (
      <View style={styles.container}>
        <EmptyState
          title="Not available for your role"
          message="The reader monitor shows participant records, which your role on this event doesn’t include."
        />
      </View>
    );
  }
  if (!unlocked) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color={colors.text.accent} />
        <Text style={styles.centeredText}>Authenticating...</Text>
      </View>
    );
  }
  if (!appActive) {
    // What the app switcher shows: nothing about anyone.
    return (
      <View style={[styles.container, styles.centered]}>
        <Ionicons name="lock-closed" size={28} color={colors.gray[400]} />
        <Text style={styles.centeredText}>Reader monitor</Text>
      </View>
    );
  }

  const followedReader = view.reader ? readerLabels.get(view.reader) ?? view.reader : null;
  const labelFor = (scan: ReaderScan) => readerLabels.get(scan.reader) ?? scan.reader;

  const pickers = (
    <View style={styles.pickers}>
      {readers.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          accessibilityLabel="Reader"
        >
          <FilterChip
            label="All readers"
            active={!view.reader}
            onPress={() => choose({ reader: null, scanContextId })}
          />
          {readers.map(reader => (
            <FilterChip
              key={reader.key}
              label={reader.label}
              active={view.reader === reader.key}
              onPress={() => choose({ reader: reader.key, scanContextId })}
            />
          ))}
        </ScrollView>
      ) : null}
      {contexts.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          accessibilityLabel="Scan point"
        >
          <FilterChip
            label="All scan points"
            active={!scanContextId}
            onPress={() => choose({ reader: view.reader, scanContextId: null })}
          />
          {contexts.map(context => (
            <FilterChip
              key={context.id}
              label={context.name}
              active={scanContextId === context.id}
              onPress={() => choose({ reader: view.reader, scanContextId: context.id })}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );

  const newest = latest && latestStanding ? (
    <Animated.View style={{ opacity: arrival }}>
      <ReaderScanCard
        scan={latest}
        participant={latestPerson}
        standing={latestStanding}
        readerLabel={labelFor(latest)}
        lookingUp={isLookingUp(latest)}
        now={now}
        large={isRegular}
        onDetails={latestPerson ? () => openDetails(latestPerson) : undefined}
      />
    </Animated.View>
  ) : health === 'connecting' ? (
    <View style={styles.skeletonCard} accessible accessibilityLabel="Loading the latest scans">
      <View style={styles.skeletonAvatar} />
      <View style={styles.skeletonLines}>
        <View style={[styles.skeletonLine, styles.skeletonPill]} />
        <View style={[styles.skeletonLine, styles.skeletonName]} />
        <View style={[styles.skeletonLine, styles.skeletonMeta]} />
      </View>
    </View>
  ) : (
    <View style={styles.emptyCard}>
      <EmptyState
        title={health === 'live' ? (askedExactly ? 'No reader scans yet' : 'No recent reader scans') : 'No scans to show'}
        message={emptyMessage(health, followedReader, scanContextName, askedExactly)}
        action={
          health === 'live'
            ? <Button title="Set up a reader" icon="hardware-chip-outline" onPress={() => navigation.navigate('Readers')} />
            : undefined
        }
      />
    </View>
  );

  const earlier = history.length > 0 ? (
    <ScanHistory
      history={history}
      scans={scans}
      find={find}
      isLookingUp={isLookingUp}
      readerLabels={readerLabels}
      onOpen={openDetails}
    />
  ) : null;

  return (
    <ScrollView
      style={styles.container}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
    >
      <View style={[styles.column, useSplitView && styles.columnWide]}>
        <FeedStatusBar
          health={health}
          status={status}
          now={now}
          onRetry={retry}
          following={[followedReader, scanContextName].filter(Boolean).join(' at ')}
        />
        {pickers}
        {useSplitView ? (
          <View style={styles.panes}>
            <View style={styles.newestPane}>{newest}</View>
            {earlier ? <View style={styles.historyPane}>{earlier}</View> : null}
          </View>
        ) : (
          <View style={styles.stack}>
            {newest}
            {earlier}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

interface ScanHistoryProps {
  history: ReaderScan[];
  /** Every scan in the feed, for telling a first scan from a repeat. */
  scans: ReaderScan[];
  find: (scan: ReaderScan) => Participant | undefined;
  isLookingUp: (scan: ReaderScan) => boolean;
  readerLabels: Map<string, string>;
  onOpen: (participant: Participant) => void;
}

// Memoized so the clock that ages the newest scan every second doesn't redraw
// thirty rows that haven't changed.
const ScanHistory = React.memo(function ScanHistory({
  history,
  scans,
  find,
  isLookingUp,
  readerLabels,
  onOpen,
}: ScanHistoryProps) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.history}>
      <Text style={styles.heading} accessibilityRole="header">Earlier scans</Text>
      <View style={styles.historyCard}>
        {history.map((scan, position) => {
          const participant = find(scan);
          return (
            <ReaderScanRow
              key={scan.id}
              scan={scan}
              participant={participant}
              standing={scanStanding(scan, participant, scans)}
              readerLabel={readerLabels.get(scan.reader) ?? scan.reader}
              lookingUp={isLookingUp(scan)}
              divider={position > 0}
              onPress={participant ? () => onOpen(participant) : undefined}
            />
          );
        })}
      </View>
    </View>
  );
});

function emptyMessage(
  health: FeedHealth,
  reader: string | null,
  scanPoint: string | null,
  /** Whether Attend was asked for exactly these scans, so none means none. */
  narrowed: boolean
): string {
  if (health !== 'live') {
    return 'This screen isn’t up to date, so it can’t say whether anyone has scanned.';
  }
  const where = scanPoint ? ` at ${scanPoint}` : '';
  const none = narrowed
    ? `${reader ? `${reader} hasn’t` : 'No reader has'} recorded a scan${where} yet.`
    : `None of the latest scans${where} came ${reader ? `from ${reader}` : 'from a reader'}.`;
  return (
    `${none} This screen is live: a scan shows here within a couple of `
    + 'seconds of a reader recording it. A reader with no connection holds its scans and says so on its own '
    + 'screen; they show here, marked as sent late, once it is back online.'
  );
}

/**
 * Says whether a quiet screen can be trusted. Only "Live" means nobody has
 * scanned; every other state says the screen itself is behind, and since when.
 */
function FeedStatusBar({
  health,
  status,
  now,
  onRetry,
  following,
}: {
  health: FeedHealth;
  status: FeedStatus;
  now: number;
  onRetry: () => void;
  following: string;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const lastUpdate = status.lastSuccessAt !== null ? new Date(status.lastSuccessAt).toISOString() : null;
  const behind = lastUpdate
    ? `Last updated at ${formatClock(lastUpdate, true)} (${formatAge(lastUpdate, now)}). Scans made since then are missing from this screen.`
    : 'This screen hasn’t loaded any scans yet.';

  if (health === 'live') {
    return (
      <View style={styles.live} accessible accessibilityLiveRegion="polite">
        <Ionicons name="radio-button-on" size={16} color={colors.status.success} />
        <Text style={styles.liveText}>
          <Text style={styles.liveStrong}>Live</Text>
          {` · checking Attend every ${POLL_INTERVAL_MS / 1000} seconds`}
          {following ? ` · ${following}` : ''}
        </Text>
      </View>
    );
  }
  if (health === 'connecting') {
    return (
      <View accessibilityLiveRegion="polite">
        <Notice tone="info">Connecting to Attend…</Notice>
      </View>
    );
  }
  if (health === 'forbidden') {
    return (
      <View accessibilityLiveRegion="assertive">
        <Notice tone="error">Your role on this event can’t list scans, so there is nothing to show here.</Notice>
      </View>
    );
  }
  const offline = health === 'offline';
  return (
    <View accessibilityLiveRegion="assertive">
      <Notice tone={offline ? 'warning' : 'error'}>
        <Text style={styles.noticeTitle}>
          {offline ? 'This device is offline' : 'Attend isn’t answering'}
        </Text>
        <Text style={styles.noticeText}>
          {behind}
          {offline
            ? ' Readers keep recording scans on their own connection.'
            : ' Trying again automatically.'}
        </Text>
        <View style={styles.noticeAction}>
          <Button title="Try again" icon="refresh" onPress={onRetry} />
        </View>
      </Notice>
    </View>
  );
}

const makeStyles = (colors: ThemeColors, theme: Theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 40 },
  centered: { alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32 },
  centeredText: { fontSize: 16, color: colors.text.secondary },
  // One operational column on a phone; two panes get more room.
  column: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  columnWide: { maxWidth: 1120 },
  live: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 14,
    minHeight: 24,
  },
  liveText: { flex: 1, fontSize: 14, color: colors.gray[600] },
  liveStrong: { fontWeight: '700', color: colors.gray[900] },
  noticeTitle: { fontSize: 15, fontWeight: '700', color: colors.gray[900] },
  noticeText: { fontSize: 14, color: colors.gray[800], lineHeight: 20, marginTop: 2 },
  noticeAction: { flexDirection: 'row', marginTop: 10 },
  pickers: { gap: 8, marginTop: 14 },
  chipRow: { gap: 8, paddingHorizontal: 16 },
  stack: { gap: 20, marginHorizontal: 16, marginTop: 16 },
  panes: { flexDirection: 'row', alignItems: 'flex-start', gap: 20, marginHorizontal: 16, marginTop: 16 },
  newestPane: { flex: 3, maxWidth: 680 },
  historyPane: { flex: 2 },
  history: { gap: 10 },
  heading: { fontSize: 17, fontWeight: '700', color: colors.gray[900] },
  historyCard: { ...makeCardSurface(colors, theme) },
  emptyCard: { ...makeCardSurface(colors, theme), borderRadius: 24 },
  skeletonCard: {
    ...makeCardSurface(colors, theme),
    borderRadius: 24,
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  skeletonAvatar: { width: 96, height: 96, borderRadius: 48, backgroundColor: colors.gray[200] },
  skeletonLines: { flex: 1, gap: 10 },
  skeletonLine: { borderRadius: 8, backgroundColor: colors.gray[200] },
  skeletonPill: { width: 96, height: 30, borderRadius: 15 },
  skeletonName: { width: '75%', height: 26 },
  skeletonMeta: { width: '45%', height: 16 },
});
