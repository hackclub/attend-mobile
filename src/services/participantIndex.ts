import type { Participant } from '../types';

export type ParticipantUpdate = Partial<Participant> & Pick<Participant, 'participant_event_id'>;

export function mergeParticipant(
  current: Participant | undefined,
  incoming: ParticipantUpdate
): Participant {
  const definedIncoming = Object.fromEntries(
    Object.entries(incoming).filter(([, value]) => value !== undefined)
  ) as ParticipantUpdate;

  return { ...(current ?? {}), ...definedIncoming } as Participant;
}

// Left out of a participant record, rather than sent as false, for roles that
// don't see safeguarding records.
const ROLE_GATED_FLAGS = ['high_support_flag', 'can_leave_unaccompanied'] as const;

function withoutFlags(
  participant: Participant,
  isDropped: (flag: (typeof ROLE_GATED_FLAGS)[number]) => boolean
): Participant {
  const dropped = ROLE_GATED_FLAGS.filter(flag => flag in participant && isDropped(flag));
  if (dropped.length === 0) return participant;
  const next = { ...participant };
  for (const flag of dropped) delete next[flag];
  return next;
}

/**
 * Merges a full record from the participants API. Unlike a partial update, a
 * gated flag missing from it means this role isn't sent it, so a cached value
 * must not outlive it.
 */
export function mergeParticipantRecord(
  current: Participant | undefined,
  incoming: ParticipantUpdate
): Participant {
  return withoutFlags(
    mergeParticipant(current, incoming),
    flag => incoming[flag] === undefined
  );
}

/**
 * Merges a scan response into the roster. Scans carry the gated flags for
 * everyone who can scan, so they may update a flag the roster already holds
 * but not add one to a record that came without it, or to someone the roster
 * doesn't list yet. The scan result itself still shows them.
 */
export function mergeScannedParticipant(
  current: Participant | undefined,
  incoming: ParticipantUpdate
): Participant {
  return withoutFlags(
    mergeParticipant(current, incoming),
    flag => current?.[flag] === undefined
  );
}

export function mergeParticipants(
  current: Participant[],
  incoming: Participant[]
): Participant[] {
  // Access is per event, so a page that never mentions a flag settles it for
  // everyone cached, including people the page doesn't list.
  const unsent = (flag: (typeof ROLE_GATED_FLAGS)[number]) =>
    incoming.length > 0 && incoming.every(item => item[flag] === undefined);
  const byRegistration = new Map(
    current.map(item => [item.participant_event_id, withoutFlags(item, unsent)])
  );

  for (const item of incoming) {
    byRegistration.set(
      item.participant_event_id,
      mergeParticipantRecord(byRegistration.get(item.participant_event_id), item)
    );
  }

  return [...byRegistration.values()];
}

export class ParticipantIndex {
  private readonly byIdentifier = new Map<string, Participant>();
  private readonly byNfcToken = new Map<string, Participant>();

  constructor(participants: Participant[]) {
    for (const participant of participants) {
      this.byIdentifier.set(participant.participant_id, participant);
      this.byIdentifier.set(participant.participant_event_id, participant);
      if (participant.nfc_badge_token) {
        this.byNfcToken.set(participant.nfc_badge_token, participant);
      }
    }
  }

  find(identifier: string): Participant | undefined {
    return this.byIdentifier.get(identifier);
  }

  findByNfcToken(token: string): Participant | undefined {
    return this.byNfcToken.get(token);
  }
}
