import React from 'react';
import renderer, { act } from 'react-test-renderer';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../services/api', () => ({ api: { getReaders: jest.fn(), getReader: jest.fn() } }));

import { api } from '../../services/api';
import { nextReadersDelay, useReader, useReaders } from '../useReaders';
import type { Reader } from '../../types';

const getReaders = jest.mocked(api.getReaders);
const getReader = jest.mocked(api.getReader);

type Result = ReturnType<typeof useReaders>;
interface Props {
  eventId?: string | null;
  active?: boolean;
  intervalMs?: number;
}

let read: () => Result;

async function render(props: Props = {}) {
  let current: Result | undefined;
  function Probe({ eventId = 'evt-1', active = true, intervalMs }: Props) {
    current = useReaders({ eventId, active, intervalMs });
    return null;
  }
  read = () => current as Result;
  let root!: renderer.ReactTestRenderer;
  await act(async () => {
    root = renderer.create(<Probe {...props} />);
  });
  return {
    update: (next: Props) => act(async () => root.update(<Probe {...next} />)),
    unmount: () => act(async () => root.unmount()),
  };
}

/** Lets time pass, and whatever the requests in it resolve to settle. */
async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

function reader(id: string, overrides: Partial<Reader> = {}): Reader {
  return { id, name: `Reader ${id}`, event_id: 'evt-1', online: true, ...overrides };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-28T12:00:00Z'));
  getReaders.mockReset();
  getReader.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('nextReadersDelay', () => {
  it('keeps the interval while requests work and backs off while they fail', () => {
    expect(nextReadersDelay(10_000, 0)).toBe(10_000);
    expect(nextReadersDelay(10_000, 1)).toBe(20_000);
    expect(nextReadersDelay(10_000, 2)).toBe(40_000);
    expect(nextReadersDelay(10_000, 3)).toBe(60_000);
    expect(nextReadersDelay(10_000, 50)).toBe(60_000);
  });
});

describe('useReaders', () => {
  it('has nothing to show until Attend answers, then shows what it said', async () => {
    let answer!: (readers: Reader[]) => void;
    getReaders.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));

    const hook = await render();

    expect(read().readers).toBeNull();
    expect(read().loadedAt).toBeNull();
    expect(getReaders).toHaveBeenCalledWith('evt-1', expect.objectContaining({ timeoutMs: 8_000 }));

    await act(async () => answer([reader('r-1')]));

    expect(read().readers).toEqual([reader('r-1')]);
    expect(read().loadedAt).toBe(Date.now());
    expect(read().error).toBeNull();
    await hook.unmount();
  });

  it('asks again every interval, since online is only true of the moment it was said', async () => {
    getReaders
      .mockResolvedValueOnce([reader('r-1', { online: true })])
      .mockResolvedValueOnce([reader('r-1', { online: false })]);

    const hook = await render();
    expect(read().readers?.[0].online).toBe(true);

    await advance(9_999);
    expect(getReaders).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(getReaders).toHaveBeenCalledTimes(2);
    expect(read().readers?.[0].online).toBe(false);
    await hook.unmount();
  });

  it('keeps the last answer when a later request fails, and says it failed', async () => {
    const failure = new TypeError('Network request failed');
    getReaders.mockResolvedValueOnce([reader('r-1')]).mockRejectedValueOnce(failure);

    const hook = await render();
    await advance(10_000);

    expect(read().readers).toEqual([reader('r-1')]);
    expect(read().error).toBe(failure);

    // It backs off, then recovers and clears the failure.
    getReaders.mockResolvedValueOnce([reader('r-1'), reader('r-2')]);
    await advance(19_999);
    expect(getReaders).toHaveBeenCalledTimes(2);
    await advance(1);

    expect(read().readers).toHaveLength(2);
    expect(read().error).toBeNull();
    await hook.unmount();
  });

  it('reports a first request that fails without inventing an empty list', async () => {
    const failure = Object.assign(new Error('Not found'), { status: 404 });
    getReaders.mockRejectedValueOnce(failure);

    const hook = await render();

    expect(read().readers).toBeNull();
    expect(read().error).toBe(failure);
    await hook.unmount();
  });

  it('asks nothing while it isn’t active, and stops when it stops being', async () => {
    getReaders.mockResolvedValue([reader('r-1')]);

    const hook = await render({ active: false });
    await advance(60_000);
    expect(getReaders).not.toHaveBeenCalled();

    await hook.update({ active: true });
    expect(getReaders).toHaveBeenCalledTimes(1);

    await hook.update({ active: false });
    await advance(60_000);
    expect(getReaders).toHaveBeenCalledTimes(1);
    // What it knew stays on show while it is paused.
    expect(read().readers).toEqual([reader('r-1')]);
    await hook.unmount();
  });

  it('drops an answer that arrives after it stopped', async () => {
    let answer!: (readers: Reader[]) => void;
    getReaders.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));

    const hook = await render();
    const signal = getReaders.mock.calls[0][1]?.signal as AbortSignal;
    await hook.update({ active: false });

    expect(signal.aborted).toBe(true);
    await act(async () => answer([reader('r-1')]));
    expect(read().readers).toBeNull();
    await hook.unmount();
  });

  it('never shows one event’s readers for another', async () => {
    getReaders.mockResolvedValueOnce([reader('r-1')]);
    const hook = await render({ eventId: 'evt-1' });
    expect(read().readers).toHaveLength(1);

    let answer!: (readers: Reader[]) => void;
    getReaders.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await hook.update({ eventId: 'evt-2' });

    expect(read().readers).toBeNull();
    expect(getReaders).toHaveBeenLastCalledWith('evt-2', expect.anything());

    await act(async () => answer([reader('r-9', { event_id: 'evt-2' })]));
    expect(read().readers?.map(item => item.id)).toEqual(['r-9']);
    await hook.unmount();
  });

  it('asks at once on refresh, and not twice while a request is out', async () => {
    let answer!: (readers: Reader[]) => void;
    getReaders.mockResolvedValueOnce([reader('r-1')]);
    const hook = await render();

    getReaders.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await act(async () => read().refresh());
    await act(async () => read().refresh());
    expect(getReaders).toHaveBeenCalledTimes(2);

    await act(async () => answer([reader('r-1'), reader('r-2')]));
    expect(read().readers).toHaveLength(2);
    await hook.unmount();
  });

  it('shows a reader as Attend just returned it, and drops one that left', async () => {
    getReaders.mockResolvedValue([reader('r-1'), reader('r-2')]);
    const hook = await render();

    await act(async () => read().put(reader('r-1', { name: 'Front door' })));
    expect(read().readers?.map(item => item.name)).toEqual(['Front door', 'Reader r-2']);

    await act(async () => read().put(reader('r-3')));
    expect(read().readers).toHaveLength(3);

    // A reader that now belongs to another event isn't this event's.
    await act(async () => read().put(reader('r-4', { event_id: 'evt-2' })));
    expect(read().readers).toHaveLength(3);

    await act(async () => read().remove('r-2'));
    expect(read().readers?.map(item => item.id)).toEqual(['r-1', 'r-3']);
    await hook.unmount();
  });
});

