import React, { useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Ionicons from '@expo/vector-icons/Ionicons';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as Sentry from '@sentry/react-native';
import QRCode from 'react-native-qrcode-svg';
import { useApp } from '../context/AppContext';
import { useEventAccess } from '../hooks/useEventAccess';
import { useEventScanContexts } from '../hooks/useEventScanContexts';
import { Button, EmptyState, Field, Notice, Section, SelectField, SwitchRow, TextField } from '../components/forms';
import { makeCardSurface } from '../components/ui';
import { readerSlug } from '../services/readerScans';
import {
  READER_SETUP_WINDOW_MINUTES,
  buildReaderSetupUrl,
  normalizeReaderName,
} from '../services/readerSetup';
import { rememberReaderName } from '../services/readerStore';
import { secureStorage } from '../services/storage';
import { useTheme, useThemedStyles, type Theme, type ThemeColors } from '../theme';
import type { RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'ReaderSetup'>;

const KEEP_AWAKE_TAG = 'attend-reader-setup';

/** What the code on screen was built from. The key itself stays in state. */
interface ShownCode {
  scanContextId: string;
  scanContextName: string;
  name: string;
  slug: string;
  hasKey: boolean;
}

/**
 * Shows the setup code a check-in reader's scanner reads to choose its event
 * and scan point.
 *
 * The setup key is a secret. It is held in this screen's state, goes into the
 * QR code and, only if staff ask, into the keychain. It is never logged,
 * never put in navigation params and never shown as text outside its field.
 */
export function ReaderSetupScreen({ navigation }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { state } = useApp();
  const event = state.currentEvent;
  const { canViewParticipantRecords } = useEventAccess();
  const { contexts, isLoading } = useEventScanContexts(event?.id);
  const { width, height } = useWindowDimensions();

  const [chosenContextId, setChosenContextId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyVisible, setKeyVisible] = useState(false);
  const [rememberKey, setRememberKey] = useState(false);
  const [keyNotSaved, setKeyNotSaved] = useState(false);
  const [shown, setShown] = useState<ShownCode | null>(null);

  // The scan point that checks people in is the usual one for a door.
  const scanContextId = chosenContextId
    ?? (contexts.find(context => context.checks_in) ?? contexts[0])?.id
    ?? null;
  const scanContext = contexts.find(context => context.id === scanContextId);
  const contextOptions = useMemo(
    () => contexts.map(context => ({ value: context.id, label: context.name })),
    [contexts]
  );

  useEffect(() => {
    let cancelled = false;
    void secureStorage.getReaderSetupKey().then(stored => {
      if (cancelled || !stored) return;
      setRememberKey(true);
      // Don't overwrite a key someone has already started typing.
      setKey(current => current || stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The reader has to see the code, so the screen stays on while it's up.
  const codeIsUp = shown !== null;
  useEffect(() => {
    if (!codeIsUp) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [codeIsUp]);

  const keptName = normalizeReaderName(name);
  const slug = readerSlug(keptName);
  const trimmedKey = key.trim();

  const setupUrl = useMemo(
    () =>
      shown && event
        ? buildReaderSetupUrl({
            eventId: event.id,
            scanContextId: shown.scanContextId,
            name: shown.name,
            key: shown.hasKey ? trimmedKey : null,
          })
        : null,
    [event, shown, trimmedKey]
  );

  const changeRememberKey = (remember: boolean) => {
    setRememberKey(remember);
    setKeyNotSaved(false);
    // Turning it off forgets the key at once, not at the next code.
    if (!remember) void secureStorage.removeReaderSetupKey().catch(() => {});
  };

  const showCode = () => {
    if (!event || !scanContext) return;
    if (rememberKey && trimmedKey) {
      secureStorage.setReaderSetupKey(trimmedKey).then(
        () => setKeyNotSaved(false),
        () => setKeyNotSaved(true)
      );
    } else {
      void secureStorage.removeReaderSetupKey().catch(() => {});
    }
    if (keptName) void rememberReaderName(event.id, keptName).catch(() => {});
    setKeyVisible(false);
    setShown({
      scanContextId: scanContext.id,
      scanContextName: scanContext.name,
      name: keptName,
      slug,
      hasKey: trimmedKey.length > 0,
    });
  };

  const nextReader = () => {
    setName('');
    setShown(null);
  };

  if (!event) {
    return <EmptyState title="No event selected" message="Pick an event on the Events tab first." />;
  }

  if (shown && setupUrl) {
    const qrSize = Math.round(Math.max(180, Math.min(width - 112, height * 0.42, 380)));
    return (
      <ScrollView
        style={styles.container}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
      >
        <View style={styles.column}>
          <View style={styles.codeCard}>
            <Text style={styles.codeTitle} accessibilityRole="header">
              Hold this code up to the reader’s scanner
            </Text>
            <Text style={styles.codeSummary}>
              {[shown.name, shown.scanContextName, event.name].filter(Boolean).join(' · ')}
            </Text>
            <Sentry.Mask>
              <View
                style={styles.qrBox}
                accessible
                accessibilityRole="image"
                accessibilityLabel={`Setup code for ${shown.name || 'a reader'} at ${shown.scanContextName}`}
              >
                <QRCode value={setupUrl} size={qrSize} backgroundColor="white" color={colors.black} />
              </View>
            </Sentry.Mask>
          </View>

          {keyNotSaved ? (
            <Notice tone="warning">
              The setup key couldn’t be saved on this device. The code still carries it; you’ll need to type it
              again next time.
            </Notice>
          ) : null}

          <Section title="What the reader does">
            <Step icon="search-outline">
              It looks the event and scan point up in Attend with its own token, so it must be online. The code
              carries no token.
            </Step>
            <Step icon="checkmark-circle-outline">
              It shows “Ready” with the event and scan point, or says why not.
            </Step>
            <Step icon="key-outline">
              {shown.hasKey
                ? 'This code carries the setup key you entered. A reader whose key is different answers “Setup is locked”.'
                : `This code has no setup key. It works while the reader has no event yet, or in the first ${READER_SETUP_WINDOW_MINUTES} minutes after the reader starts. A reader with a setup key in its config answers “Setup is locked”.`}
            </Step>
            <Step icon="phone-portrait-outline">
              A reader showing a pairing code is managed in Attend and answers “Managed in Attend”. Pair it from
              Readers instead.
            </Step>
            {shown.name ? (
              <Step icon="pulse-outline">
                {`Its scans show in the reader monitor as “${shown.name}” on this device, and as “${shown.slug}” on others.`}
              </Step>
            ) : (
              <Step icon="pulse-outline">
                This code has no name, so the reader keeps the name it has. The reader monitor lists it under that
                name.
              </Step>
            )}
          </Section>

          <View style={styles.actions}>
            {canViewParticipantRecords ? (
              <Button
                title={shown.slug ? 'Watch this reader' : 'Open reader monitor'}
                variant="primary"
                icon="pulse-outline"
                onPress={() =>
                  navigation.navigate(
                    'ReaderMonitor',
                    { reader: shown.slug || undefined, scanContextId: shown.scanContextId },
                    { pop: true }
                  )
                }
              />
            ) : null}
            <Button title="Next reader" icon="add" onPress={nextReader} />
            <Button title="Change details" variant="link" onPress={() => setShown(null)} />
          </View>
        </View>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={styles.container}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          <Notice tone="info">
            <Text style={styles.noticeText}>
              Setup codes are for readers set up with a token. A reader showing a pairing code is managed in
              Attend, and is paired instead.
            </Text>
            <Button title="Pair a reader" variant="link" onPress={() => navigation.navigate('ReaderPair')} />
          </Notice>

          {!isLoading && contexts.length === 0 ? (
            <Notice tone="warning">
              This event has no scan points, or they couldn’t be loaded. A reader needs one to scan at.
            </Notice>
          ) : null}

          <Section
            title="Reader"
            description={`The reader will check people in to ${event.name}.`}
          >
            <Field label="Scan point">
              <SelectField
                title="Scan point"
                value={scanContextId}
                options={contextOptions}
                onChange={setChosenContextId}
                placeholder={isLoading ? 'Loading scan points' : 'Choose a scan point'}
                disabled={contextOptions.length === 0}
              />
            </Field>

            <Field
              label="Reader name"
              optional
              description="Shown on the reader’s screen and in the reader monitor, like “Door 1”. Leave it empty to keep the name the reader has."
            >
              <TextField
                value={name}
                onChangeText={setName}
                placeholder="Door 1"
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="done"
                maxLength={60}
              />
              {keptName ? (
                <Text style={styles.hint}>
                  {keptName !== name.trim()
                    ? `The reader has room for “${keptName}”. `
                    : ''}
                  {`Its scans are tagged “${slug}”.`}
                </Text>
              ) : null}
            </Field>

            <Field
              label="Setup key"
              optional
              description="Only for a reader with a setup key in its config. It must match exactly."
            >
              <Sentry.Mask>
                <View style={styles.keyRow}>
                  <TextField
                    style={styles.flex}
                    value={key}
                    onChangeText={setKey}
                    secureTextEntry={!keyVisible}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    spellCheck={false}
                    importantForAutofill="no"
                    returnKeyType="done"
                    accessibilityLabel="Setup key"
                  />
                  <TouchableOpacity
                    style={styles.keyToggle}
                    onPress={() => setKeyVisible(visible => !visible)}
                    accessibilityRole="button"
                    accessibilityLabel={keyVisible ? 'Hide setup key' : 'Show setup key'}
                  >
                    <Ionicons
                      name={keyVisible ? 'eye-off-outline' : 'eye-outline'}
                      size={22}
                      color={colors.gray[600]}
                    />
                  </TouchableOpacity>
                </View>
              </Sentry.Mask>
            </Field>

            <SwitchRow
              label="Remember the key on this device"
              description="Kept in the device’s secure storage when you show a code, and removed when you sign out."
              value={rememberKey}
              onChange={changeRememberKey}
            />
          </Section>

          <View style={styles.actions}>
            <Button
              title="Show setup code"
              variant="primary"
              icon="qr-code-outline"
              onPress={showCode}
              disabled={!scanContext}
            />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Step({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: string }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.step}>
      <Ionicons name={icon} size={20} color={colors.gray[500]} />
      <Text style={styles.stepText}>{children}</Text>
    </View>
  );
}

const makeStyles = (colors: ThemeColors, theme: Theme) => StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 40 },
  column: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  hint: { fontSize: 13, color: colors.gray[600] },
  noticeText: { fontSize: 14, lineHeight: 20, color: colors.gray[800] },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  keyToggle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  actions: { gap: 10, paddingHorizontal: 16, paddingTop: 18 },
  codeCard: {
    ...makeCardSurface(colors, theme),
    borderRadius: 24,
    marginHorizontal: 16,
    marginTop: 14,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  codeTitle: {
    fontSize: 21,
    lineHeight: 26,
    fontWeight: '800',
    letterSpacing: -0.3,
    color: colors.gray[900],
    textAlign: 'center',
  },
  codeSummary: { fontSize: 15, color: colors.gray[600], textAlign: 'center' },
  // White in both themes, with the quiet margin a scanner needs around a code.
  qrBox: { marginTop: 10, padding: 20, borderRadius: 16, backgroundColor: colors.white },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stepText: { flex: 1, fontSize: 15, lineHeight: 21, color: colors.gray[800] },
});
