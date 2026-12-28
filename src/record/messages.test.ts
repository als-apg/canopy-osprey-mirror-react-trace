// @vitest-environment jsdom
// The record messages of a tool page: who is heard, what is answered, and when.
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { plotQuery } from '../embed/initialPlots';
import { STATE_OUT_DEBOUNCE_MS, usePublishedQuery } from '../tools/shared/publishQuery';
import type { Captured, Opened, RecordTool } from './messages';

// The module listens from the moment it is loaded and keeps its state, so each
// test sets the URL first and imports a fresh copy.
let listeners: ((event: MessageEvent) => void)[] = [];

async function load(search = '?embedded=true') {
  window.history.replaceState(null, '', `/${search}`);
  vi.resetModules();
  const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  const add = vi.spyOn(window, 'addEventListener');
  const { registerRecordTool } = await import('./messages');
  listeners = add.mock.calls
    .filter(([type]) => type === 'message')
    .map(([, listener]) => listener as (event: MessageEvent) => void);
  add.mockRestore();
  return { registerRecordTool, post };
}

afterEach(() => {
  for (const listener of listeners) window.removeEventListener('message', listener);
  listeners = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function send(
  data: unknown,
  { origin = location.origin, source = window.parent as MessageEventSource } = {}
): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
}

/** Let every answer that can be given be posted. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const image = new Blob(['png'], { type: 'image/png' });
const part = { tool: { id: 'waveform', settingsVersion: 1, settings: {} } };
const opened: Opened = { linkable: false, query: 'pv=A&delta=0', live: true };

function tool(over: Partial<RecordTool> = {}) {
  return {
    capture: vi.fn<RecordTool['capture']>(() => ({ part, image })),
    open: vi.fn<RecordTool['open']>(() => Promise.resolve(opened)),
    ...over,
  };
}

const capture = { type: 'canopy:tool-capture', version: 1, id: 'a', maxBytes: 1000 };
const open = {
  type: 'canopy:tool-open',
  version: 1,
  id: 'b',
  show: 'recorded',
  source: '1-42',
  record: { kind: 'tool' },
};

describe('answers', () => {
  it('posts the part and the picture with the id of the request', async () => {
    const { registerRecordTool, post } = await load();
    const waveform = tool();
    registerRecordTool(waveform);
    send(capture);
    await settle();
    expect(waveform.capture).toHaveBeenCalledExactlyOnceWith({ maxBytes: 1000 });
    expect(post).toHaveBeenCalledExactlyOnceWith(
      { type: 'canopy:tool-captured', version: 1, id: 'a', part, image },
      location.origin
    );
  });

  it('opens a record and posts what the tool says of the view', async () => {
    const { registerRecordTool, post } = await load();
    const waveform = tool();
    registerRecordTool(waveform);
    send(open);
    await settle();
    expect(waveform.open).toHaveBeenCalledExactlyOnceWith({
      show: 'recorded',
      source: '1-42',
      record: { kind: 'tool' },
    });
    expect(post).toHaveBeenCalledExactlyOnceWith(
      { type: 'canopy:tool-opened', version: 1, id: 'b', ...opened },
      location.origin
    );
  });

  it('gives two requests in flight their own replies', async () => {
    const { registerRecordTool, post } = await load();
    const finish: ((captured: Captured) => void)[] = [];
    registerRecordTool(tool({ capture: () => new Promise((resolve) => finish.push(resolve)) }));
    send({ ...capture, id: 'first' });
    send({ ...capture, id: 'second' });
    await settle();
    expect(finish).toHaveLength(2);
    finish[1]({ part: { n: 2 }, image });
    await settle();
    finish[0]({ part: { n: 1 }, image });
    await settle();
    expect(post.mock.calls.map(([message]) => message)).toEqual([
      { type: 'canopy:tool-captured', version: 1, id: 'second', part: { n: 2 }, image },
      { type: 'canopy:tool-captured', version: 1, id: 'first', part: { n: 1 }, image },
    ]);
  });
});

describe('errors', () => {
  const failures: [string, () => Captured | Promise<Captured>][] = [
    [
      'throws',
      () => {
        throw new Error('The view is too large to log.');
      },
    ],
    ['rejects', () => Promise.reject(new Error('The view is too large to log.'))],
  ];

  it.each(failures)('posts the sentence and no part when the builder %s', async (_, build) => {
    const { registerRecordTool, post } = await load();
    registerRecordTool(tool({ capture: build }));
    send(capture);
    await settle();
    expect(post).toHaveBeenCalledExactlyOnceWith(
      {
        type: 'canopy:tool-captured',
        version: 1,
        id: 'a',
        error: 'The view is too large to log.',
      },
      location.origin
    );
  });

  it('has a sentence for a failure that says nothing', async () => {
    const { registerRecordTool, post } = await load();
    registerRecordTool(tool({ open: () => Promise.reject(new Error()) }));
    send(open);
    await settle();
    expect(post).toHaveBeenCalledExactlyOnceWith(
      {
        type: 'canopy:tool-opened',
        version: 1,
        id: 'b',
        error: 'The tool could not answer the request.',
      },
      location.origin
    );
  });

  it('answers with an error when the reply cannot be posted', async () => {
    const { registerRecordTool, post } = await load();
    post.mockImplementationOnce(() => {
      throw new DOMException('The object could not be cloned.', 'DataCloneError');
    });
    registerRecordTool(tool());
    send(capture);
    await settle();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.lastCall?.[0]).toEqual({
      type: 'canopy:tool-captured',
      version: 1,
      id: 'a',
      error: expect.any(String),
    });
  });

  it.each([2, '1', undefined])('refuses version %j without asking the tool', async (version) => {
    const { registerRecordTool, post } = await load();
    const waveform = tool();
    registerRecordTool(waveform);
    send({ ...capture, version });
    send({ ...open, version });
    await settle();
    const error = 'This tool does not know the version of the request.';
    expect(post.mock.calls.map(([message]) => message)).toEqual([
      { type: 'canopy:tool-captured', version: 1, id: 'a', error },
      { type: 'canopy:tool-opened', version: 1, id: 'b', error },
    ]);
    expect(waveform.capture).not.toHaveBeenCalled();
    expect(waveform.open).not.toHaveBeenCalled();
  });

  it.each([
    { ...capture, maxBytes: undefined },
    { ...capture, maxBytes: 0 },
    { ...capture, maxBytes: NaN },
    { ...open, show: 'both' },
    { ...open, source: undefined },
    { ...open, record: null },
  ])('refuses an incomplete request %j without asking the tool', async (request) => {
    const { registerRecordTool, post } = await load();
    const waveform = tool();
    registerRecordTool(waveform);
    send(request);
    await settle();
    expect(post).toHaveBeenCalledOnce();
    expect(post.mock.lastCall?.[0]).toEqual({
      type: request.type === capture.type ? 'canopy:tool-captured' : 'canopy:tool-opened',
      version: 1,
      id: request.id,
      error: expect.stringMatching(/\.$/),
    });
    expect(waveform.capture).not.toHaveBeenCalled();
    expect(waveform.open).not.toHaveBeenCalled();
  });
});

describe('who is heard', () => {
  it('ignores another window, another origin, other messages and a missing id', async () => {
    const { registerRecordTool, post } = await load();
    const waveform = tool();
    registerRecordTool(waveform);
    send(capture, { source: { postMessage: () => {} } as unknown as MessageEventSource });
    send(capture, { origin: 'http://evil.example' });
    send({ ...capture, version: 2 }, { origin: 'http://evil.example' });
    send({ ...capture, type: 'canopy:tool-captured' });
    send({ ...capture, id: undefined });
    send('canopy:tool-capture');
    send(null);
    await settle();
    expect(waveform.capture).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('does not listen on a page that is not embedded', async () => {
    const { registerRecordTool, post } = await load('');
    registerRecordTool(tool());
    expect(listeners).toHaveLength(0);
    send(capture);
    await settle();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('before a tool has registered', () => {
  it('holds the requests and answers them in order after it', async () => {
    const { registerRecordTool, post } = await load();
    send(open);
    send(capture);
    await settle();
    expect(post).not.toHaveBeenCalled();
    const calls: string[] = [];
    registerRecordTool(
      tool({
        open: () => {
          calls.push('open');
          return opened;
        },
        capture: () => {
          calls.push('capture');
          return { part, image };
        },
      })
    );
    await settle();
    expect(calls).toEqual(['open', 'capture']);
    expect(post.mock.calls.map(([message]) => message)).toEqual([
      { type: 'canopy:tool-opened', version: 1, id: 'b', ...opened },
      { type: 'canopy:tool-captured', version: 1, id: 'a', part, image },
    ]);
  });

  it('answers once, with the tool that stays, when one registers twice in a row', async () => {
    const { registerRecordTool, post } = await load();
    send(capture);
    const first = tool();
    const second = tool();
    registerRecordTool(first)();
    registerRecordTool(second);
    await settle();
    expect(first.capture).not.toHaveBeenCalled();
    expect(second.capture).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
  });

  it('holds a request between two tools', async () => {
    const { registerRecordTool, post } = await load();
    const end = registerRecordTool(tool());
    const next = tool();
    await settle();
    end();
    send(capture);
    await settle();
    expect(post).not.toHaveBeenCalled();
    registerRecordTool(next);
    end();
    await settle();
    expect(next.capture).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
  });
});

describe('the page key fromrecord', () => {
  it('is no part of the query a page opens with', () => {
    expect(plotQuery('?embedded=true&fromrecord=1&pvs=A')).toBe('pvs=A');
  });

  it('stays in the page URL and out of the reported query', () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/?embedded=true&fromrecord=1');
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const shed = {} as Parameters<typeof usePublishedQuery>[1];
    const { rerender, unmount } = renderHook(
      ({ query }) => usePublishedQuery(query, shed, undefined),
      { initialProps: { query: 'pv=A' } }
    );
    rerender({ query: 'pv=B' });
    vi.advanceTimersByTime(STATE_OUT_DEBOUNCE_MS);
    unmount();
    expect(post).toHaveBeenCalledExactlyOnceWith(
      { type: 'canopy:trace-query', query: 'pv=B' },
      location.origin
    );
    expect(window.location.search).toBe('?embedded=true&fromrecord=1&pv=B');
  });
});
