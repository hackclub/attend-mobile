import type { Participant } from '../types';

// The safety flags staff see beside a person wherever they're scanned: the
// scanner's result card and the reader monitor. One list, so the two never
// disagree about what is worth interrupting for.

export interface SafetyAlert {
  key: 'anaphylaxis' | 'refrigeration' | 'support';
  icon: 'medical' | 'snow' | 'people';
  label: string;
  // The brand hue it is drawn in: red for anaphylaxis risk, blue for
  // medication refrigeration, orange for high support (DESIGN.md).
  tone: 'red' | 'blue' | 'orange';
}

/**
 * The flags set on this person. `high_support_flag` is only sent to roles
 * that see safeguarding records, so for anyone else it is absent and never
 * listed.
 */
export function safetyAlerts(
  participant: Pick<Participant, 'has_anaphylaxis_risk' | 'requires_refrigeration' | 'high_support_flag'>
): SafetyAlert[] {
  const alerts: SafetyAlert[] = [];
  if (participant.has_anaphylaxis_risk) {
    alerts.push({ key: 'anaphylaxis', icon: 'medical', label: 'Anaphylaxis risk', tone: 'red' });
  }
  if (participant.requires_refrigeration) {
    alerts.push({ key: 'refrigeration', icon: 'snow', label: 'Medication refrigeration', tone: 'blue' });
  }
  if (participant.high_support_flag) {
    alerts.push({ key: 'support', icon: 'people', label: 'High support', tone: 'orange' });
  }
  return alerts;
}
