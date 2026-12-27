// @vitest-environment jsdom
// The table of the tools that support records: what the build writes of it, and
// what a page answers the host by it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAVEFORM_SETTINGS_VERSION } from '../tools/waveform/record/settings';
import type { RecordTool } from './messages';
import { SUPPORTED_RECORDS, supportedTool, toolRecordsText } from './supported';

type ToolId = Parameters<typeof supportedTool>[0];

describe('the table', () => {
  it('is what the build writes', () => {
    expect(JSON.parse(toolRecordsText())).toEqual(SUPPORTED_RECORDS);
  });

  it('has the settings version Waveform writes', () => {
    expect(SUPPORTED_RECORDS.waveform?.settingsVersions).toContain(WAVEFORM_SETTINGS_VERSION);
  });
});

describe('supportedTool', () => {
  // messages.ts listens from the moment it is loaded, and only while embedded.
  let listeners: Parameters<typeof window.addEventListener>[1][] = [];

  afterEach(() => {
    for (const listener of listeners) window.removeEventListener('message', listener);
    listeners = [];
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  const image = new Blob(['png'], { type: 'image/png' });
  const part = { kind: 'part' };
  const opened = { linkable: false, query: 'pv=A', live: true };

  /** Registers a tool as the page `id` does, sends one request, returns the reply. */
  async function ask(id: string, request: object) {
    window.history.replaceState(null, '', '/?embedded=true');
    vi.resetModules();
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const add = vi.spyOn(window, 'addEventListener');
    const { registerRecordTool } = await import('./messages');
    listeners = add.mock.calls.filter(([type]) => type === 'message').map(([, fn]) => fn);
    const tool = {
      capture: vi.fn<RecordTool['capture']>(() => ({ part, image })),
      open: vi.fn<RecordTool['open']>(() => opened),
    };
    registerRecordTool(supportedTool(id as ToolId, tool));
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { version: 1, id: 'a', ...request },
        origin: location.origin,
        source: window.parent,
      })
    );
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    return { reply: post.mock.lastCall?.[0] as unknown, tool };
  }

  const capture = { type: 'canopy:tool-capture', maxBytes: 1000 };
  const open = (tool: object) => ({
    type: 'canopy:tool-open',
    show: 'recorded',
    source: '1-42',
    record: { kind: 'tool', tool },
  });

  it('lets a tool of the table capture its view', async () => {
    const { reply, tool } = await ask('waveform', capture);
    expect(reply).toEqual({
      type: 'canopy:tool-captured',
      version: 1,
      id: 'a',
      part,
      image,
    });
    expect(tool.capture).toHaveBeenCalledExactlyOnceWith({ maxBytes: 1000 });
  });

  it('lets a tool of the table open a view with settings it knows', async () => {
    const request = open({ id: 'waveform', settingsVersion: WAVEFORM_SETTINGS_VERSION });
    const { reply, tool } = await ask('waveform', request);
    expect(reply).toEqual({
      type: 'canopy:tool-opened',
      version: 1,
      id: 'a',
      ...opened,
    });
    expect(tool.open).toHaveBeenCalledExactlyOnceWith({
      show: 'recorded',
      source: '1-42',
      record: request.record,
    });
  });

  it('answers a capture request of a tool that is not in the table with an error', async () => {
    const { reply, tool } = await ask('unlisted', capture);
    expect(reply).toEqual({
      type: 'canopy:tool-captured',
      version: 1,
      id: 'a',
      error: 'This tool cannot capture its view.',
    });
    expect(tool.capture).not.toHaveBeenCalled();
  });

  it('answers an open request of a tool that is not in the table with an error', async () => {
    const { reply, tool } = await ask('unlisted', open({ id: 'unlisted', settingsVersion: 1 }));
    expect(reply).toEqual({
      type: 'canopy:tool-opened',
      version: 1,
      id: 'a',
      error: 'This tool cannot open a recorded view.',
    });
    expect(tool.open).not.toHaveBeenCalled();
  });

  it.each([99, '1', undefined])(
    'refuses to open settings of version %j, which the table does not list',
    async (settingsVersion) => {
      const { reply, tool } = await ask('waveform', open({ id: 'waveform', settingsVersion }));
      expect(reply).toEqual({
        type: 'canopy:tool-opened',
        version: 1,
        id: 'a',
        error:
          `This Waveform view was recorded with settings of version ${settingsVersion}; ` +
          'this tool opens version 1.',
      });
      expect(tool.open).not.toHaveBeenCalled();
    }
  );

  it.each([{ id: 'correlation', settingsVersion: 99 }, null])(
    'leaves the record of something else to the tool: %j',
    async (recorded) => {
      const { tool } = await ask('waveform', open(recorded as object));
      expect(tool.open).toHaveBeenCalledOnce();
    }
  );
});
