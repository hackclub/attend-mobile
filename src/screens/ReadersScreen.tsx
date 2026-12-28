import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useApp } from '../context/AppContext';
import { useEventAccess } from '../hooks/useEventAccess';
import { useForeground, useNow } from '../hooks/useForeground';
import { useReaders } from '../hooks/useReaders';
import { Button, EmptyState, Notice, Section, StatusPill } from '../components/forms';
import {
  agoInWords,
  attendManagesReaders,
  canChangeReaders,
  isForbidden,
  isNotFound,
  readerErrorMessage,
  readerStatus,
  readerSummary,
} from '../services/readers';
import { useTheme, useThemedStyles, type ThemeColors } from '../theme';
import type { Reader, RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'Readers'>;

/**
 * The event's check-in readers that are paired in Attend, with what each last
 * reported, and the way in to pairing another.
 *
 * A reader set up with a token is not Attend's to list, so it isn't here; the
 * setup code screen is linked for those.
 */
export function ReadersScreen({ navigation }: Props) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { state } = useApp();
  const event = state.currentEvent;
  const { canViewParticipantRecords } = useEventAccess();
  const active = useForeground();
  const now = useNow(active);
  const { readers, loadedAt, error, refresh } = useReaders({ eventId: event?.id, active });
  const canChange = canChangeReaders(event);
  // What the list was when it was pulled. The spinner runs until Attend has
  // answered or failed since, both of which change one of these.
  const [pulled, setPulled] = useState<{ loadedAt: number | null; error: unknown } | null>(null);
  const refreshing = pulled !== null && pulled.loadedAt === loadedAt && pulled.error === error;

  const pullToRefresh = useCallback(() => {
    setPulled({ loadedAt, error });
    refresh();
  }, [error, loadedAt, refresh]);

  if (!event) {
    return <EmptyState title="No event selected" message="Pick an event on the Events tab first." />;
  }

  const missing = isNotFound(error);
  const forbidden = isForbidden(error);
  const lastAnswer = loadedAt ? agoInWords(new Date(loadedAt).toISOString(), now) : null;

  return (
    <ScrollView
      style={styles.container}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={pullToRefresh} tintColor={colors.text.accent} />
      }
    >
      <View style={styles.column}>
        {error && readers ? (
          <Notice tone="warning">
            {`Couldn’t refresh. This is what Attend said ${lastAnswer ?? 'earlier'}, so a reader may have gone on or offline since.`}
          </Notice>
        ) : null}

        {readers === null && error ? (
          <Notice tone={forbidden || missing ? 'info' : 'error'}>
            {forbidden
              ? readerErrorMessage(error, 'list this event’s readers')
              : missing
                ? attendManagesReaders(event)
                  ? `Attend didn’t find ${event.name}. It may have been removed, or you may no longer be on it.`
                  : 'Attend didn’t find a list of readers for this event. This Attend may not manage readers yet; a reader set up with a token still works, and still shows in the reader monitor.'
                : readerErrorMessage(error, 'list this event’s readers')}
          </Notice>
        ) : null}

        <Section
          title="Paired in Attend"
          description={`Readers that check people in to ${event.name}.`}
        >
          {readers === null ? (
            error ? (
              <Button title="Try again" icon="refresh" onPress={refresh} />
            ) : (
              <ReaderRowsPlaceholder />
            )
          ) : readers.length === 0 ? (
            <EmptyState
              title="No readers paired yet"
              message={
                canChange
                  ? 'Turn a reader on. A reader that isn’t set up shows a pairing code and a QR code.'
                  : 'Readers paired to this event show here.'
              }
            />
          ) : (
            readers.map((reader, index) => (
              <ReaderRow
                key={reader.id}
                reader={reader}
                now={now}
                first={index === 0}
                onPress={() => navigation.navigate('ReaderDetail', { readerId: reader.id })}
              />
            ))
          )}
        </Section>

        <View style={styles.actions}>
          {canChange ? (
            <Button
              title="Pair a reader"
              variant="primary"
              icon="add"
              onPress={() => navigation.navigate('ReaderPair')}
            />
          ) : (
            <Text style={styles.footnote}>Your role on this event can see its readers but not change them.</Text>
          )}
          {canViewParticipantRecords ? (
            <Button
              title="Open reader monitor"
              icon="pulse-outline"
              onPress={() => navigation.navigate('ReaderMonitor')}
            />
          ) : null}
        </View>

        <Section
          title="Set up with a token"
          description="A reader with a token in its config isn’t listed here. It takes its event and scan point from a setup code."
        >
          <Button
            title="Show a setup code"
            icon="qr-code-outline"
            onPress={() => navigation.navigate('ReaderSetup')}
          />
        </Section>
      </View>
    </ScrollView>
  );
}

function ReaderRow({
  reader,
  now,
  first,
  onPress,
}: {
  reader: Reader;
  now: number;
  first: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const status = readerStatus(reader);
  const summary = readerSummary(reader, now);

  return (
    <TouchableOpacity
      style={[styles.row, !first && styles.rowDivider]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[reader.name, status.label, summary].filter(Boolean).join(', ')}
    >
      <View style={styles.rowText}>
        <View style={styles.rowHeading}>
          <Text style={styles.rowName} numberOfLines={2}>{reader.name}</Text>
          <StatusPill tone={status.tone} label={status.label} />
        </View>
        {summary ? <Text style={styles.rowSummary}>{summary}</Text> : null}
        {status.state === 'paused' && reader.status_message ? (
          <Text style={styles.rowWarning}>{reader.status_message}</Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.gray[400]} />
    </TouchableOpacity>
  );
}

/** The shape of the rows to come, in place of a spinner. */
function ReaderRowsPlaceholder() {
  const styles = useThemedStyles(makeStyles);
  return (
    <View accessible accessibilityLabel="Loading readers" style={styles.placeholder}>
      {[0, 1].map(row => (
        <View key={row} style={styles.placeholderRow}>
          <View style={[styles.bone, styles.boneName]} />
          <View style={[styles.bone, styles.boneSummary]} />
        </View>
      ))}
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { paddingBottom: 40 },
  column: { width: '100%', maxWidth: 620, alignSelf: 'center' },
  actions: { gap: 10, paddingHorizontal: 16, paddingTop: 18 },
  footnote: { fontSize: 14, lineHeight: 20, color: colors.gray[600] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.gray[200],
    paddingTop: 14,
  },
  rowText: { flex: 1, gap: 4 },
  rowHeading: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 4 },
  rowName: { flexShrink: 1, fontSize: 17, fontWeight: '700', color: colors.gray[900] },
  rowSummary: { fontSize: 14, lineHeight: 19, color: colors.gray[600] },
  rowWarning: { fontSize: 14, lineHeight: 19, color: colors.gray[800] },
  placeholder: { gap: 18 },
  placeholderRow: { gap: 8 },
  bone: { borderRadius: 6, backgroundColor: colors.gray[200] },
  boneName: { width: '46%', height: 18 },
  boneSummary: { width: '70%', height: 13 },
});
