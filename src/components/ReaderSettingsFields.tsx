import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Field, Section, SelectField, SwitchRow, TextField } from './forms';
import {
  BRIGHTNESS_MAX,
  READER_DEFAULT,
  RESULT_SECONDS_MAX,
  RESULT_SECONDS_MIN,
  type ReaderSettingsDraft,
  type SettingsErrors,
  type WaiverSwitch,
} from '../services/readers';
import { useThemedStyles, type ThemeColors } from '../theme';

const DEFAULT_LABEL = 'Reader’s default';

const BEEP_OPTIONS = [
  { value: READER_DEFAULT, label: DEFAULT_LABEL },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
];

const OFFLINE_OPTIONS = [
  { value: READER_DEFAULT, label: DEFAULT_LABEL },
  { value: 'queue', label: 'Queue scans and send them later' },
  { value: 'reject', label: 'Refuse scans' },
];

interface Props {
  draft: ReaderSettingsDraft;
  onChange: (draft: ReaderSettingsDraft) => void;
  errors: SettingsErrors;
  /** Whether this person may switch the freedom waiver display on. */
  waiver: WaiverSwitch;
  /** Whether it is switched on for the reader as Attend has it now. */
  waiverIsOn: boolean;
  /** The event the reader is paired to, or is being paired to. */
  eventName: string;
  /** Whether that event uses groups. Null when Attend hasn't said. */
  usesGroups?: boolean | null;
  /** Whether that event uses freedom waivers. Null when Attend hasn't said. */
  usesFreedomWaivers?: boolean | null;
}

/**
 * A check-in reader's settings, as a form. A setting nobody has set reads
 * "Reader's default", never off or zero.
 *
 * The freedom waiver switch is offered only to someone who can use it: to
 * switch it on, a safeguarding lead or a global admin; to switch it off,
 * anyone, but only while it is on.
 *
 * At an event Attend says doesn't use groups or freedom waivers, the switch
 * for it would change nothing, so the screen says that instead of offering
 * it. A freedom waiver display that is on can still be switched off there.
 */
export function ReaderSettingsFields({
  draft,
  onChange,
  errors,
  waiver,
  waiverIsOn,
  eventName,
  usesGroups = null,
  usesFreedomWaivers = null,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const set = <K extends keyof ReaderSettingsDraft>(key: K, value: ReaderSettingsDraft[K]) =>
    onChange({ ...draft, [key]: value });

  return (
    <>
      <Section
        title="What the screen shows"
        description="A reader’s screen faces the person checking in and the queue behind them."
      >
        {usesGroups === false ? (
          <View style={styles.fixed} accessible>
            <Text style={styles.fixedLabel}>Groups are not shown</Text>
            <Text style={styles.fixedDetail}>{`${eventName} doesn’t use groups.`}</Text>
          </View>
        ) : (
          <SwitchRow
            label="Show the person’s groups"
            description={
              usesGroups
                ? 'Each group’s name, in its colour.'
                : 'Each group’s name, in its colour. Nothing is shown at an event without groups.'
            }
            value={draft.showGroup}
            onChange={value => set('showGroup', value)}
          />
        )}

        {usesFreedomWaivers === false && !waiverIsOn ? (
          <View style={styles.fixed} accessible>
            <Text style={styles.fixedLabel}>Freedom waiver is not shown</Text>
            <Text style={styles.fixedDetail}>{`${eventName} doesn’t use freedom waivers.`}</Text>
          </View>
        ) : waiver === 'refused' && !waiverIsOn ? (
          <View style={styles.fixed} accessible>
            <Text style={styles.fixedLabel}>Freedom waiver is not shown</Text>
            <Text style={styles.fixedDetail}>
              Only a safeguarding lead or a global admin can switch this on.
            </Text>
          </View>
        ) : (
          <SwitchRow
            label="Show whether the person has a freedom waiver"
            description={
              usesFreedomWaivers === false
                ? `This is switched on, but ${eventName} doesn’t use freedom waivers, so the reader shows nothing about them here. You can switch it off.`
                : waiver === 'refused'
                  ? 'A safeguarding lead switched this on. You can switch it off, but only a safeguarding lead or a global admin can switch it back on.'
                  : waiver === 'unknown'
                    ? 'Safeguarding information on a public screen: anyone nearby can read it. Only a safeguarding lead or a global admin can switch it on; Attend will say if you can’t.'
                    : usesFreedomWaivers
                      ? 'Safeguarding information on a public screen: anyone nearby can read it. Leave it off unless staff at this point need it.'
                      : 'Safeguarding information on a public screen: anyone nearby can read it. Leave it off unless staff at this point need it. Nothing is shown at an event without freedom waivers.'
            }
            value={draft.showFreedomWaiver}
            onChange={value => set('showFreedomWaiver', value)}
          />
        )}

        <Field
          label="Seconds a result stays on screen"
          optional
          description={`From ${RESULT_SECONDS_MIN} to ${RESULT_SECONDS_MAX}. Leave empty to keep the reader’s own default.`}
          error={errors.resultSeconds}
        >
          <TextField
            value={draft.resultSeconds}
            onChangeText={value => set('resultSeconds', value)}
            placeholder={DEFAULT_LABEL}
            keyboardType="decimal-pad"
            returnKeyType="done"
            accessibilityLabel="Seconds a result stays on screen"
          />
        </Field>
      </Section>

      <Section title="Device">
        <Field
          label="Screen brightness"
          optional
          description={`A whole number from 0 (off) to ${BRIGHTNESS_MAX} (full). Leave empty to keep the reader’s own default.`}
          error={errors.brightness}
        >
          <TextField
            value={draft.brightness}
            onChangeText={value => set('brightness', value)}
            placeholder={DEFAULT_LABEL}
            keyboardType="number-pad"
            returnKeyType="done"
            accessibilityLabel="Screen brightness"
          />
        </Field>

        <Field label="Beep on each scan">
          <SelectField
            title="Beep on each scan"
            value={draft.beep}
            options={BEEP_OPTIONS}
            onChange={value => set('beep', value as ReaderSettingsDraft['beep'])}
          />
        </Field>

        <Field
          label="When the reader can’t reach Attend"
          description="Queued scans are sent once it is back online. A reader that queues can’t tell a cancelled ticket from a good one until then."
        >
          <SelectField
            title="When the reader can’t reach Attend"
            value={draft.offline}
            options={OFFLINE_OPTIONS}
            onChange={value => set('offline', value as ReaderSettingsDraft['offline'])}
          />
        </Field>
      </Section>
    </>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  fixed: { paddingVertical: 4 },
  fixedLabel: { fontSize: 16, color: colors.gray[900] },
  fixedDetail: { fontSize: 13, color: colors.gray[600], marginTop: 2 },
});
