import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useApp } from '../context/AppContext';
import { useEventAccess } from '../hooks/useEventAccess';
import { useEventScanContexts } from '../hooks/useEventScanContexts';
import { useForeground, useNow } from '../hooks/useForeground';
import { Button, EmptyState, Field, KeyValue, Notice, Section, SelectField, TextField } from '../components/forms';
import { makeCardSurface } from '../components/ui';
import { ReaderSettingsFields } from '../components/ReaderSettingsFields';
import { api } from '../services/api';
import { managedReaderKey } from '../services/readerFeed';
import {
  formatPairingCode,
  formatTimeLeft,
  parsePairingCode,
  strangePairingCharacters,
} from '../services/readerPairing';
import {
  READER_NAME_MAX_LENGTH,
  READER_PICKUP_SECONDS,
  canChangeReaders,
  freedomWaiverSwitch,
  isNotFound,
  normalizeReaderDisplayName,
  pairReaderInput,
  readerErrorMessage,
  settingsDraft,
  settingsErrors,
  type ReaderSettingsDraft,
} from '../services/readers';
import { useThemedStyles, type Theme, type ThemeColors } from '../theme';
import type { Reader, ReaderPairing, RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'ReaderPair'>;

/** A pairing Attend described, and when it did. */
interface FoundPairing {
  /** Normalized, as it is sent back to approve. */
  code: string;
  pairing: ReaderPairing;
  /** When the code runs out, as Date.now(), if Attend said how long is left. */
  expiresAt: number | null;
}

const NOT_WAITING =
  'Codes last a few minutes and work once. Check the code on the reader’s screen: it shows a new one when the old one runs out.';

/**
 * Pairs a check-in reader to the event: staff enter or scan the code on the
 * reader's screen, see what the reader says it is, and approve it.
 *
 * Anyone can start a pairing and send its code to a staff member, and whoever
 * approves it hands that device a reader on their event, recording scans in
 * their name. So the screen leads with the one thing that makes approving
 * safe: the reader is in front of you and shows this exact code. What the
 * device claims about itself is shown as a claim.
 */
export function ReaderPairScreen({ navigation }: Props) {
  const styles = useThemedStyles(makeStyles);
  const { state } = useApp();
  const event = state.currentEvent;
  const { canViewParticipantRecords } = useEventAccess();
  const { contexts, isLoading: contextsLoading } = useEventScanContexts(event?.id);
  const active = useForeground();

  const [typed, setTyped] = useState('');
  const [scanning, setScanning] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [found, setFound] = useState<FoundPairing | null>(null);

  const [name, setName] = useState('');
  const [chosenContextId, setChosenContextId] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReaderSettingsDraft>(() => settingsDraft());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [paired, setPaired] = useState<Reader | null>(null);

  const now = useNow(active && found !== null && paired === null, 5_000);
  const lookupRef = useRef<AbortController | null>(null);
  useEffect(() => () => lookupRef.current?.abort(), []);

  const canChange = canChangeReaders(event);
  const waiver = freedomWaiverSwitch(event, state.auth.user);

  // The scan point that checks people in is the usual one for a door, and
  // the one Attend picks itself when none is sent.
  const scanContextId = chosenContextId
    ?? (contexts.find(context => context.checks_in) ?? contexts[0])?.id
    ?? null;
  const contextOptions = useMemo(
    () => contexts.map(context => ({ value: context.id, label: context.name })),
    [contexts]
  );

  const lookUp = useCallback(async (code: string) => {
    lookupRef.current?.abort();
    const controller = new AbortController();
    lookupRef.current = controller;
    setLookingUp(true);
    setLookupError(null);
    try {
      const pairing = await api.getReaderPairing(code, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setFound({
        code,
        pairing,
        expiresAt: typeof pairing.expires_in === 'number' ? Date.now() + pairing.expires_in * 1000 : null,
      });
      setPairError(null);
    } catch (error) {
      if (controller.signal.aborted) return;
      setLookupError(
        isNotFound(error)
          ? `No reader is waiting with the code ${formatPairingCode(code)}. ${NOT_WAITING}`
          : readerErrorMessage(error, 'look the code up')
      );
    } finally {
      if (lookupRef.current === controller) {
        lookupRef.current = null;
        setLookingUp(false);
      }
    }
  }, []);

  const scanned = useCallback(
    (code: string) => {
      setScanning(false);
      setTyped(formatPairingCode(code));
      void lookUp(code);
    },
    [lookUp]
  );

  const startOver = () => {
    setFound(null);
    setPaired(null);
    setTyped('');
    setName('');
    setChosenContextId(null);
    setSettings(settingsDraft());
    setSettingsOpen(false);
    setLookupError(null);
    setPairError(null);
  };

  if (!event) {
    return <EmptyState title="No event selected" message="Pick an event on the Events tab first." />;
  }

  if (!canChange) {
    return (
      <EmptyState
        title="Your role can’t pair readers"
        message={`Pairing a reader to ${event.name} needs a role that can change the event.`}
      />
    );
  }

  // --- Paired ---------------------------------------------------------------
  if (paired) {
    const where = paired.scan_context?.name;
    return (
      <ScrollView style={styles.container} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        <View style={styles.column}>
          <View style={styles.card}>
            <Text style={styles.cardTitle} accessibilityRole="header">{`${paired.name} is paired`}</Text>
            <Text style={styles.cardText}>
              {where
                ? `It records scans for ${event.name} at ${where}, under your name.`
                : `It records scans for ${event.name} under your name.`}
            </Text>
            <Text style={styles.cardText}>
              {`The reader collects this the next time it asks, usually within ${READER_PICKUP_SECONDS} seconds. Its screen then shows the event and scan point.`}
            </Text>
          </View>
          <View style={styles.actions}>
            {canViewParticipantRecords ? (
              <Button
                title="Watch this reader"
                variant="primary"
                icon="pulse-outline"
                onPress={() =>
                  navigation.navigate(
                    'ReaderMonitor',
                    { reader: managedReaderKey(paired.id), scanContextId: paired.scan_context?.id },
                    { pop: true }
                  )
                }
              />
            ) : null}
            <Button title="Pair another reader" icon="add" onPress={startOver} />
            <Button
              title="Done"
              variant="link"
              onPress={() => navigation.navigate('Readers', undefined, { pop: true })}
            />
          </View>
        </View>
      </ScrollView>
    );
  }

  // --- The camera -----------------------------------------------------------
  if (scanning) {
    return <PairingCamera active={active} onCode={scanned} onCancel={() => setScanning(false)} />;
  }

  // --- Approve --------------------------------------------------------------
  if (found) {
    const code = formatPairingCode(found.code);
    const secondsLeft = found.expiresAt === null ? null : Math.round((found.expiresAt - now) / 1000);
    const ranOut = secondsLeft !== null && secondsLeft <= 0;
    const keptName = normalizeReaderDisplayName(name);
    const errors = settingsErrors(settings);
    const settingsInvalid = Object.keys(errors).length > 0;

    const approve = async () => {
      if (!keptName || settingsInvalid || ranOut || pairing) return;
      setPairing(true);
      setPairError(null);
      try {
        const reader = await api.pairReader(
          event.id,
          pairReaderInput({ code: found.code, name: keptName, scanContextId, settings })
        );
        setPaired(reader);
      } catch (error) {
        setPairError(
          isNotFound(error)
            ? `No reader is waiting with the code ${code} any more. ${NOT_WAITING}`
            : readerErrorMessage(error, 'pair the reader', 'change')
        );
      } finally {
        setPairing(false);
      }
    };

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
              <Text style={styles.cardTitle} accessibilityRole="header">Pair this reader?</Text>
              <Text style={styles.cardText}>A check-in reader showing the code</Text>
              <Text style={styles.code} accessibilityLabel={`Code ${found.code.split('').join(' ')}`}>{code}</Text>
              <Text style={styles.cardText}>{`is asking to be paired to ${event.name}.`}</Text>
            </View>

            <Notice tone="warning">
              <Text style={styles.noticeTitle}>Only approve a reader that is in front of you</Text>
              <Text style={styles.noticeText}>
                {`Check that its screen shows ${code} right now. If someone sent you this code or a link, don’t approve it: they would get a reader of their own on your event, recording scans under your name.`}
              </Text>
            </Notice>

            {ranOut ? (
              <Notice tone="error">
                This code has run out. The reader is showing a new one: enter that instead.
              </Notice>
            ) : null}

            <Section
              title="The reader says it is"
              description="This comes from the device and isn’t checked. The code on its screen is what counts."
            >
              <KeyValue label="Hardware">{found.pairing.hardware || 'Not reported'}</KeyValue>
              <KeyValue label="Serial">{found.pairing.serial || 'Not reported'}</KeyValue>
              <KeyValue label="Firmware">{found.pairing.firmware_version || 'Not reported'}</KeyValue>
            </Section>

            <Section title="Reader" description="The reader only ever sees this event.">
              <Field label="Name" description="What staff will call it, like Door 1 or Lunch line.">
                <TextField
                  value={name}
                  onChangeText={setName}
                  placeholder="Door 1"
                  autoCapitalize="words"
                  autoCorrect={false}
                  returnKeyType="done"
                  maxLength={READER_NAME_MAX_LENGTH}
                  accessibilityLabel="Reader name"
                />
              </Field>
              <Field
                label="Scan point"
                description="What a tap on this reader records. You can change it later."
              >
                <SelectField
                  title="Scan point"
                  value={scanContextId}
                  options={contextOptions}
                  onChange={setChosenContextId}
                  placeholder={contextsLoading ? 'Loading scan points' : 'The event’s check-in point'}
                  disabled={contextOptions.length === 0}
                />
              </Field>
            </Section>

            {settingsOpen ? (
              <ReaderSettingsFields
                draft={settings}
                onChange={setSettings}
                errors={errors}
                waiver={waiver}
                waiverIsOn={false}
              />
            ) : (
              <View style={styles.actions}>
                <Text style={styles.footnote}>
                  The reader keeps its own defaults: it shows each person’s groups and nothing about freedom
                  waivers. You can change its settings now or later.
                </Text>
                <Button title="Change reader settings" variant="link" onPress={() => setSettingsOpen(true)} />
              </View>
            )}

            {pairError ? <Notice tone="error">{pairError}</Notice> : null}

            <View style={styles.actions}>
              {secondsLeft !== null && !ranOut ? (
                <Text style={styles.footnote}>{`This code can be approved for another ${formatTimeLeft(secondsLeft)}.`}</Text>
              ) : null}
              <Button
                title={`Pair reader ${code}`}
                variant="primary"
                icon="checkmark"
                onPress={() => void approve()}
                loading={pairing}
                disabled={!keptName || settingsInvalid || ranOut}
              />
              <Button
                title={ranOut ? 'Enter the new code' : 'This isn’t the reader in front of me'}
                variant="link"
                onPress={startOver}
              />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  // --- The code ---------------------------------------------------------------
  const code = parsePairingCode(typed);
  const strange = strangePairingCharacters(typed);

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={styles.container}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          <Notice tone="warning">
            <Text style={styles.noticeTitle}>Only pair a reader that is in front of you</Text>
            <Text style={styles.noticeText}>
              Use the code on its own screen. If someone sent you a code or a link, don’t use it: they would get
              a reader of their own on your event.
            </Text>
          </Notice>

          <Section
            title="Pairing code"
            description="Turn the reader on. A reader that isn’t set up shows a QR code and a short code."
          >
            <Button
              title="Scan the QR code on the reader"
              icon="qr-code-outline"
              onPress={() => {
                setLookupError(null);
                setScanning(true);
              }}
            />
            <Field
              label="Or type the code it shows"
              error={
                strange.length > 0
                  ? `Pairing codes never contain ${strange.join(' or ')}. Check the code on the reader’s screen.`
                  : null
              }
            >
              <TextField
                style={styles.codeInput}
                value={typed}
                onChangeText={text => {
                  setTyped(formatPairingCode(text));
                  setLookupError(null);
                }}
                placeholder="KQ7M-2XWP"
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                returnKeyType="go"
                onSubmitEditing={() => {
                  if (code) void lookUp(code);
                }}
                accessibilityLabel="Pairing code"
              />
            </Field>
          </Section>

          {lookupError ? <Notice tone="error">{lookupError}</Notice> : null}

          <View style={styles.actions}>
            <Button
              title="Find this reader"
              variant="primary"
              icon="search-outline"
              onPress={() => {
                if (code) void lookUp(code);
              }}
              loading={lookingUp}
              disabled={!code}
            />
            <Text style={styles.footnote}>
              A reader with a token in its config doesn’t show a pairing code. It takes its event from a setup
              code instead.
            </Text>
            <Button title="Show a setup code" variant="link" onPress={() => navigation.navigate('ReaderSetup')} />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The camera, reading the QR code on a reader's screen and nothing else. */
function PairingCamera({
  active,
  onCode,
  onCancel,
}: {
  active: boolean;
  onCode: (code: string) => void;
  onCancel: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const [permission, requestPermission] = useCameraPermissions();
  const [notACode, setNotACode] = useState(false);
  const handledRef = useRef(false);

  const read = useCallback(
    ({ data }: BarcodeScanningResult) => {
      if (handledRef.current) return;
      const code = parsePairingCode(data);
      if (!code) {
        setNotACode(true);
        return;
      }
      handledRef.current = true;
      onCode(code);
    },
    [onCode]
  );

  if (!permission) {
    return <EmptyState title="Starting camera" />;
  }

  if (!permission.granted) {
    return (
      <EmptyState
        title="Camera access needed"
        message="Attend uses the camera to read the QR code on the reader’s screen. You can type the code instead."
        action={
          <View style={styles.permissionActions}>
            <Button title="Allow camera" variant="primary" onPress={() => void requestPermission()} />
            <Button title="Type the code instead" variant="link" onPress={onCancel} />
          </View>
        }
      />
    );
  }

  return (
    <View style={styles.camera}>
      {active ? (
        <CameraView
          style={styles.cameraView}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={read}
        />
      ) : null}
      <View style={styles.cameraPanel}>
        <Text style={styles.cameraTitle} accessibilityRole="header">
          Point the camera at the QR code on the reader’s screen
        </Text>
        <Text style={styles.cameraText} accessibilityLiveRegion="polite">
          {notACode
            ? 'That isn’t a reader’s pairing code. A reader shows it beside a short code like KQ7M-2XWP.'
            : 'Only the reader in front of you. Don’t scan a code someone sent you.'}
        </Text>
        <Button title="Type the code instead" onPress={onCancel} />
      </View>
    </View>
  );
}

const makeStyles = (colors: ThemeColors, theme: Theme) => StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 40 },
  column: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  actions: { gap: 10, paddingHorizontal: 16, paddingTop: 18 },
  footnote: { fontSize: 14, lineHeight: 20, color: colors.gray[600] },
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
    fontSize: 21,
    lineHeight: 26,
    fontWeight: '800',
    letterSpacing: -0.3,
    color: colors.gray[900],
    textAlign: 'center',
  },
  cardText: { fontSize: 15, lineHeight: 21, color: colors.gray[700], textAlign: 'center' },
  code: {
    fontSize: 34,
    lineHeight: 42,
    fontWeight: '800',
    letterSpacing: 3,
    fontVariant: ['tabular-nums'],
    color: colors.gray[900],
  },
  codeInput: { fontSize: 22, fontWeight: '700', letterSpacing: 2 },
  noticeTitle: { fontSize: 15, fontWeight: '700', color: colors.gray[900] },
  noticeText: { fontSize: 14, lineHeight: 20, color: colors.gray[800], marginTop: 2 },
  permissionActions: { gap: 10, alignSelf: 'stretch', paddingTop: 8 },
  camera: { flex: 1, backgroundColor: colors.black },
  cameraView: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  cameraPanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 10,
    padding: 20,
    paddingBottom: 32,
    backgroundColor: colors.background,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  cameraTitle: { fontSize: 19, lineHeight: 24, fontWeight: '800', color: colors.gray[900] },
  cameraText: { fontSize: 15, lineHeight: 21, color: colors.gray[700] },
});