type One = ReturnType<typeof useReader>;
interface OneProps {
  eventId?: string | null;
  readerId?: string;
  single?: boolean;
  active?: boolean;
}

let readOne: () => One;

async function renderOne(props: OneProps = {}) {
  let current: One | undefined;
  function Probe({ eventId = 'evt-1', readerId = 'r-1', single = true, active = true }: OneProps) {
    current = useReader({ eventId, readerId, single, active });
    return null;
  }
  readOne = () => current as One;
  let root!: renderer.ReactTestRenderer;
  await act(async () => {
    root = renderer.create(<Probe {...props} />);
  });
  return {
    update: (next: OneProps) => act(async () => root.update(<Probe {...next} />)),
    unmount: () => act(async () => root.unmount()),
  };
}

function notFound(): Error {
  return Object.assign(new Error('Not found'), { status: 404 });
}

describe('useReader', () => {
  it('asks Attend for the one reader, and shows what it said', async () => {
    let answer!: (reader: Reader) => void;
    getReader.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));

    await renderOne();
    expect(getReader.mock.calls[0].slice(0, 2)).toEqual(['evt-1', 'r-1']);
    expect(readOne()).toMatchObject({ reader: null, gone: false, loadedAt: null, error: null });

    await act(async () => answer(reader('r-1')));

    expect(readOne().reader?.id).toBe('r-1');
    expect(readOne().gone).toBe(false);
    expect(readOne().loadedAt).toBe(Date.now());
    expect(getReaders).not.toHaveBeenCalled();
  });

  it('asks again every interval', async () => {
    getReader
      .mockResolvedValueOnce(reader('r-1', { online: true }))
      .mockResolvedValue(reader('r-1', { online: false }));
    await renderOne();

    await advance(9_999);
    expect(getReader).toHaveBeenCalledTimes(1);
    await advance(1);

    expect(getReader).toHaveBeenCalledTimes(2);
    expect(readOne().reader?.online).toBe(false);
  });

  it('says the reader is gone when Attend no longer finds it under the event', async () => {
    getReader.mockResolvedValueOnce(reader('r-1')).mockRejectedValue(notFound());
    await renderOne();
    expect(readOne().gone).toBe(false);

    await advance(10_000);

    expect(readOne()).toMatchObject({ reader: null, gone: true, error: null });
  });

  it('keeps the last answer when a request fails any other way, and never calls that gone', async () => {
    getReader
      .mockResolvedValueOnce(reader('r-1'))
      .mockRejectedValue(new TypeError('Network request failed'));
    await renderOne();

    await advance(10_000);

    expect(readOne().reader?.id).toBe('r-1');
    expect(readOne().gone).toBe(false);
    expect(readOne().error).toBeInstanceOf(TypeError);
  });

  it('reports a first request that fails without saying the reader is gone', async () => {
    getReader.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));

    await renderOne();

    expect(readOne()).toMatchObject({ reader: null, gone: false });
    expect(readOne().error).toMatchObject({ status: 403 });
  });

  it('finds the reader among the event’s readers on an Attend that doesn’t answer for one', async () => {
    getReaders.mockResolvedValueOnce([reader('r-0'), reader('r-1', { name: 'Front door' })]).mockResolvedValue([reader('r-0')]);

    await renderOne({ single: false });
    expect(getReader).not.toHaveBeenCalled();
    expect(readOne().reader?.name).toBe('Front door');
    expect(readOne().gone).toBe(false);

    await advance(10_000);

    // No longer in the list: unpaired, or moved to another event.
    expect(readOne()).toMatchObject({ reader: null, gone: true });
  });

  it('doesn’t call the reader gone when that Attend has no list of readers at all', async () => {
    getReaders.mockRejectedValue(notFound());

    await renderOne({ single: false });

    expect(readOne()).toMatchObject({ reader: null, gone: false });
    expect(readOne().error).toMatchObject({ status: 404 });
  });

  it('never shows one reader as another, or one event’s as another’s', async () => {
    getReader.mockResolvedValueOnce(reader('r-1')).mockReturnValue(new Promise(() => {}));
    const view = await renderOne();
    expect(readOne().reader?.id).toBe('r-1');

    await view.update({ readerId: 'r-2' });
    expect(readOne()).toMatchObject({ reader: null, gone: false });

    await view.update({ eventId: 'evt-2' });
    expect(readOne()).toMatchObject({ reader: null, gone: false });
  });

  it('asks nothing while it isn’t active', async () => {
    getReader.mockResolvedValue(reader('r-1'));
    const view = await renderOne({ active: false });
    await advance(30_000);
    expect(getReader).not.toHaveBeenCalled();

    await view.update({ active: true });
    expect(getReader).toHaveBeenCalledTimes(1);

    await view.update({ active: false });
    await advance(30_000);
    expect(getReader).toHaveBeenCalledTimes(1);
  });

  it('shows the reader as Attend just returned it, but not one that isn’t this reader or this event’s', async () => {
    getReader.mockResolvedValue(reader('r-1', { name: 'Door 1' }));
    await renderOne();

    act(() => readOne().put(reader('r-1', { name: 'Main door' })));
    expect(readOne().reader?.name).toBe('Main door');

    act(() => readOne().put(reader('r-2', { name: 'Someone else' })));
    act(() => readOne().put(reader('r-1', { name: 'Moved away', event_id: 'evt-2' })));
    expect(readOne().reader?.name).toBe('Main door');
  });
});
