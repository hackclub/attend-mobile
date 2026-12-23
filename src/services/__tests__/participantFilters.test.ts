import { applyFilters, fieldIsAvailable, getField, type FilterOperator } from '../participantFilters';
import type { Participant } from '../../types';

function participant(id: string, flags: Partial<Participant>): Participant {
  return {
    participant_id: id,
    participant_event_id: id,
    display_name: 'Test Attendee',
    full_name: 'Test Attendee',
    email: 'attendee@example.com',
    status: 'complete',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    waiver_signed: true,
    ...flags,
  };
}

describe.each([
  ['high_support', 'high_support_flag'],
  ['can_leave_unaccompanied', 'can_leave_unaccompanied'],
] as const)('the %s filter', (field, flag) => {
  const yes = participant('yes', { [flag]: true });
  const no = participant('no', { [flag]: false });
  const unknown = participant('unknown', {});
  const participants = [yes, no, unknown];

  const matching = (operator: FilterOperator) => applyFilters(
    participants,
    [{ id: 'rule', field, operator }],
    'and',
    { participants, scanContexts: [] }
  );

  it('counts a missing value as neither yes nor no', () => {
    expect(matching('is_true')).toEqual([yes]);
    expect(matching('is_false')).toEqual([no]);
  });

  it('is only offered when the roster carries it', () => {
    const offered = (roster: Participant[]) =>
      fieldIsAvailable(getField(field)!, { participants: roster, scanContexts: [] });

    expect(offered(participants)).toBe(true);
    expect(offered([no])).toBe(true);
    expect(offered([unknown])).toBe(false);
    expect(offered([])).toBe(true);
  });
});

it('always offers fields every role is sent', () => {
  const roster = [participant('one', {})];
  expect(fieldIsAvailable(getField('allergies')!, { participants: roster, scanContexts: [] })).toBe(true);
});
