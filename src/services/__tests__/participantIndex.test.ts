import type { Participant } from '../../types';
import {
  ParticipantIndex,
  mergeParticipant,
  mergeParticipantRecord,
  mergeParticipants,
  mergeScannedParticipant,
} from '../participantIndex';

function participant(overrides: Partial<Participant> = {}): Participant {
  return {
    participant_id: 'person-1',
    participant_event_id: 'registration-1',
    display_name: 'Test Attendee',
    full_name: 'Test Attendee',
    email: 'attendee@example.com',
    status: 'complete',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    freedom_waiver_granted: false,
    high_support_flag: false,
    can_leave_unaccompanied: false,
    waiver_signed: true,
    ...overrides,
  };
}

describe('mergeParticipant', () => {
  it('preserves rich cached fields omitted by a scan response', () => {
    const cached = participant({
      headshot_url: 'https://images.example/headshot',
      allergies: 'peanuts',
    });

    const merged = mergeParticipant(cached, {
      participant_event_id: cached.participant_event_id,
      display_name: 'Updated Name',
    });

    expect(merged.headshot_url).toBe('https://images.example/headshot');
    expect(merged.allergies).toBe('peanuts');
    expect(merged.display_name).toBe('Updated Name');
  });
});

describe('mergeParticipants', () => {
  it('updates known registrations and appends new ones without duplicates', () => {
    const current = participant({ display_name: 'Old Name' });
    const incoming = [
      participant({ display_name: 'New Name' }),
      participant({ participant_id: 'person-2', participant_event_id: 'registration-2' }),
    ];

    const merged = mergeParticipants([current], incoming);

    expect(merged).toHaveLength(2);
    expect(merged.find(item => item.participant_event_id === 'registration-1')?.display_name).toBe('New Name');
  });
});

// A record as it arrives for a role that isn't sent the safeguarding flags.
function withoutFlags(overrides: Partial<Participant> = {}): Participant {
  const { high_support_flag, can_leave_unaccompanied, ...rest } = participant(overrides);
  return rest;
}

describe('role-gated flags', () => {
  const flagged = participant({ high_support_flag: true, can_leave_unaccompanied: true });

  it('drops cached flags a full record no longer carries, and keeps the rest', () => {
    const merged = mergeParticipantRecord(
      { ...flagged, allergies: 'peanuts' },
      withoutFlags({ display_name: 'New Name' })
    );

    expect(merged).not.toHaveProperty('high_support_flag');
    expect(merged).not.toHaveProperty('can_leave_unaccompanied');
    expect(merged).toMatchObject({ display_name: 'New Name', allergies: 'peanuts' });
  });

  it('takes the flags a full record does carry, including false', () => {
    expect(mergeParticipantRecord(flagged, participant())).toMatchObject({
      high_support_flag: false,
      can_leave_unaccompanied: false,
    });
  });

  it('drops them for people a page does not list, once a page leaves them out', () => {
    const merged = mergeParticipants(
      [flagged, { ...flagged, participant_event_id: 'registration-2' }],
      [withoutFlags()]
    );

    expect(merged).toHaveLength(2);
    merged.forEach(item => {
      expect(item).not.toHaveProperty('high_support_flag');
      expect(item).not.toHaveProperty('can_leave_unaccompanied');
    });
  });

  it('leaves the cache alone when a page is empty or still carries them', () => {
    const other = { ...flagged, participant_event_id: 'registration-2' };

    expect(mergeParticipants([flagged], [])).toEqual([flagged]);
    expect(mergeParticipants([other], [participant()])[0]).toEqual(other);
  });

  it('lets a scan update a flag the roster holds but not add one it lacks', () => {
    expect(mergeScannedParticipant(participant(), flagged).high_support_flag).toBe(true);
    expect(mergeScannedParticipant(withoutFlags(), flagged)).not.toHaveProperty('high_support_flag');
    expect(mergeScannedParticipant(undefined, flagged)).not.toHaveProperty('high_support_flag');
  });
});

describe('ParticipantIndex', () => {
  it('uses the last matching registration and ignores empty badges', () => {
    const first = participant({ nfc_badge_token: 'badge' });
    const last = participant({ participant_event_id: 'registration-2', nfc_badge_token: 'badge' });
    const index = new ParticipantIndex([first, last]);
    expect(index.find('person-1')).toBe(last);
    expect(index.find('registration-1')).toBe(first);
    expect(index.findByNfcToken('badge')).toBe(last);
    expect(index.findByNfcToken('missing')).toBeUndefined();
    expect(new ParticipantIndex([participant({ nfc_badge_token: '' })]).findByNfcToken('')).toBeUndefined();
  });

  it('resolves participant, registration, and nfc identifiers', () => {
    const cached = participant({ nfc_badge_token: 'badge-1' });
    const index = new ParticipantIndex([cached]);

    expect(index.find('person-1')).toBe(cached);
    expect(index.find('registration-1')).toBe(cached);
    expect(index.findByNfcToken('badge-1')).toBe(cached);
    expect(index.find('missing')).toBeUndefined();
  });
});
