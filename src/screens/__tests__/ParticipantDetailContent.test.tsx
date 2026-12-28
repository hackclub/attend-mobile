import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { Participant } from '../../types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  TouchableOpacity: 'TouchableOpacity',
  ActivityIndicator: 'ActivityIndicator',
  RefreshControl: 'RefreshControl',
  TextInput: 'TextInput',
  Image: 'Image',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (options: { ios?: unknown }) => options.ios },
  Alert: { alert: jest.fn() },
  Linking: { openURL: jest.fn() },
  ActionSheetIOS: {},
  useColorScheme: () => 'light',
}));
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn() }));
jest.mock('@expo/vector-icons/Ionicons', () => ({ __esModule: true, default: 'Ionicons' }));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock('../../services/api', () => ({ api: {} }));
jest.mock('../../hooks/useNFC', () => ({ useNFC: () => ({ isSupported: false }) }));
jest.mock('../../hooks/useEventAccess', () => ({
  useEventAccess: () => ({ canViewParticipantRecords: true, canViewParticipantPii: true }),
}));
jest.mock('../../context/AppContext', () => ({
  useAppActions: () => ({ updateParticipant: jest.fn() }),
  useAuthState: () => ({ user: null }),
  useCurrentEvent: () => null,
}));

import { ParticipantDetailContent } from '../ParticipantDetailContent';
import { ParticipantRow } from '../../components/ParticipantRow';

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
    waiver_signed: true,
    ...overrides,
  };
}

async function textOf(element: React.ReactElement): Promise<string[]> {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(element); });
  return tree.root
    .findAll(node => (node.type as unknown) === 'Text')
    .map(node => [node.props.children].flat().join(''));
}

const detail = (overrides?: Partial<Participant>) =>
  textOf(<ParticipantDetailContent participant={participant(overrides)} />);

describe('the safeguarding section', () => {
  it('is left out when the role is sent none of it', async () => {
    const text = await detail();

    expect(text).toContain('Waiver Status');
    expect(text).not.toContain('Safeguarding');
    expect(text).not.toContain('High Support Needs');
    expect(text).not.toContain('Can Leave Unaccompanied');
  });

  it('says No only when told so', async () => {
    const text = await detail({ high_support_flag: false, can_leave_unaccompanied: true });

    expect(text[text.indexOf('High Support Needs') + 1]).toBe('No');
    expect(text[text.indexOf('Can Leave Unaccompanied') + 1]).toBe('Yes');
  });

  it('hides only the rows that are missing', async () => {
    const text = await detail({ freedom_waiver_granted: true, high_support_flag: true });

    expect(text).toContain('Safeguarding');
    expect(text).toContain('Freedom Waiver');
    expect(text).toContain('High Support Needs');
    expect(text).not.toContain('Can Leave Unaccompanied');
  });

  it('stays for notes alone', async () => {
    const text = await detail({ safeguarding_detail: { other_instructions: 'Call first' } });

    expect(text).toContain('Safeguarding');
    expect(text).toContain('Call first');
  });
});

it('shows no support badge on a roster row without the flag', async () => {
  const row = (overrides?: Partial<Participant>) =>
    textOf(<ParticipantRow participant={participant(overrides)} onPress={jest.fn()} />);

  expect((await row()).join()).not.toMatch(/support/i);
  expect((await row({ high_support_flag: true })).join()).toMatch(/high support/i);
});
