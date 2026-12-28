import { safetyAlerts } from '../safetyAlerts';

describe('safetyAlerts', () => {
  it('lists nothing for someone with no flags', () => {
    expect(
      safetyAlerts({ has_anaphylaxis_risk: false, requires_refrigeration: false, high_support_flag: false })
    ).toEqual([]);
  });

  it('lists every flag that is set, most urgent first', () => {
    expect(
      safetyAlerts({ has_anaphylaxis_risk: true, requires_refrigeration: true, high_support_flag: true })
    ).toEqual([
      { key: 'anaphylaxis', icon: 'medical', label: 'Anaphylaxis risk', tone: 'red' },
      { key: 'refrigeration', icon: 'snow', label: 'Medication refrigeration', tone: 'blue' },
      { key: 'support', icon: 'people', label: 'High support', tone: 'orange' },
    ]);
  });

  it('never lists high support for a role that is not sent the flag', () => {
    expect(
      safetyAlerts({ has_anaphylaxis_risk: true, requires_refrigeration: false }).map(alert => alert.key)
    ).toEqual(['anaphylaxis']);
  });
});
