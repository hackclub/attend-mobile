import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { Participant } from '../../types';
import type { ReaderScan, ScanStanding } from '../../services/readerFeed';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  Pressable: 'Pressable',
  ActivityIndicator: 'ActivityIndicator',
  FlatList: 'FlatList',
  Modal: 'Modal',
  Switch: 'Switch',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios' },
  useColorScheme: () => 'light',
  AccessibilityInfo: {
    isReduceMotionEnabled: jest.fn().mockResolvedValue(false),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: 'DateTimePicker',
  DateTimePickerAndroid: {},
}));
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn() }));
jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));
jest.mock('@expo/vector-icons/Ionicons', () => ({ __esModule: true, default: 'Ionicons' }));

import { ReaderScanCard } from '../ReaderScanCard';
import { ReaderScanRow } from '../ReaderScanRow';

const NOW = Date.parse('2026-12-28T10:00:20Z');

function participant(overrides: Partial<Participant> = {}): Participant {
  return {
    participant_id: 'person-1',
    participant_event_id: 'registration-1',
    display_name: 'Alex Rivera',
    full_name: 'Alex Rivera',
    email: 'alex@example.com',
    pronouns: 'they/them',
    status: 'complete',
    has_anaphylaxis_risk: false,
    requires_refrigeration: false,
    cross_contamination_risk: false,
    waiver_signed: true,
    ...overrides,
  };
}

function scan(overrides: Partial<ReaderScan> = {}): ReaderScan {
  return {
    id: 'scan-1',
    reader: 'door-1',
    participantId: 'person-1',
    participantEventId: 'registration-1',
    scannedAt: '2026-12-28T10:00:00Z',
    createdAt: '2026-12-28T10:00:01Z',
    source: 'nfc',
    scanContext: { id: 'context-1', name: 'Main entrance', checks_in: true, is_airport: false },
    ...overrides,
  };
}

const FIRST: ScanStanding = { ordinal: 'first' };
const REPEAT: ScanStanding = { ordinal: 'repeat', firstScannedAt: '2026-12-28T09:00:00Z' };
const NOT_TOLD: ScanStanding = { ordinal: null };

interface CardOptions {
  scan?: ReaderScan;
  participant?: Participant | null;
  standing?: ScanStanding;
  lookingUp?: boolean;
  onDetails?: jest.Mock | null;
}

async function renderCard(options: CardOptions = {}) {
  let tree!: renderer.ReactTestRenderer;
  await act(() => {
    tree = renderer.create(
      <ReaderScanCard
        scan={options.scan ?? scan()}
        participant={options.participant === null ? undefined : options.participant ?? participant()}
        standing={options.standing ?? FIRST}
        readerLabel="Door 1"
        lookingUp={options.lookingUp ?? false}
        now={NOW}
        onDetails={options.onDetails === null ? undefined : options.onDetails ?? jest.fn()}
      />
    );
  });
  return tree;
}

/** Every piece of text on screen, as separate strings. */
function texts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(node => (node.type as unknown) === 'Text')
    .map(node => node.children.filter(child => typeof child === 'string').join(''))
    .filter(Boolean);
}

