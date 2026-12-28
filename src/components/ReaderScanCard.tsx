import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ParticipantAvatar } from './ParticipantAvatar';
import { Button, KeyValue, StatusPill } from './forms';
import { makeCardSurface } from './ui';
import {
  formatAge,
  lateBySeconds,
  scanMethodLabel,
  type ReaderScan,
  type ScanStanding,
} from '../services/readerFeed';
import { safetyAlerts } from '../services/safetyAlerts';
import { useTheme, useThemedStyles, type Theme, type ThemeColors } from '../theme';
import type { Participant, ParticipantGroup } from '../types';

// The scanner's outcome pills, so a scan reads the same here as it did on the
// phone that would have made it: dark type on the brand hue.
const OUTCOME_FOREGROUND = '#020617';

export interface StandingDisplay {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  /** The pill's fill; null for the neutral one. */
  color: string | null;
}

/**
 * How a reader scan is labelled. Every scan here is one Attend recorded;
 * what may not be known yet is whether it was the person's first at this
 * scan point, and until it is the label claims neither.
 */
export function standingDisplay(standing: ScanStanding, colors: ThemeColors): StandingDisplay {
  if (standing.ordinal === 'first') {
    return { label: 'Scanned', icon: 'checkmark-circle', color: colors.green };
  }
  if (standing.ordinal === 'repeat') {
    return { label: 'Already Scanned', icon: 'time', color: colors.orange };
  }
  return { label: 'Recorded', icon: 'ellipse-outline', color: null };
}

export function formatClock(iso: string, withSeconds = false): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  });
}

function formatHeld(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  const hours = Math.round(seconds / 360) / 10;
  return `${hours} h`;
}

export function personName(participant?: Participant): string | null {
  return participant?.display_name || participant?.full_name || null;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function GroupChips({ groups }: { groups: ParticipantGroup[] }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.chips} accessibilityLabel={`Groups: ${groups.map(group => group.name).join(', ')}`}>
      {groups.map(group => {
        const tint = group.color && HEX_COLOR.test(group.color) ? group.color : colors.gray[400];
        return (
          <View
            key={group.id ?? group.name}
            style={[styles.chip, { backgroundColor: `${tint}26`, borderColor: `${tint}80` }]}
          >
            <View style={[styles.groupDot, { backgroundColor: tint }]} />
            <Text style={styles.chipText} numberOfLines={1}>{group.name}</Text>
          </View>
        );
      })}
    </View>
  );
}

interface ReaderScanCardProps {
  scan: ReaderScan;
  participant?: Participant;
  standing: ScanStanding;
  /** What staff call the reader that made the scan. */
  readerLabel: string;
  /** Still fetching the person's record. */
  lookingUp: boolean;
  now: number;
  /** Roomy scene: bigger photo and name. */
  large?: boolean;
  // Omitted for a role whose participant records the API refuses, as on the
  // scanner's result card.
  onDetails?: () => void;
}

