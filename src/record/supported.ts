// The tools that capture their view for a record and open one again, each with
// the settings versions it opens. The one place that says so: the build writes
// this table beside the pages (vite.config.ts), where the host reads it, and
// `supportedTool` holds the running tool to it.
//
// vite.config.ts loads this file, so it imports nothing but types, and only
// from a file without the DOM.

import type { ToolRecordTool } from './types';

type ToolId = ToolRecordTool['id'];

interface Supported {
  settingsVersions: readonly number[];
}

export const SUPPORTED_RECORDS: Readonly<Partial<Record<ToolId, Supported>>> = {
  waveform: { settingsVersions: [1] },
  trace: { settingsVersions: [1] },
  correlation: { settingsVersions: [1] },
};

/** The table's file in the build output, beside the pages. */
export const TOOL_RECORDS_FILE = 'tool-records.json';

/** What the build writes into it. */
export function toolRecordsText(): string {
  return `${JSON.stringify(SUPPORTED_RECORDS)}\n`;
}

/** Each tool as its page's title names it, for the operator. */
const NAMES: Readonly<Record<ToolId, string>> = {
  trace: 'Trace',
  correlation: 'Correlation',
  waveform: 'Waveform',
};

/** A `RecordTool` (messages.ts, which vite.config.ts cannot load). */
interface Answers<CaptureRequest, Captured, OpenRequest, Opened> {
  capture(request: CaptureRequest): Captured;
  open(request: OpenRequest): Opened;
}

/**
 * `tool` as the page with `id` registers it: it answers only what the table
 * says. Both requests fail for a tool that is not in it, and opening fails for
 * a view of this tool with settings of another version.
 */
export function supportedTool<
  CaptureRequest,
  Captured,
  OpenRequest extends { record: object },
  Opened,
>(
  id: ToolId,
  tool: Answers<CaptureRequest, Captured, OpenRequest, Opened>
): Answers<CaptureRequest, Captured, OpenRequest, Opened> {
  const supported = SUPPORTED_RECORDS[id];
  return {
    capture(request) {
      if (supported === undefined) throw new Error('This tool cannot capture its view.');
      return tool.capture(request);
    },
    open(request) {
      if (supported === undefined) throw new Error('This tool cannot open a recorded view.');
      const { settingsVersions } = supported;
      const { tool: recorded } = request.record as { tool?: Partial<ToolRecordTool> | null };
      // A record of something else is for the tool to refuse.
      if (recorded?.id === id && !settingsVersions.some((v) => v === recorded.settingsVersion)) {
        throw new Error(
          `This ${NAMES[id]} view was recorded with settings of version ` +
            `${recorded.settingsVersion}; ` +
            `this tool opens version ${settingsVersions.join(', ')}.`
        );
      }
      return tool.open(request);
    },
  };
}
