// The host's side of the record messages (src/record/messages.ts), for every
// tool: on the host page of `hostBar.ts` a spec asks the framed tool to capture
// what it shows, and opens a page from the record of an earlier capture.
//
//   await installHost(page); // hostBar.ts
//   await openToolPage(page, '/waveform.html', 'pv=A');
//   const { record } = await captureRecord(page, { title: 'Waveform', target });
//   const { opened } = await openFromRecord(page, '/waveform.html', {
//     record, source: '1-20261221-0001', show: 'recorded',
//   });
//
// A tool answers with its part of a record. The fields a host adds are added
// here, and the budget is that of the whole record, so a spec holds the record
// as a logbook gives it back. Every open loads the host page anew: it is also
// the reload of a tab, when it is given the query the tab reported last.

import { expect, type Page } from '@playwright/test';

import type { ToolRecord, ToolRecordTarget } from '../src/record/types';
import { messagesOfType, openInHost, type HostedTool } from './hostBar';

/** The most bytes a record may take. */
export const MAX_RECORD_BYTES = 1024 * 1024;

const TOOL_READY = 'canopy:trace-ready';
const TOOL_QUERY = 'canopy:trace-query';
/** How long a host waits for the answer to a request. */
const ANSWER_MS = 10_000;

/** What the tool answered: the fields of its reply, `image` as the page read it. */
type Answer = Record<string, unknown> & { error?: string };

export interface RecordImage {
  type: string;
  base64: string;
}

export interface CaptureFields {
  /** The title of the tab. */
  title: string;
  /** Where the live curves are measured. */
  target: ToolRecordTarget;
  /** The most bytes of the whole record; `MAX_RECORD_BYTES` by default. */
  maxBytes?: number;
}

export interface CapturedRecord {
  record: ToolRecord;
  image: RecordImage;
}

/** The answer to `canopy:tool-open`. */
export interface OpenedReply {
  linkable: boolean;
  query: string;
  live: boolean;
}

export interface RecordOpening {
  record: ToolRecord;
  /** The source id of the record, `<n>-<entry id>`. */
  source: string;
  show: 'live' | 'recorded';
  /** The query the tab reported; none at the first opening. */
  query?: string;
}

/** The compact JSON of `value` in UTF-8 bytes. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

let requests = 0;

/** Sends one request to the tool and returns its answer, which must have the type `reply`. */
async function ask(page: Page, type: string, reply: string, fields: object): Promise<Answer> {
  const message = { ...fields, type, version: 1, id: `request-${++requests}` };
  return page.evaluate(
    ({ message, reply, timeout }) =>
      new Promise<Answer>((resolve, reject) => {
        const frame = document.getElementById('tool') as HTMLIFrameElement;
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMessage);
          reject(new Error(`the tool did not answer ${message.type}`));
        }, timeout);
        function onMessage(event: MessageEvent) {
          if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
          const data = event.data as Answer;
          if (data?.type !== reply || data.id !== message.id) return;
          clearTimeout(timer);
          window.removeEventListener('message', onMessage);
          const { image, ...rest } = data;
          if (!(image instanceof Blob)) return resolve(rest);
          // A blob does not leave the page.
          const reader = new FileReader();
          reader.onload = () => {
            const base64 = (reader.result as string).split(',')[1] ?? '';
            resolve({ ...rest, image: { type: image.type, base64 } });
          };
          reader.onerror = () => reject(new Error('the picture could not be read'));
          reader.readAsDataURL(image);
        }
        window.addEventListener('message', onMessage);
        (window as unknown as { __hostPost: (m: unknown) => void }).__hostPost(message);
      }),
    { message, reply, timeout: ANSWER_MS }
  );
}

/**
 * Frames the tool page `path` with `query` as a host tab does (embedded, under
 * the host bar) and waits until it listens. Call `installHost` once before.
 */
export async function openToolPage(
  page: Page,
  path: string,
  query: string,
  pageKeys = ''
): Promise<HostedTool> {
  const search = [query, 'embedded=true', 'hostbar=1', pageKeys].filter((s) => s !== '').join('&');
  const tool = await openInHost(page, `${path}?${search}`);
  await expect
    .poll(async () => (await messagesOfType(page, TOOL_READY)).length, { message: TOOL_READY })
    .toBeGreaterThan(0);
  return tool;
}

/** Logs what the tool shows. Throws the tool's sentence when it cannot. */
export async function captureRecord(
  page: Page,
  { title, target, maxBytes = MAX_RECORD_BYTES }: CaptureFields
): Promise<CapturedRecord> {
  const host = {
    format: 'canopy-screen-record',
    version: 1,
    kind: 'tool',
    origin: 'window',
    valueSource: 'live',
    target,
    capturedAt: new Date().toISOString(),
  } as const;
  const answer = await ask(page, 'canopy:tool-capture', 'canopy:tool-captured', {
    maxBytes: maxBytes - jsonBytes({ ...host, title }),
  });
  if (answer.error !== undefined) throw new Error(answer.error);
  const { tool, ...part } = answer.part as Omit<ToolRecord, keyof typeof host>;
  return {
    record: { ...host, ...part, tool: { ...tool, title } },
    image: answer.image as RecordImage,
  };
}

/** Opens the tool page `path` from a record, as the host opens and reloads such a tab. */
export async function openFromRecord(
  page: Page,
  path: string,
  { query = '', ...request }: RecordOpening
): Promise<{ tool: HostedTool; opened: OpenedReply }> {
  const tool = await openToolPage(page, path, query, 'fromrecord=1');
  const answer = await ask(page, 'canopy:tool-open', 'canopy:tool-opened', request);
  if (answer.error !== undefined) throw new Error(answer.error);
  const { linkable, query: full, live } = answer as unknown as OpenedReply;
  return { tool, opened: { linkable, query: full, live } };
}

/** Waits until the last query the tool reported satisfies `check` and returns it. */
export async function reportedQuery(
  page: Page,
  check: (params: URLSearchParams) => boolean,
  message = 'a matching report of the query'
): Promise<string> {
  const last = async () => (await messagesOfType(page, TOOL_QUERY)).at(-1)?.query as string;
  await expect
    .poll(
      async () => {
        const query = await last();
        return query !== undefined && check(new URLSearchParams(query)) ? true : query;
      },
      { message }
    )
    .toBe(true);
  return last();
}
