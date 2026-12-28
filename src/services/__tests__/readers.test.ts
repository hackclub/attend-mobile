import {
  READER_DEFAULT,
  agoInWords,
  attendManagesReaders,
  canChangeReaders,
  eventUsesFreedomWaivers,
  eventUsesGroups,
  formatUptime,
  freedomWaiverSwitch,
  hasQueuedScans,
  isForbidden,
  isNotFound,
  moveDestinations,
  nfcLabel,
  pairReaderInput,
  queuedScansWarning,
  readerErrorMessage,
  readerState,
  readerStatus,
  readerSummary,
  readerUpdate,
  settingsDraft,
  settingsErrors,
  settingsForPairing,
  settingsPatch,
  type ReaderSettingsDraft,
} from '../readers';
import { ApiError } from '../api';
import type { Reader } from '../../types';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const NOW = Date.parse('2026-12-28T12:00:00Z');

function reader(overrides: Partial<Reader> = {}): Reader {
  return {
    id: 'r-1',
    name: 'Front door',
    event_id: 'evt-1',
    scan_context: { id: 'ctx-doors', name: 'Check-in', checks_in: true },
    settings: {},
    status: 'active',
    status_message: null,
    online: true,
    last_seen_at: '2026-12-28T11:59:50Z',
    queued_scans: 0,
    nfc: 'ready',
    uptime_seconds: 3600,
    ...overrides,
  };
}

function draft(overrides: Partial<ReaderSettingsDraft> = {}): ReaderSettingsDraft {
  return { ...settingsDraft({}), ...overrides };
}

describe('canChangeReaders', () => {
  it('lets every role but read-only change readers', () => {
    for (const role of ['global_admin', 'series_member', 'event_admin', 'safeguarding_lead', 'ops', 'limited']) {
      expect(canChangeReaders({ role })).toBe(true);
    }
    expect(canChangeReaders({ role: 'read_only' })).toBe(false);
  });

  it('does not treat a role it was not told as a refusal', () => {
    expect(canChangeReaders({})).toBe(true);
    expect(canChangeReaders(null)).toBe(true);
    expect(canChangeReaders({ role: 'something_new' })).toBe(true);
  });

  it('takes Attend’s own answer over the role when it gives one', () => {
    // A series member or a global admin can be listed under any role.
    expect(canChangeReaders({ role: 'read_only', can_manage_readers: true })).toBe(true);
    expect(canChangeReaders({ role: 'event_admin', can_manage_readers: false })).toBe(false);
    expect(canChangeReaders({ can_manage_readers: false })).toBe(false);
  });
});

describe('attendManagesReaders', () => {
  it('is true of an event that says whether its readers can be managed, either way', () => {
    expect(attendManagesReaders({ can_manage_readers: true })).toBe(true);
    expect(attendManagesReaders({ can_manage_readers: false })).toBe(true);
  });

  it('is false of an event from an Attend that says nothing, or one cached before it did', () => {
    expect(attendManagesReaders({})).toBe(false);
    expect(attendManagesReaders(null)).toBe(false);
    expect(attendManagesReaders(undefined)).toBe(false);
  });
});

describe('eventUsesGroups and eventUsesFreedomWaivers', () => {
  it('pass on what Attend said', () => {
    expect(eventUsesGroups({ groups_enabled: true })).toBe(true);
    expect(eventUsesGroups({ groups_enabled: false })).toBe(false);
    expect(eventUsesFreedomWaivers({ freedom_waivers_enabled: true })).toBe(true);
    expect(eventUsesFreedomWaivers({ freedom_waivers_enabled: false })).toBe(false);
  });

  it('answer null, never false, when Attend hasn’t said', () => {
    expect(eventUsesGroups({})).toBeNull();
    expect(eventUsesGroups(null)).toBeNull();
    expect(eventUsesFreedomWaivers({})).toBeNull();
    expect(eventUsesFreedomWaivers(undefined)).toBeNull();
  });
});

