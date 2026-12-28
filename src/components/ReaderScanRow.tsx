import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ParticipantAvatar } from './ParticipantAvatar';
import { formatClock, personName, standingDisplay } from './ReaderScanCard';
import { scanMethodLabel, type ReaderScan, type ScanStanding } from '../services/readerFeed';
import { safetyAlerts } from '../services/safetyAlerts';
import { useTheme, useThemedStyles, type ThemeColors } from '../theme';
import type { Participant } from '../types';

interface ReaderScanRowProps {
  scan: ReaderScan;
  participant?: Participant;
  standing: ScanStanding;
  readerLabel: string;
  lookingUp: boolean;
  /** Draws the hairline above every row but the first. */
  divider?: boolean;
  // Omitted for a role whose participant records the API refuses: the row is
  // then plain text, not a link into a 403.
  onPress?: () => void;
}

/** One earlier reader scan in the monitor's history. */
export function ReaderScanRow({
  scan,
  participant,
  standing,
  readerLabel,
  lookingUp,
  divider,
  onPress,
}: ReaderScanRowProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const outcome = standingDisplay(standing, colors);
  const name = personName(participant);
  const shownName = name ?? (lookingUp ? 'Loading' : 'Record not loaded');
  const alerts = participant ? safetyAlerts(participant) : [];
  const where = [scan.scanContext?.name, readerLabel, scanMethodLabel(scan.source)].filter(Boolean).join(' · ');
  const clock = formatClock(scan.scannedAt);

  const body = (
    <>
      {participant ? (
        <ParticipantAvatar participant={participant} size={40} />
      ) : (
        <View style={styles.avatarPlaceholder} />
      )}
      <View style={styles.text}>
        <View style={styles.nameRow}>
          {name || !lookingUp ? (
            <Text style={[styles.name, !name && styles.nameMissing]} numberOfLines={1}>{shownName}</Text>
          ) : (
            <View style={styles.nameSkeleton} />
          )}
          {alerts.map(alert => (
            <Ionicons key={alert.key} name={alert.icon} size={15} color={colors[alert.tone]} />
          ))}
        </View>
        <Text style={styles.where} numberOfLines={1}>{where}</Text>
      </View>
      <View style={styles.trailing}>
        <Text style={styles.clock}>{clock}</Text>
        <View style={styles.outcome}>
          <Ionicons name={outcome.icon} size={14} color={outcome.color ?? colors.gray[500]} />
          <Text style={styles.outcomeLabel}>{outcome.label}</Text>
        </View>
      </View>
      {onPress ? <Ionicons name="chevron-forward" size={16} color={colors.gray[400]} /> : null}
    </>
  );

  const label = [shownName, outcome.label, ...alerts.map(alert => alert.label), where, clock]
    .filter(Boolean)
    .join(', ');

  if (!onPress) {
    return (
      <View style={[styles.row, divider && styles.divider]} accessible accessibilityLabel={label}>
        {body}
      </View>
    );
  }
  return (
    <TouchableOpacity
      style={[styles.row, divider && styles.divider]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens this person’s details"
    >
      {body}
    </TouchableOpacity>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.gray[200] },
  avatarPlaceholder: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.gray[200] },
  text: { flex: 1, gap: 2 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flexShrink: 1, fontSize: 16, fontWeight: '600', color: colors.gray[900] },
  nameMissing: { color: colors.gray[600] },
  nameSkeleton: { width: 120, height: 16, marginVertical: 2, borderRadius: 6, backgroundColor: colors.gray[200] },
  where: { fontSize: 13, color: colors.gray[600] },
  trailing: { alignItems: 'flex-end', gap: 3 },
  clock: { fontSize: 13, fontWeight: '600', color: colors.gray[800], fontVariant: ['tabular-nums'] },
  outcome: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  outcomeLabel: { fontSize: 12, fontWeight: '700', color: colors.gray[700] },
});
