// A tool's end of the record messages: the host asks a tool page to capture
// what it shows, or to open a view that was recorded earlier. One module for
// all tools. While embedded it accepts, solely from `window.parent` on our own
// origin:
//
//   {type:'canopy:tool-capture', version: 1, id, maxBytes: number}
//   {type:'canopy:tool-open', version: 1, id, show: 'live' | 'recorded',
//    source: string, record: object}
//
// and answers each with one message that repeats the request's `id`:
//
//   {type:'canopy:tool-captured', version: 1, id, part, image}
//   {type:'canopy:tool-opened', version: 1, id, linkable, query, live}
//
// or, when the request cannot be met, the same type with `{version, id, error}`,
// `error` being one sentence for the operator. A request of another version is
// answered with an error. A message without an `id` cannot be answered and is
// ignored, like every other message.
//
// The page reports `canopy:trace-ready` (embed/bridge.ts) before its app is
// drawn, so the listener is in place from the moment this module is loaded,
// and a request waits until the tool has registered. An entry therefore
// imports this module before it calls `startPage`.

import { isEmbedded } from '../embed/embedded';

const VERSION = 1;

export interface CaptureRequest {
  /** The most bytes `part` may take as compact UTF-8 JSON. */
  maxBytes: number;
}

export interface Captured {
  /** The tool's fields of the record. */
  part: object;
  /** The picture, a PNG, taken from the same state as `part`. */
  image: Blob;
}

export interface OpenRequest {
  /** `recorded`: every curve from the record; `live`: the settings with their live curves. */
  show: 'live' | 'recorded';
  /** Which record this is, `<n>-<entry id>`. */
  source: string;
  /** The record as the host sent it: its form is for the tool to check. */
  record: object;
}

export interface Opened {
  /** Whether an ordinary page with `query` shows the same view. */
  linkable: boolean;
  /** The tool's full query after opening, no leading `?`. */
  query: string;
  /** Whether the view has any live curve. */
  live: boolean;
}

/**
 * What a tool does for the host. Either function may throw; the message of the
 * error is what the operator reads, so it is one sentence.
 */
export interface RecordTool {
  capture(request: CaptureRequest): Captured | Promise<Captured>;
  open(request: OpenRequest): Opened | Promise<Opened>;
}

type Message = Record<string, unknown>;

interface Exchange {
  reply: string;
  /** Let the tool answer; returns the fields of the reply. */
  run(tool: RecordTool, request: Message): Promise<object>;
}

const EXCHANGES: ReadonlyMap<unknown, Exchange> = new Map<unknown, Exchange>([
  [
    'canopy:tool-capture',
    {
      reply: 'canopy:tool-captured',
      async run(tool, { maxBytes }) {
        if (typeof maxBytes !== 'number' || !(maxBytes > 0)) {
          throw new Error('The request to capture this view does not say how large it may be.');
        }
        const { part, image } = await tool.capture({ maxBytes });
        return { part, image };
      },
    },
  ],
  [
    'canopy:tool-open',
    {
      reply: 'canopy:tool-opened',
      async run(tool, { show, source, record }) {
        if (
          (show !== 'live' && show !== 'recorded') ||
          typeof source !== 'string' ||
          typeof record !== 'object' ||
          record === null
        ) {
          throw new Error('The request to open a recorded view is incomplete.');
        }
        const { linkable, query, live } = await tool.open({ show, source, record });
        return { linkable, query, live };
      },
    },
  ],
]);

let registered: RecordTool | null = null;
let waiting: ((tool: RecordTool) => Promise<void>)[] = [];

function sentence(error: unknown): string {
  return error instanceof Error && error.message !== ''
    ? error.message
    : 'The tool could not answer the request.';
}

function post(type: string, id: unknown, fields: object): void {
  window.parent.postMessage({ ...fields, type, version: VERSION, id }, window.location.origin);
}

function answerWaiting(): void {
  if (registered === null) return;
  const requests = waiting;
  waiting = [];
  for (const answer of requests) void answer(registered);
}

function onMessage(event: MessageEvent): void {
  if (event.source !== window.parent || event.origin !== window.location.origin) return;
  const data: unknown = event.data;
  if (typeof data !== 'object' || data === null) return;
  const request = data as Message;
  const exchange = EXCHANGES.get(request.type);
  if (exchange === undefined || request.id === undefined) return;
  const { reply, run } = exchange;
  const { id } = request;
  if (request.version !== VERSION) {
    post(reply, id, { error: 'This tool does not know the version of the request.' });
    return;
  }
  waiting.push(async (tool) => {
    // The post is inside the try: an answer that cannot be cloned is an error too.
    try {
      post(reply, id, await run(tool, request));
    } catch (error) {
      post(reply, id, { error: sentence(error) });
    }
  });
  answerWaiting();
}

/**
 * Answer the host's requests with `tool`, the ones that already wait first.
 * Returns a function that ends it; later requests wait for the next tool.
 */
export function registerRecordTool(tool: RecordTool): () => void {
  registered = tool;
  // Not at once: a component that registers, ends and registers again in one
  // go (StrictMode) answers with the tool that stays.
  queueMicrotask(answerWaiting);
  return () => {
    if (registered === tool) registered = null;
  };
}

if (isEmbedded()) window.addEventListener('message', onMessage);