/** The newest reader scan, big enough to read from where staff stand. */
export function ReaderScanCard({
  scan,
  participant,
  standing,
  readerLabel,
  lookingUp,
  now,
  large,
  onDetails,
}: ReaderScanCardProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const outcome = standingDisplay(standing, colors);
  const name = personName(participant);
  const alerts = participant ? safetyAlerts(participant) : [];
  const groups = participant?.groups ?? [];
  const method = scanMethodLabel(scan.source);
  const held = lateBySeconds(scan);
  const avatarSize = large ? 132 : 96;

  return (
    <View style={[styles.card, large && styles.cardLarge]}>
      <View style={styles.identity}>
        {participant ? (
          <ParticipantAvatar participant={participant} size={avatarSize} />
        ) : (
          <View
            style={[
              styles.avatarPlaceholder,
              { width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 },
            ]}
          />
        )}
        <View style={styles.identityText}>
          <View
            style={[styles.outcome, outcome.color ? { backgroundColor: outcome.color } : styles.outcomeNeutral]}
          >
            <Ionicons
              name={outcome.icon}
              size={18}
              color={outcome.color ? OUTCOME_FOREGROUND : colors.gray[700]}
            />
            <Text style={[styles.outcomeLabel, !outcome.color && styles.outcomeLabelNeutral]}>
              {outcome.label}
            </Text>
          </View>
          {name ? (
            <Text style={[styles.name, large && styles.nameLarge]}>{name}</Text>
          ) : lookingUp ? (
            <View
              style={[styles.nameSkeleton, large && styles.nameSkeletonLarge]}
              accessible
              accessibilityLabel="Loading this person’s record"
            />
          ) : (
            <Text style={[styles.name, large && styles.nameLarge, styles.nameMissing]}>
              Record not loaded
            </Text>
          )}
          {participant?.pronouns ? <Text style={styles.pronouns}>{participant.pronouns}</Text> : null}
          {!participant && !lookingUp ? (
            <Text style={styles.note}>
              Attend recorded this scan. This device couldn’t load the person’s record.
            </Text>
          ) : null}
          {standing.ordinal === null && participant ? (
            <Text style={styles.note}>
              {lookingUp
                ? 'Checking whether this is their first scan here.'
                : 'Attend hasn’t said whether this was their first scan here.'}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.facts}>
        <View style={styles.fact}>
          <KeyValue label="Scan point">{scan.scanContext?.name || 'Not given'}</KeyValue>
        </View>
        <View style={styles.fact}>
          <KeyValue label="Reader">{readerLabel}</KeyValue>
        </View>
        <View style={styles.fact}>
          <KeyValue label="Scanned at">
            {[formatClock(scan.scannedAt, true), formatAge(scan.scannedAt, now)].filter(Boolean).join(' · ')}
          </KeyValue>
        </View>
        {method ? (
          <View style={styles.fact}>
            <KeyValue label="Scanned with">{method}</KeyValue>
          </View>
        ) : null}
        {standing.ordinal === 'repeat' && standing.firstScannedAt ? (
          <View style={styles.fact}>
            <KeyValue label="First scan here">{formatClock(standing.firstScannedAt)}</KeyValue>
          </View>
        ) : null}
        {/* Sent only to roles that see safeguarding details. Absent means
            "not told", so nothing is shown; it never reads as "No". */}
        {participant && participant.freedom_waiver_granted !== undefined ? (
          <View style={styles.fact}>
            <KeyValue label="Freedom waiver">
              <StatusPill
                tone={participant.freedom_waiver_granted ? 'success' : 'stopped'}
                label={participant.freedom_waiver_granted ? 'Granted' : 'Not granted'}
              />
            </KeyValue>
          </View>
        ) : null}
      </View>

      {held ? (
        <View style={styles.late}>
          <Ionicons name="cloud-upload-outline" size={18} color={colors.gray[500]} />
          <Text style={styles.lateText}>
            Sent late: the reader held this scan for {formatHeld(held)} before it reached Attend.
          </Text>
        </View>
      ) : null}

      {groups.length > 0 ? <GroupChips groups={groups} /> : null}

      {alerts.length > 0 ? (
        <View style={styles.chips} accessibilityLabel="Safety alerts">
          {alerts.map(alert => (
            <View
              key={alert.key}
              style={[styles.chip, styles.alertChip, { backgroundColor: `${colors[alert.tone]}1F`, borderColor: `${colors[alert.tone]}66` }]}
            >
              <Ionicons name={alert.icon} size={18} color={colors[alert.tone]} />
              <Text style={styles.alertText}>{alert.label}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {onDetails && participant ? (
        <View style={styles.actions}>
          <Button title="Details" icon="person-circle-outline" onPress={onDetails} />
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: ThemeColors, theme: Theme) => StyleSheet.create({
  card: {
    ...makeCardSurface(colors, theme),
    borderRadius: 24,
    padding: 20,
    gap: 16,
  },
  cardLarge: { padding: 28, gap: 20 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  identityText: { flex: 1, alignItems: 'flex-start', gap: 4 },
  avatarPlaceholder: { backgroundColor: colors.gray[200] },
  outcome: {
    minHeight: 30,
    borderRadius: 15,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  outcomeNeutral: { backgroundColor: colors.gray[200] },
  outcomeLabel: { color: OUTCOME_FOREGROUND, fontSize: 14, fontWeight: '800' },
  outcomeLabelNeutral: { color: colors.gray[800] },
  name: {
    color: colors.gray[900],
    fontSize: 25,
    lineHeight: 29,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  nameLarge: { fontSize: 32, lineHeight: 37, letterSpacing: -0.8 },
  nameMissing: { color: colors.gray[600] },
  nameSkeleton: {
    width: '70%',
    height: 25,
    marginVertical: 2,
    borderRadius: 8,
    backgroundColor: colors.gray[200],
  },
  nameSkeletonLarge: { height: 32 },
  pronouns: { color: colors.gray[600], fontSize: 15, lineHeight: 20 },
  note: { color: colors.gray[600], fontSize: 14, lineHeight: 20 },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 14,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.gray[200],
  },
  fact: { width: '50%', paddingRight: 12 },
  late: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  lateText: { flex: 1, color: colors.gray[700], fontSize: 14, lineHeight: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 30,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  groupDot: { width: 9, height: 9, borderRadius: 5 },
  chipText: { flexShrink: 1, color: colors.gray[900], fontSize: 13, fontWeight: '700' },
  alertChip: { minHeight: 34 },
  alertText: { color: colors.gray[900], fontSize: 13, fontWeight: '700' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
});
