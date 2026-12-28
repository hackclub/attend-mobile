import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useThemedStyles, type ThemeColors } from '../theme';
import { StatusBadge } from './StatusBadge';
import { isWithdrawn } from '../services/participantStatus';
import { AlertBadge } from './AlertBadge';
import type { Participant } from '../types';

interface ParticipantRowProps {
  participant: Participant;
  // Given the participant back, so a list can pass one handler to every row
  // instead of a new closure per row per render.
  onPress: (participant: Participant) => void;
  selected?: boolean;
}

// Memoized: a roster re-renders on every keystroke in search and every scan,
// and only the rows whose record or selection changed need to follow.
export const ParticipantRow = React.memo(function ParticipantRow({
  participant,
  onPress,
  selected,
}: ParticipantRowProps) {
  const styles = useThemedStyles(makeStyles);
  const hasAlerts = participant.has_anaphylaxis_risk || participant.high_support_flag;

  return (
    <TouchableOpacity
      style={[styles.container, selected && styles.containerSelected]}
      onPress={() => onPress(participant)}
      activeOpacity={0.7}
    >
      {selected && <View style={styles.selectionBar} />}
      <View style={styles.content}>
        <View style={styles.nameRow}>
          <View style={styles.mainInfo}>
            <Text style={styles.name} numberOfLines={1}>
              {participant.display_name}
            </Text>
            {participant.pronouns && (
              <Text style={styles.pronouns} numberOfLines={1}>({participant.pronouns})</Text>
            )}
          </View>
          <View style={styles.status}>
            <StatusBadge status={isWithdrawn(participant) ? 'withdrawn' : participant.checked_in_at ? 'checkedIn' : 'pending'} />
          </View>
        </View>

        <Text style={styles.email} numberOfLines={1}>
          {participant.email}
        </Text>

        {hasAlerts && (
          <View style={styles.alerts}>
            {participant.has_anaphylaxis_risk && (
              <AlertBadge type="anaphylaxis" label="Anaphylaxis" compact />
            )}
            {participant.high_support_flag && (
              <AlertBadge type="highSupport" label="High Support" compact />
            )}
          </View>
        )}
      </View>
    </TouchableOpacity>
  );
});

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.glass.dark,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginHorizontal: 16,
    marginVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.glass.border,
    position: 'relative',
  },
  containerSelected: {
    backgroundColor: colors.red + '12',
    borderColor: colors.red,
  },
  selectionBar: {
    position: 'absolute',
    left: 0,
    top: 10,
    bottom: 10,
    width: 3,
    backgroundColor: colors.red,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
  },
  content: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  mainInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 8,
  },
  name: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.text.primary,
    flexShrink: 1,
  },
  pronouns: {
    fontSize: 14,
    color: colors.text.secondary,
    marginLeft: 6,
    flexShrink: 0,
  },
  email: {
    fontSize: 14,
    color: colors.text.secondary,
    marginBottom: 4,
  },
  alerts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 4,
  },
  status: {
    alignItems: 'flex-end',
  },
});
