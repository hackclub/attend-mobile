// The JS side of modules/attend-widgets. It lives here because Jest only
// looks for tests under src/.

const mockNative = {
  setWidgetData: jest.fn(),
  getWidgetData: jest.fn(),
  clearWidgetData: jest.fn(),
};
let mockNativeAvailable = true;

const mockRequireNativeModule = jest.fn();

jest.mock(
  'expo-modules-core',
  () => ({
    requireNativeModule: (name: string) => mockRequireNativeModule(name),
  }),
  { virtual: true }
);

type Bridge = typeof import('../../../modules/attend-widgets/src');

function loadBridge(available: boolean): Bridge {
  mockNativeAvailable = available;
  let bridge: Bridge | undefined;
  jest.isolateModules(() => {
    bridge = jest.requireActual<Bridge>('../../../modules/attend-widgets/src');
  });
  return bridge as Bridge;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRequireNativeModule.mockImplementation((name: string) => {
    if (!mockNativeAvailable) throw new Error(`Cannot find native module '${name}'`);
    return mockNative;
  });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('attend-widgets without the native module', () => {
  it('does nothing, and reports nothing stored', async () => {
    const bridge = loadBridge(false);

    expect(bridge.areWidgetsAvailable()).toBe(false);
    await expect(bridge.setWidgetData('{}')).resolves.toBe(false);
    await expect(bridge.getWidgetData()).resolves.toBeNull();
    // Nothing can be left behind where nothing can be stored.
    await expect(bridge.clearWidgetData()).resolves.toBe(true);
    expect(mockNative.setWidgetData).not.toHaveBeenCalled();
    expect(mockNative.clearWidgetData).not.toHaveBeenCalled();
  });
});

describe('attend-widgets with the native module', () => {
  it('asks for the module by the name both platforms register', () => {
    loadBridge(true);

    expect(mockRequireNativeModule).toHaveBeenCalledWith('AttendWidgets');
  });

  it('passes the document through untouched', async () => {
    const bridge = loadBridge(true);
    mockNative.setWidgetData.mockResolvedValue(undefined);
    mockNative.getWidgetData.mockResolvedValue('{"v":1}');
    mockNative.clearWidgetData.mockResolvedValue(undefined);

    expect(bridge.areWidgetsAvailable()).toBe(true);
    await expect(bridge.setWidgetData('{"v":1}')).resolves.toBe(true);
    expect(mockNative.setWidgetData).toHaveBeenCalledWith('{"v":1}');
    await expect(bridge.getWidgetData()).resolves.toBe('{"v":1}');
    await expect(bridge.clearWidgetData()).resolves.toBe(true);
  });

  it('reads nothing stored as null on either platform', async () => {
    const bridge = loadBridge(true);

    mockNative.getWidgetData.mockResolvedValue(null);
    await expect(bridge.getWidgetData()).resolves.toBeNull();
    mockNative.getWidgetData.mockResolvedValue(undefined);
    await expect(bridge.getWidgetData()).resolves.toBeNull();
  });

  it('reports a failed write or clear instead of throwing', async () => {
    const bridge = loadBridge(true);
    mockNative.setWidgetData.mockRejectedValue(new Error('no app group'));
    mockNative.clearWidgetData.mockRejectedValue(new Error('no app group'));

    await expect(bridge.setWidgetData('{}')).resolves.toBe(false);
    // False: the data may still be there, so the caller tries again.
    await expect(bridge.clearWidgetData()).resolves.toBe(false);
  });

  it('does not pass off a failed read as nothing stored', async () => {
    const bridge = loadBridge(true);
    mockNative.getWidgetData.mockRejectedValue(new Error('no app group'));

    // Whoever reads has to know the store may still hold someone's snapshot.
    await expect(bridge.getWidgetData()).rejects.toThrow('no app group');
  });
});
