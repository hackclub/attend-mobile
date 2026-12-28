import React, { useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useApp } from '../context/AppContext';
import { useEventAccess } from '../hooks/useEventAccess';
import { useEventScanContexts } from '../hooks/useEventScanContexts';
import { useForeground, useNow } from '../hooks/useForeground';
import { useReader } from '../hooks/useReaders';
import {
  Button,
  EmptyState,
  Field,
  KeyValue,
  Notice,
  Section,
  SelectField,
  StatusPill,
  TextField,
  formatDateTime,
} from '../components/forms';
import { makeCardSurface } from '../components/ui';
import { ReaderSettingsFields } from '../components/ReaderSettingsFields';
import { api } from '../services/api';
import { managedReaderKey } from '../services/readerFeed';
import {
  READER_NAME_MAX_LENGTH,
  READER_PICKUP_SECONDS,
  agoInWords,
  attendManagesReaders,
  canChangeReaders,
  eventUsesFreedomWaivers,
  eventUsesGroups,
  formatUptime,
  freedomWaiverSwitch,
  hasQueuedScans,
  isNotFound,
  moveDestinations,
  nfcLabel,
  normalizeReaderDisplayName,
  queuedScansWarning,
  readerErrorMessage,
  readerStatus,
  readerUpdate,
  settingsDraft,
  settingsErrors,
  type ReaderSettingsDraft,
} from '../services/readers';
import { useThemedStyles, type Theme, type ThemeColors } from '../theme';
import type { ReaderUpdate, RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'ReaderDetail'>;

interface ReaderForm {
  name: string;
  scanContextId: string | null;
  settings: ReaderSettingsDraft;
}

type Busy = 'save' | 'takeOver' | 'move' | 'unpair' | null;

/** What became of the reader on this screen, once it is no longer this event's. */
type Gone = { how: 'moved'; name: string; to: string } | { how: 'unpaired'; name: string };

/**
 * One paired check-in reader: what it last reported, and for a role that can
 * change the event, its name, scan point and settings, taking it over, moving
 * it to another event and unpairing it.
 */
export function ReaderDetailScreen({ navigation, route }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { state } = useApp();
  const event = state.currentEvent;
  const user = state.auth.user;
  const { readerId } = route.params;
  const { canViewParticipantRecords } = useEventAccess();
  const { contexts, isLoading: contextsLoading } = useEventScanContexts(event?.id);
  const active = useForeground();
  const now = useNow(active);
  const { reader, gone: notThisEvents, error: loadError, refresh, put } = useReader({
    eventId: event?.id,
    readerId,
    active,
    single: attendManagesReaders(event),
  });

  // Null until staff change something, so the form follows what Attend says.
  const [edit, setEdit] = useState<ReaderForm | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [gone, setGone] = useState<Gone | null>(null);

  const canChange = canChangeReaders(event);
  const waiver = freedomWaiverSwitch(event, user);

  const base = useMemo<ReaderForm | null>(
    () =>
      reader
        ? {
            name: reader.name,
            scanContextId: reader.scan_context?.id ?? null,
            settings: settingsDraft(reader.settings),
          }
        : null,
    [reader]
  );
  const form = edit ?? base;

  const ownContextId = reader?.scan_context?.id ?? null;
  const ownContextName = reader?.scan_context?.name ?? null;
  const contextOptions = useMemo(() => {
    const options = contexts.map(context => ({ value: context.id, label: context.name }));
    // The reader's own scan point stays choosable while the list loads.
    if (ownContextId && ownContextName && !options.some(option => option.value === ownContextId)) {
      options.unshift({ value: ownContextId, label: ownContextName });
    }
    return options;
  }, [contexts, ownContextId, ownContextName]);

  const destinations = useMemo(
    () => (event ? moveDestinations(state.events, event.id) : []),
    [state.events, event]
  );
  const destinationOptions = useMemo(
    () => destinations.map(destination => ({ value: destination.id, label: destination.name })),
    [destinations]
  );

  if (!event) {
    return <EmptyState title="No event selected" message="Pick an event on the Events tab first." />;
  }

  const backToReaders = () => navigation.navigate('Readers', undefined, { pop: true });

  if (gone) {
    return (
      <ScrollView style={styles.container} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        <View style={styles.column}>
          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">
              {gone.how === 'moved' ? `${gone.name} moved to ${gone.to}` : `${gone.name} is unpaired`}
            </Text>
            <Text style={styles.cardText}>
              {gone.how === 'moved'
                ? `It is listed under ${gone.to} now and records its scans there under your name. It picks the move up within ${READER_PICKUP_SECONDS} seconds, as long as it is online.`
                : 'Its token no longer works, and the reader shows a pairing code again.'}
            </Text>
          </View>
          <View style={styles.actions}>
            <Button title="Back to readers" variant="primary" onPress={backToReaders} />
          </View>
        </View>
      </ScrollView>
    );
  }

  if (!reader || !form) {
    if (notThisEvents) {
      return (
        <EmptyState
          title="This reader isn’t paired to this event"
          message="It may have been unpaired or moved to another event."
          action={<Button title="Back to readers" onPress={backToReaders} />}
        />
      );
    }
    if (loadError) {
      return (
        <EmptyState
          title="Couldn’t load this reader"
          message={
            isNotFound(loadError)
              ? 'Attend didn’t find a list of readers for this event.'
              : readerErrorMessage(loadError, 'load this reader')
          }
          action={<Button title="Try again" icon="refresh" onPress={refresh} />}
        />
      );
    }
    return <EmptyState title="Loading reader" />;
  }

  const status = readerStatus(reader);
  const paused = status.state === 'paused';
  const errors = settingsErrors(form.settings);
  const settingsInvalid = Object.keys(errors).length > 0;
  const nameMissing = !normalizeReaderDisplayName(form.name);
  const update = readerUpdate(reader, form);
  const destination = destinations.find(item => item.id === moveTo) ?? null;
  const moveWarning = queuedScansWarning(reader, 'move', now);
  const waiverIsOn = reader.settings?.show_freedom_waiver === true;

  const change = (patch: Partial<ReaderForm>) => {
    setEdit({ ...form, ...patch });
    setSaved(false);
    setFailure(null);
  };

  /** Sends a change and shows the reader as Attend returns it. */
  const send = async (kind: Exclude<Busy, null | 'unpair'>, body: ReaderUpdate, action: string) => {
    setBusy(kind);
    setFailure(null);
    setSaved(false);
    try {
      const updated = await api.updateReader(event.id, reader.id, body);
      return updated;
    } catch (error) {
      setFailure(readerErrorMessage(error, action, 'change'));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!update || settingsInvalid || nameMissing) return;
    const updated = await send('save', update, 'save the changes');
    if (!updated) return;
    put(updated);
    setEdit(null);
    setSaved(true);
  };

  const takeOver = async () => {
    const updated = await send('takeOver', { take_over: true }, 'take this reader over');
    if (updated) put(updated);
  };

  const move = async (to: { id: string; name: string }) => {
    const updated = await send('move', { move_to_event_id: to.id }, 'move this reader');
    if (!updated) return;
    setGone({ how: 'moved', name: updated.name || reader.name, to: to.name });
  };

  const confirmMove = () => {
    if (!destination) return;
    const parts = [
      `It keeps its name and settings, starts at ${destination.name}’s check-in point, and records its scans under your name there.`,
      waiverIsOn
        ? 'Its freedom waiver display is switched off unless you may switch it on at that event.'
        : null,
      moveWarning,
    ].filter(Boolean);
    Alert.alert(`Move ${reader.name} to ${destination.name}?`, parts.join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Move reader', style: moveWarning ? 'destructive' : 'default', onPress: () => void move(destination) },
    ]);
  };

  const unpair = async () => {
    setBusy('unpair');
    setFailure(null);
    try {
      await api.unpairReader(event.id, reader.id);
      setGone({ how: 'unpaired', name: reader.name });
    } catch (error) {
      setFailure(readerErrorMessage(error, 'unpair this reader', 'change'));
    } finally {
      setBusy(null);
    }
  };

  const confirmUnpair = () => {
    const parts = [
      'Its token stops working at once, and the reader will show a pairing code again.',
      queuedScansWarning(reader, 'unpair', now),
    ].filter(Boolean);
    Alert.alert(`Unpair ${reader.name}?`, parts.join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unpair', style: 'destructive', onPress: () => void unpair() },
    ]);
  };

  const lastSeen = status.state === 'online'
    ? 'Online now'
    : reader.last_seen_at
      ? `${agoInWords(reader.last_seen_at, now) ?? 'Earlier'} (${formatDateTime(reader.last_seen_at)})`
      : 'Not reported in yet';
  const uptime = formatUptime(reader.uptime_seconds);
  const operatedByMe = !!reader.operator && reader.operator.id === user?.id;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={styles.container}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">{reader.name}</Text>
            <StatusPill tone={status.tone} label={status.label} />
            <Text style={styles.cardText}>
              {reader.scan_context
                ? `${reader.scan_context.name} · ${event.name}`
                : `No scan point · ${event.name}`}
            </Text>
          </View>

          {loadError ? (
            <Notice tone="warning">
              Couldn’t refresh. This is what Attend last said about the reader, so it may have changed since.
            </Notice>
          ) : null}

          {paused ? (
            <Notice tone="warning">
              <Text style={styles.noticeTitle}>This reader has stopped scanning</Text>
              <Text style={styles.noticeText}>
                {reader.status_message || 'Attend refuses its scans until a staff member takes it over.'}
              </Text>
              {canChange ? (
                <View style={styles.noticeAction}>
                  <Text style={styles.noticeText}>
                    Taking it over records its scans under your name from now on.
                  </Text>
                  <Button
                    title="Take it over"
                    variant="primary"
                    onPress={() => void takeOver()}
                    loading={busy === 'takeOver'}
                    disabled={busy !== null}
                  />
                </View>
              ) : null}
            </Notice>
          ) : null}

          {!reader.scan_context ? (
            <Notice tone="warning">
              {canChange
                ? 'This reader’s scan point was deleted. Choose another below before it can scan.'
                : 'This reader’s scan point was deleted. It can’t scan until someone chooses another.'}
            </Notice>
          ) : null}

          {failure ? <Notice tone="error">{failure}</Notice> : null}

          <Section title="What it last reported">
            <KeyValue label="Last seen">{lastSeen}</KeyValue>
            <KeyValue label="Scans waiting on the reader">
              {reader.queued_scans == null ? 'Not reported' : String(reader.queued_scans)}
            </KeyValue>
            {hasQueuedScans(reader) ? (
              <Text style={styles.footnote}>
                It sends them when it is next online. Moving or unpairing it first loses them.
              </Text>
            ) : null}
            <KeyValue label="Badge reader (NFC)">{nfcLabel(reader.nfc)}</KeyValue>
            {uptime ? <KeyValue label="Running for">{uptime}</KeyValue> : null}
            <KeyValue label="Scans recorded under">
              {reader.operator ? (operatedByMe ? `${reader.operator.name} (you)` : reader.operator.name) : 'Nobody'}
            </KeyValue>
            {canChange && !paused && !operatedByMe ? (
              <Button
                title="Record them under my name"
                variant="link"
                onPress={() => void takeOver()}
                loading={busy === 'takeOver'}
                disabled={busy !== null}
              />
            ) : null}
            {reader.paired_at ? (
              <KeyValue label="Paired">
                {reader.paired_by
                  ? `${formatDateTime(reader.paired_at)} by ${reader.paired_by.name}`
                  : formatDateTime(reader.paired_at)}
              </KeyValue>
            ) : null}
            {canViewParticipantRecords ? (
              <Button
                title="Watch this reader"
                icon="pulse-outline"
                onPress={() =>
                  navigation.navigate('ReaderMonitor', {
                    reader: managedReaderKey(reader.id),
                    scanContextId: reader.scan_context?.id,
                  })
                }
              />
            ) : null}
          </Section>

          <Section
            title="The reader says it is"
            description="This comes from the device and isn’t checked."
          >
            <KeyValue label="Hardware">{reader.hardware || 'Not reported'}</KeyValue>
            <KeyValue label="Serial">{reader.serial || 'Not reported'}</KeyValue>
            <KeyValue label="Firmware">{reader.firmware_version || 'Not reported'}</KeyValue>
          </Section>

          {canChange ? (
            <>
              <Section
                title="Reader"
                description={`The reader picks changes up within ${READER_PICKUP_SECONDS} seconds, as long as it is online.`}
              >
                <Field
                  label="Name"
                  description="What staff call it. Shown on its own screen and beside its scans."
                  error={nameMissing ? 'A reader needs a name.' : null}
                >
                  <TextField
                    value={form.name}
                    onChangeText={name => change({ name })}
                    autoCapitalize="words"
                    autoCorrect={false}
                    returnKeyType="done"
                    maxLength={READER_NAME_MAX_LENGTH}
                    accessibilityLabel="Reader name"
                  />
                </Field>
                <Field
                  label="Scan point"
                  description="What a tap on this reader records. Scans it has queued for another scan point of this event are still accepted."
                >
                  <SelectField
                    title="Scan point"
                    value={form.scanContextId}
                    options={contextOptions}
                    onChange={scanContextId => change({ scanContextId })}
                    placeholder={contextsLoading ? 'Loading scan points' : 'Choose a scan point'}
                    disabled={contextOptions.length === 0}
                  />
                </Field>
              </Section>

              <ReaderSettingsFields
                draft={form.settings}
                onChange={settings => change({ settings })}
                errors={errors}
                waiver={waiver}
                waiverIsOn={waiverIsOn}
                eventName={event.name}
                usesGroups={eventUsesGroups(event)}
                usesFreedomWaivers={eventUsesFreedomWaivers(event)}
              />

              <View style={styles.actions}>
                {saved ? (
                  <Text style={styles.savedText} accessibilityLiveRegion="polite">
                    {`Saved. The reader picks it up within ${READER_PICKUP_SECONDS} seconds, as long as it is online.`}
                  </Text>
                ) : null}
                <Button
                  title="Save changes"
                  variant="primary"
                  onPress={() => void save()}
                  loading={busy === 'save'}
                  disabled={!update || settingsInvalid || nameMissing || busy !== null}
                />
                {edit ? (
                  <Button
                    title="Discard changes"
                    variant="link"
                    onPress={() => {
                      setEdit(null);
                      setFailure(null);
                    }}
                  />
                ) : null}
              </View>

              {destinationOptions.length > 0 ? (
                <Section
                  title="Move to another event"
                  description="The reader keeps its name and settings, and starts at the other event’s check-in point. It records its scans under your name there."
                >
                  {moveWarning ? <Text style={styles.warningText}>{moveWarning}</Text> : null}
                  <Field label="Event">
                    <SelectField
                      title="Move to event"
                      value={moveTo}
                      options={destinationOptions}
                      onChange={setMoveTo}
                      placeholder="Choose an event"
                    />
                  </Field>
                  <Button
                    title="Move reader"
                    onPress={confirmMove}
                    loading={busy === 'move'}
                    disabled={!destination || busy !== null}
                  />
                </Section>
              ) : null}

              <Section
                title="Unpair"
                description="Its token stops working at once and the reader shows a pairing code again. Do this if a reader is lost, stolen or being put away."
              >
                <Button
                  title="Unpair this reader"
                  variant="destructive"
                  onPress={confirmUnpair}
                  loading={busy === 'unpair'}
                  disabled={busy !== null}
                />
              </Section>
            </>
          ) : (
            <View style={styles.actions}>
              <Text style={styles.footnote}>Your role on this event can see its readers but not change them.</Text>
            </View>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: ThemeColors, theme: Theme) => StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 40 },
  column: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  actions: { gap: 10, paddingHorizontal: 16, paddingTop: 18 },
  footnote: { fontSize: 14, lineHeight: 20, color: colors.gray[600] },
  warningText: { fontSize: 14, lineHeight: 20, color: colors.gray[900], fontWeight: '600' },
  savedText: { fontSize: 14, lineHeight: 20, color: colors.gray[800] },
  card: {
    ...makeCardSurface(colors, theme),
    borderRadius: 24,
    marginHorizontal: 16,
    marginTop: 14,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    fontSize: 24,
    lineHeight: 29,
    fontWeight: '800',
    letterSpacing: -0.3,
    color: colors.gray[900],
    textAlign: 'center',
  },
  cardText: { fontSize: 15, lineHeight: 21, color: colors.gray[700], textAlign: 'center' },
  noticeTitle: { fontSize: 15, fontWeight: '700', color: colors.gray[900] },
  noticeText: { fontSize: 14, lineHeight: 20, color: colors.gray[800], marginTop: 2 },
  noticeAction: { gap: 10, marginTop: 8 },
});