describe('freedomWaiverSwitch', () => {
  it('follows what Attend says about safeguarding details', () => {
    expect(freedomWaiverSwitch({ role: 'ops', can_view_sensitive_data: true }, {})).toBe('allowed');
    expect(freedomWaiverSwitch({ role: 'event_admin', can_view_sensitive_data: false }, {})).toBe('refused');
  });

  it('refuses an event admin who is not a safeguarding lead', () => {
    expect(freedomWaiverSwitch({ role: 'event_admin', can_view_sensitive_data: false }, { global_admin: false }))
      .toBe('refused');
  });

  it('allows a global admin whatever the event says', () => {
    expect(freedomWaiverSwitch({ role: 'ops', can_view_sensitive_data: false }, { global_admin: true }))
      .toBe('allowed');
    expect(freedomWaiverSwitch(null, { global_admin: true })).toBe('allowed');
  });

  it('takes Attend’s answer about the switch itself over everything else', () => {
    expect(
      freedomWaiverSwitch(
        { role: 'event_admin', can_view_sensitive_data: false, can_show_freedom_waiver_on_readers: true },
        {}
      )
    ).toBe('allowed');
    expect(
      freedomWaiverSwitch(
        { role: 'safeguarding_lead', can_view_sensitive_data: true, can_show_freedom_waiver_on_readers: false },
        { global_admin: true }
      )
    ).toBe('refused');
  });

  it('reads the role when Attend sends no flag', () => {
    expect(freedomWaiverSwitch({ role: 'safeguarding_lead' }, {})).toBe('allowed');
    expect(freedomWaiverSwitch({ role: 'global_admin' }, null)).toBe('allowed');
  });

  it('does not guess for a role that might also be a safeguarding lead', () => {
    // Attend sends one role per event, the highest. An event admin may also
    // hold the safeguarding lead role, so the role alone settles nothing.
    expect(freedomWaiverSwitch({ role: 'event_admin' }, {})).toBe('unknown');
    expect(freedomWaiverSwitch({}, {})).toBe('unknown');
    expect(freedomWaiverSwitch(null, null)).toBe('unknown');
  });
});

describe('moveDestinations', () => {
  const events = [
    { id: 'evt-1', name: 'Parthenon', role: 'event_admin' },
    { id: 'evt-3', name: 'Zephyr', role: 'ops' },
    { id: 'evt-2', name: 'Athena', role: 'read_only' },
    { id: 'evt-4', name: 'Boreal' },
  ];

  it('offers the other events this person can change, by name', () => {
    expect(moveDestinations(events, 'evt-1').map(event => event.name)).toEqual(['Boreal', 'Zephyr']);
  });

  it('offers nothing when there is nowhere to move to', () => {
    expect(moveDestinations([events[0], events[2]], 'evt-1')).toEqual([]);
  });

  it('goes by what Attend says about each event when it says', () => {
    const told = [
      { id: 'evt-1', name: 'Parthenon', role: 'event_admin', can_manage_readers: true },
      { id: 'evt-2', name: 'Athena', role: 'read_only', can_manage_readers: true },
      { id: 'evt-3', name: 'Zephyr', role: 'ops', can_manage_readers: false },
    ];

    expect(moveDestinations(told, 'evt-1').map(event => event.name)).toEqual(['Athena']);
  });
});

describe('readerState', () => {
  it('says paused before anything else, since a paused reader records nothing', () => {
    expect(readerState(reader({ status: 'suspended', online: true }))).toBe('paused');
    expect(readerStatus(reader({ status: 'suspended' }))).toEqual({
      state: 'paused',
      tone: 'warning',
      label: 'Paused',
    });
  });

  it('follows what Attend says about being online', () => {
    expect(readerStatus(reader())).toEqual({ state: 'online', tone: 'success', label: 'Online' });
    expect(readerStatus(reader({ online: false }))).toEqual({ state: 'offline', tone: 'stopped', label: 'Offline' });
  });

  it('tells a reader that never reported in from one that stopped', () => {
    expect(readerStatus(reader({ online: false, last_seen_at: null }))).toEqual({
      state: 'waiting',
      tone: 'pending',
      label: 'Not heard from yet',
    });
    expect(readerState({})).toBe('waiting');
  });
});

describe('hasQueuedScans', () => {
  it('needs a count above zero', () => {
    expect(hasQueuedScans({ queued_scans: 3 })).toBe(true);
    expect(hasQueuedScans({ queued_scans: 0 })).toBe(false);
    expect(hasQueuedScans({ queued_scans: null })).toBe(false);
    expect(hasQueuedScans({})).toBe(false);
  });
});

describe('agoInWords', () => {
  it('words how long ago for the middle of a sentence', () => {
    expect(agoInWords('2026-12-28T11:59:30Z', NOW)).toBe('under a minute ago');
    expect(agoInWords('2026-12-28T11:56:00Z', NOW)).toBe('4 min ago');
    expect(agoInWords('2026-12-28T09:30:00Z', NOW)).toBe('2 h ago');
    expect(agoInWords('2026-12-27T11:00:00Z', NOW)).toBe('1 day ago');
    expect(agoInWords('2026-12-25T11:00:00Z', NOW)).toBe('3 days ago');
  });

  it('never goes negative when the clocks disagree', () => {
    expect(agoInWords('2026-12-28T12:00:20Z', NOW)).toBe('under a minute ago');
  });

  it('answers null without a time', () => {
    expect(agoInWords(null, NOW)).toBeNull();
    expect(agoInWords(undefined, NOW)).toBeNull();
    expect(agoInWords('not a date', NOW)).toBeNull();
  });
});