describe('ReaderScanCard', () => {
  it('leads with who scanned, where, at which reader and how', async () => {
    const shown = texts(await renderCard());

    expect(shown).toContain('Alex Rivera');
    expect(shown).toContain('they/them');
    expect(shown).toContain('Main entrance');
    expect(shown).toContain('Door 1');
    expect(shown).toContain('Badge');
    expect(shown.some(text => text.endsWith('20 s ago'))).toBe(true);
  });

  it('calls a first scan Scanned and a repeat Already Scanned, in the scanner’s words', async () => {
    const first = texts(await renderCard({ standing: FIRST }));
    expect(first).toContain('Scanned');
    expect(first).not.toContain('First scan here');

    const repeat = texts(await renderCard({ standing: REPEAT }));
    expect(repeat).toContain('Already Scanned');
    expect(repeat).toContain('First scan here');
    expect(repeat).not.toContain('Scanned');
  });

  it('claims neither while Attend hasn’t said which it was', async () => {
    const waiting = texts(await renderCard({ standing: NOT_TOLD, lookingUp: true }));
    expect(waiting).toContain('Recorded');
    expect(waiting).not.toContain('Scanned');
    expect(waiting).not.toContain('Already Scanned');
    expect(waiting).toContain('Checking whether this is their first scan here.');

    const gaveUp = texts(await renderCard({ standing: NOT_TOLD, lookingUp: false }));
    expect(gaveUp).toContain('Attend hasn’t said whether this was their first scan here.');
  });

  it('says a ticket was scanned when the reader read a QR code', async () => {
    expect(texts(await renderCard({ scan: scan({ source: 'qr' }) }))).toContain('Ticket');
  });

  describe('freedom waiver', () => {
    it('shows nothing when Attend didn’t send the field', async () => {
      const tree = await renderCard({ participant: participant() });
      const shown = texts(tree);

      expect(shown).not.toContain('Freedom waiver');
      expect(shown).not.toContain('Not granted');
      expect(JSON.stringify(tree.toJSON())).not.toMatch(/waiver/i);
    });

    it('shows Granted when the field says so', async () => {
      const shown = texts(await renderCard({ participant: participant({ freedom_waiver_granted: true }) }));
      expect(shown).toContain('Freedom waiver');
      expect(shown).toContain('Granted');
    });

    it('shows Not granted only when the field is false', async () => {
      const shown = texts(await renderCard({ participant: participant({ freedom_waiver_granted: false }) }));
      expect(shown).toContain('Freedom waiver');
      expect(shown).toContain('Not granted');
    });
  });

  it('shows the safety flags the scanner shows', async () => {
    const tree = await renderCard({
      participant: participant({
        has_anaphylaxis_risk: true,
        requires_refrigeration: true,
        high_support_flag: true,
      }),
    });
    const shown = texts(tree);

    expect(shown).toContain('Anaphylaxis risk');
    expect(shown).toContain('Medication refrigeration');
    expect(shown).toContain('High support');
    expect(tree.root.findByProps({ accessibilityLabel: 'Safety alerts' })).toBeTruthy();
  });

  it('shows no safety flags for someone with none', async () => {
    const tree = await renderCard();
    expect(() => tree.root.findByProps({ accessibilityLabel: 'Safety alerts' })).toThrow();
  });

  it('draws the person’s groups in the groups’ colours', async () => {
    const tree = await renderCard({
      participant: participant({
        groups: [
          { id: 'g1', name: 'Red Team', color: '#EC3750' },
          { id: 'g2', name: 'Volunteers', color: null },
          { id: 'g3', name: 'Odd', color: 'javascript:alert(1)' },
        ],
      }),
    });

    expect(texts(tree)).toEqual(expect.arrayContaining(['Red Team', 'Volunteers', 'Odd']));
    const dots = tree.root
      .findAll(node => (node.type as unknown) === 'View')
      .flatMap(node => [node.props.style].flat())
      .map(style => style?.backgroundColor)
      .filter(Boolean);
    expect(dots).toContain('#EC3750');
    expect(dots.join(' ')).not.toContain('javascript');
  });

  it('says nothing about groups when the record doesn’t list them', async () => {
    const tree = await renderCard();
    expect(JSON.stringify(tree.toJSON())).not.toContain('Groups');
  });

  it('marks a scan the reader held while it was offline', async () => {
    const late = texts(await renderCard({
      scan: scan({ scannedAt: '2026-12-28T09:50:00Z', createdAt: '2026-12-28T09:58:00Z' }),
    }));
    expect(late.join(' ')).toContain('Sent late: the reader held this scan for 8 min');

    const prompt = texts(await renderCard());
    expect(prompt.join(' ')).not.toContain('Sent late');
  });

  it('opens details from the card', async () => {
    const onDetails = jest.fn();
    const tree = await renderCard({ onDetails });

    tree.root.findByProps({ accessibilityRole: 'button' }).props.onPress();

    expect(onDetails).toHaveBeenCalledTimes(1);
  });

  it('has no details action for a role the API refuses participant records', async () => {
    const tree = await renderCard({ onDetails: null });
    expect(texts(tree)).not.toContain('Details');
    expect(tree.root.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
  });

  it('holds the person’s place while their record loads, then says so if it can’t', async () => {
    const loading = await renderCard({ participant: null, lookingUp: true, standing: NOT_TOLD });
    expect(loading.root.findByProps({ accessibilityLabel: 'Loading this person’s record' })).toBeTruthy();
    expect(texts(loading)).not.toContain('Details');

    const missing = texts(await renderCard({ participant: null, lookingUp: false, standing: NOT_TOLD }));
    expect(missing).toContain('Record not loaded');
    expect(missing).toContain('Main entrance');
    expect(missing).not.toContain('Details');
  });
});

describe('ReaderScanRow', () => {
  async function renderRow(options: { onPress?: jest.Mock; participant?: Participant; standing?: ScanStanding } = {}) {
    let tree!: renderer.ReactTestRenderer;
    await act(() => {
      tree = renderer.create(
        <ReaderScanRow
          scan={scan()}
          participant={'participant' in options ? options.participant : participant()}
          standing={options.standing ?? FIRST}
          readerLabel="Door 1"
          lookingUp={false}
          onPress={options.onPress}
        />
      );
    });
    return tree;
  }

  it('names the person, the outcome and where it happened', async () => {
    const shown = texts(await renderRow({ standing: REPEAT }));

    expect(shown).toContain('Alex Rivera');
    expect(shown).toContain('Already Scanned');
    expect(shown).toContain('Main entrance · Door 1 · Badge');
  });

  it('opens the person’s details when selected', async () => {
    const onPress = jest.fn();
    const tree = await renderRow({ onPress });

    const button = tree.root.findByProps({ accessibilityRole: 'button' });
    button.props.onPress();

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(button.props.accessibilityLabel).toContain('Alex Rivera, Scanned, Main entrance · Door 1 · Badge');
  });

  it('is plain text, not a link, for a role the API refuses participant records', async () => {
    const tree = await renderRow();
    expect(tree.root.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
  });

  it('reads safety flags out with the row', async () => {
    const tree = await renderRow({
      onPress: jest.fn(),
      participant: participant({ has_anaphylaxis_risk: true }),
    });
    expect(tree.root.findByProps({ accessibilityRole: 'button' }).props.accessibilityLabel)
      .toContain('Anaphylaxis risk');
  });
});