describe('queuedScansWarning', () => {
  it('says nothing for a reader holding no scans', () => {
    expect(queuedScansWarning(reader(), 'move', NOW)).toBeNull();
    expect(queuedScansWarning(reader({ queued_scans: null }), 'unpair', NOW)).toBeNull();
  });

  it('warns that a move gets the scans refused', () => {
    expect(queuedScansWarning(reader({ queued_scans: 3 }), 'move', NOW)).toBe(
      'It last reported 3 scans waiting to be sent (just now). They were made for this event, so Attend will '
      + 'refuse them at the other one. Let the reader send them first.'
    );
  });

  it('warns that unpairing loses the scans, and says how old the count is', () => {
    expect(
      queuedScansWarning(
        reader({ queued_scans: 1, online: false, last_seen_at: '2026-12-28T11:40:00Z' }),
        'unpair',
        NOW
      )
    ).toBe('It last reported 1 scan waiting to be sent (20 min ago). Unpairing loses them. Let the reader send them first.');
  });

  it('still warns when it does not know how old the count is', () => {
    expect(queuedScansWarning({ queued_scans: 2, online: false, last_seen_at: null }, 'unpair', NOW)).toBe(
      'It last reported 2 scans waiting to be sent. Unpairing loses them. Let the reader send them first.'
    );
  });
});

describe('nfcLabel', () => {
  it('words each state and admits when there is none', () => {
    expect(nfcLabel('ready')).toBe('Ready');
    expect(nfcLabel('starting')).toBe('Starting');
    expect(nfcLabel('offline')).toBe('Not responding');
    expect(nfcLabel(null)).toBe('Not reported');
    expect(nfcLabel(undefined)).toBe('Not reported');
    expect(nfcLabel('melting')).toBe('Not reported');
  });
});

describe('formatUptime', () => {
  it('words a duration', () => {
    expect(formatUptime(20)).toBe('under a minute');
    expect(formatUptime(40 * 60)).toBe('40 min');
    expect(formatUptime(3 * 3600)).toBe('3 h');
    expect(formatUptime(3 * 3600 + 12 * 60)).toBe('3 h 12 min');
    expect(formatUptime(86_400)).toBe('1 day');
    expect(formatUptime(2 * 86_400 + 5 * 3600)).toBe('2 days 5 h');
  });

  it('answers null when the reader did not report it', () => {
    expect(formatUptime(null)).toBeNull();
    expect(formatUptime(undefined)).toBeNull();
    expect(formatUptime(-1)).toBeNull();
  });
});

describe('readerSummary', () => {
  it('is just the scan point for a healthy reader', () => {
    expect(readerSummary(reader(), NOW)).toBe('Check-in');
  });

  it('leads with how long an offline reader has been gone', () => {
    expect(readerSummary(reader({ online: false, last_seen_at: '2026-12-28T11:48:00Z' }), NOW))
      .toBe('Last seen 12 min ago · Check-in');
  });

  it('says what needs attention', () => {
    expect(
      readerSummary(reader({ scan_context: null, queued_scans: 2, nfc: 'offline' }), NOW)
    ).toBe('No scan point · 2 scans waiting to be sent · Badge reader not responding');
  });
});

describe('settingsDraft', () => {
  it('shows a setting nobody set as the reader’s default, not as off or zero', () => {
    expect(settingsDraft({})).toEqual({
      brightness: '',
      beep: READER_DEFAULT,
      offline: READER_DEFAULT,
      showGroup: true,
      showFreedomWaiver: false,
      resultSeconds: '',
    });
    expect(settingsDraft(null)).toEqual(settingsDraft({}));
    expect(settingsDraft(undefined)).toEqual(settingsDraft({}));
  });

  it('shows what staff set, zero and off included', () => {
    expect(
      settingsDraft({
        brightness: 0,
        beep: false,
        offline: 'reject',
        show_group: false,
        show_freedom_waiver: true,
        result_seconds: 2.5,
      })
    ).toEqual({
      brightness: '0',
      beep: 'off',
      offline: 'reject',
      showGroup: false,
      showFreedomWaiver: true,
      resultSeconds: '2.5',
    });
  });
});

describe('settingsErrors', () => {
  it('accepts an empty draft and every value in range', () => {
    expect(settingsErrors(draft())).toEqual({});
    expect(settingsErrors(draft({ brightness: '0', resultSeconds: '0.5' }))).toEqual({});
    expect(settingsErrors(draft({ brightness: '10000', resultSeconds: '30' }))).toEqual({});
    expect(settingsErrors(draft({ brightness: ' 5000 ', resultSeconds: '2,5' }))).toEqual({});
  });

  it('refuses what Attend would refuse', () => {
    expect(settingsErrors(draft({ brightness: '10001' })).brightness).toBeDefined();
    expect(settingsErrors(draft({ brightness: '50.5' })).brightness).toBeDefined();
    expect(settingsErrors(draft({ brightness: '-1' })).brightness).toBeDefined();
    expect(settingsErrors(draft({ brightness: 'bright' })).brightness).toBeDefined();
    expect(settingsErrors(draft({ resultSeconds: '0.4' })).resultSeconds).toBeDefined();
    expect(settingsErrors(draft({ resultSeconds: '31' })).resultSeconds).toBeDefined();
    expect(settingsErrors(draft({ resultSeconds: '0' })).resultSeconds).toBeDefined();
    expect(settingsErrors(draft({ resultSeconds: '2s' })).resultSeconds).toBeDefined();
  });
});

describe('settingsForPairing', () => {
  it('sends nothing when nothing was set', () => {
    expect(settingsForPairing(draft())).toBeUndefined();
  });

  it('never asks for the freedom waiver display unless it was switched on', () => {
    expect(settingsForPairing(draft({ beep: 'off' }))).toEqual({ beep: false });
    expect(settingsForPairing(draft({ showFreedomWaiver: true }))).toEqual({ show_freedom_waiver: true });
  });

  it('sends only what staff set', () => {
    expect(
      settingsForPairing(
        draft({ brightness: '0', beep: 'on', offline: 'queue', showGroup: false, resultSeconds: '1,5' })
      )
    ).toEqual({ brightness: 0, beep: true, offline: 'queue', show_group: false, result_seconds: 1.5 });
  });
});

describe('settingsPatch', () => {
  it('is null when nothing changed', () => {
    expect(settingsPatch({}, draft())).toBeNull();
    expect(settingsPatch(null, draft())).toBeNull();
    const set = { brightness: 4000, beep: true, show_freedom_waiver: true, result_seconds: 3 };
    expect(settingsPatch(set, settingsDraft(set))).toBeNull();
  });

  it('sends only the keys that changed', () => {
    expect(settingsPatch({ brightness: 4000, beep: true }, draft({ brightness: '6000', beep: 'on' }))).toEqual({
      brightness: 6000,
    });
  });

  it('sends null to give a setting back to the reader’s default', () => {
    const current = { brightness: 4000, beep: false, offline: 'reject' as const, result_seconds: 3 };

    expect(settingsPatch(current, draft())).toEqual({
      brightness: null,
      beep: null,
      offline: null,
      result_seconds: null,
    });
  });

  it('tells zero and off from not set', () => {
    expect(settingsPatch({}, draft({ brightness: '0', beep: 'off' }))).toEqual({ brightness: 0, beep: false });
    expect(settingsPatch({ brightness: 0, beep: false }, draft())).toEqual({ brightness: null, beep: null });
  });

  it('does not send a switch nobody touched', () => {
    // Saving a new brightness must not switch the freedom waiver display on
    // or off, nor pin the groups display to what was only a default.
    expect(settingsPatch({ show_freedom_waiver: true }, draft({ showFreedomWaiver: true, brightness: '100' })))
      .toEqual({ brightness: 100 });
    expect(settingsPatch({}, draft({ brightness: '100' }))).toEqual({ brightness: 100 });
  });

  it('sends a switch that was flipped, either way', () => {
    expect(settingsPatch({}, draft({ showFreedomWaiver: true }))).toEqual({ show_freedom_waiver: true });
    expect(settingsPatch({ show_freedom_waiver: true }, draft())).toEqual({ show_freedom_waiver: false });
    expect(settingsPatch({}, draft({ showGroup: false }))).toEqual({ show_group: false });
    expect(settingsPatch({ show_group: false }, draft())).toEqual({ show_group: true });
  });
});

describe('pairReaderInput', () => {
  it('leaves the scan point to Attend when none was chosen', () => {
    expect(
      pairReaderInput({ code: 'KQ7M2XWP', name: '  Front   door ', scanContextId: null, settings: draft() })
    ).toEqual({ user_code: 'KQ7M2XWP', name: 'Front door' });
  });

  it('sends the scan point and settings staff chose', () => {
    expect(
      pairReaderInput({
        code: 'KQ7M2XWP',
        name: 'Lunch line',
        scanContextId: 'ctx-lunch',
        settings: draft({ offline: 'reject' }),
      })
    ).toEqual({
      user_code: 'KQ7M2XWP',
      name: 'Lunch line',
      scan_context_id: 'ctx-lunch',
      settings: { offline: 'reject' },
    });
  });

  it('keeps a name to the 60 characters Attend allows', () => {
    const input = pairReaderInput({ code: 'KQ7M2XWP', name: 'x'.repeat(80), scanContextId: null, settings: draft() });

    expect(input.name).toHaveLength(60);
  });
});

describe('readerUpdate', () => {
  const current = reader({ settings: { beep: true } });
  const unchanged = { name: 'Front door', scanContextId: 'ctx-doors', settings: settingsDraft({ beep: true }) };

  it('is null when the form changes nothing', () => {
    expect(readerUpdate(current, unchanged)).toBeNull();
    expect(readerUpdate(current, { ...unchanged, name: ' Front  door ' })).toBeNull();
  });

  it('sends only what changed', () => {
    expect(readerUpdate(current, { ...unchanged, name: 'Door 1' })).toEqual({ name: 'Door 1' });
    expect(readerUpdate(current, { ...unchanged, scanContextId: 'ctx-lunch' })).toEqual({
      scan_context_id: 'ctx-lunch',
    });
    expect(readerUpdate(current, { ...unchanged, settings: settingsDraft({}) })).toEqual({
      settings: { beep: null },
    });
  });

  it('gives a reader whose scan point was deleted a new one', () => {
    expect(readerUpdate(reader({ scan_context: null, settings: { beep: true } }), unchanged)).toEqual({
      scan_context_id: 'ctx-doors',
    });
  });

  it('never sends an empty name or scan point', () => {
    expect(readerUpdate(current, { ...unchanged, name: '   ', scanContextId: null })).toBeNull();
  });
});

describe('readerErrorMessage', () => {
  it('uses Attend’s own words when it explains a refusal', () => {
    expect(
      readerErrorMessage(
        new ApiError('Only a safeguarding lead or a global admin can show freedom waivers', 422),
        'save the changes',
        'change'
      )
    ).toBe('Only a safeguarding lead or a global admin can show freedom waivers');
    expect(readerErrorMessage(new ApiError('No reader is waiting with that code', 404), 'look the code up'))
      .toBe('No reader is waiting with that code');
  });

  it('explains a refusal Attend left unexplained', () => {
    expect(readerErrorMessage(new ApiError('API Error: 403', 403), 'unpair this reader', 'change')).toBe(
      'Your role on this event can’t unpair this reader.'
    );
    expect(readerErrorMessage(new ApiError('API Error: 500', 500), 'list the readers')).toBe(
      'Attend couldn’t list the readers (error 500).'
    );
  });

  it('says a read that got no answer can simply be tried again', () => {
    expect(readerErrorMessage(new TypeError('Network request failed'), 'list the readers')).toBe(
      'Couldn’t reach Attend to list the readers. Check the connection and try again.'
    );
  });

  it('never says a change failed when it only got no answer', () => {
    // The app's timeout message is about scans, and a pairing that timed out
    // may well have gone through.
    const message = readerErrorMessage(
      new ApiError('Request timed out. No scan was confirmed.', 0),
      'pair the reader',
      'change'
    );

    expect(message).toBe(
      'Attend didn’t answer, so the app can’t tell whether it did pair the reader. Check the reader list before trying again.'
    );
    expect(message).not.toContain('scan');
  });

  it('falls back to what the error says', () => {
    expect(readerErrorMessage(new Error('Attend didn’t confirm the pairing.'), 'pair the reader', 'change')).toBe(
      'Attend didn’t confirm the pairing.'
    );
    expect(readerErrorMessage(null, 'pair the reader')).toBe('Couldn’t pair the reader.');
  });
});

describe('isNotFound and isForbidden', () => {
  it('read the status off an API error', () => {
    expect(isNotFound(new ApiError('nope', 404))).toBe(true);
    expect(isNotFound(new ApiError('nope', 403))).toBe(false);
    expect(isForbidden(new ApiError('nope', 403))).toBe(true);
    expect(isForbidden(new Error('nope'))).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});
