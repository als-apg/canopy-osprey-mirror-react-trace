import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TOOL_RECORDS_FILE as WRITTEN_FILE, toolRecordsText } from '../src/record/supported';
import {
  FORBIDDEN,
  facesWithoutSwap,
  findFontFaces,
  findHits,
  findWoffFiles,
  siteConfigProblem,
  TOOL_RECORDS_FILE,
  toolRecordsProblem,
} from './check-dist.mjs';

describe('FORBIDDEN', () => {
  it('lists the IBM and Google font hosts', () => {
    expect(FORBIDDEN).toEqual(['s81c.com', 'fonts.googleapis', 'fonts.gstatic']);
  });
});

describe('findHits', () => {
  it('flags a Google Fonts stylesheet URL', () => {
    const css = '@import url("https://fonts.googleapis.com/css2?family=IBM+Plex+Sans");';
    expect(findHits(css)).toEqual(['fonts.googleapis']);
  });

  it('flags a Google Fonts file URL', () => {
    const css = '@font-face{src:url(https://fonts.gstatic.com/s/ibmplexsans/v19/a.woff2)}';
    expect(findHits(css)).toEqual(['fonts.gstatic']);
  });

  it('flags the IBM font CDN', () => {
    const css =
      '@font-face{font-family:"IBM Plex Sans";src:url(https://1.www.s81c.com/common/carbon/plex/fonts/IBM-Plex-Sans/a.woff2)}';
    expect(findHits(css)).toEqual(['s81c.com']);
  });

  it('reports every host found in one text', () => {
    expect(findHits('fonts.gstatic.com s81c.com')).toEqual(['s81c.com', 'fonts.gstatic']);
  });

  it('returns nothing for a self-hosted font rule', () => {
    const css = '@font-face{font-family:"IBM Plex Sans";src:url(./assets/ibm-plex-sans.woff2)}';
    expect(findHits(css)).toEqual([]);
  });

  it('returns nothing for an empty string', () => {
    expect(findHits('')).toEqual([]);
  });
});

// Minified the way vite emits it: no spaces, no trailing semicolon.
const SWAP_FACE =
  '@font-face{font-display:swap;font-family:IBM Plex Sans;font-style:normal;font-weight:400;src:url(./assets/IBMPlexSans-Regular-Latin1.woff2) format("woff2")}';
const AUTO_FACE =
  '@font-face{font-family:IBM Plex Sans;font-style:normal;font-weight:400;src:url(./assets/IBMPlexSans-Regular-Latin1.woff2) format("woff2")}';

describe('findFontFaces', () => {
  it('returns every @font-face block in minified CSS', () => {
    expect(findFontFaces(`.a{color:red}${SWAP_FACE}${AUTO_FACE}.b{margin:0}`)).toEqual([
      SWAP_FACE,
      AUTO_FACE,
    ]);
  });

  it('returns nothing for CSS without fonts', () => {
    expect(findFontFaces('.a{color:red}')).toEqual([]);
  });
});

describe('facesWithoutSwap', () => {
  it('flags a face that leaves font-display unset', () => {
    expect(facesWithoutSwap(AUTO_FACE)).toEqual([AUTO_FACE]);
  });

  it('flags a face that blocks text with font-display: block', () => {
    const blocking = SWAP_FACE.replace('font-display:swap', 'font-display:block');
    expect(facesWithoutSwap(blocking)).toEqual([blocking]);
  });

  it('accepts a face with font-display: swap, minified or not', () => {
    expect(facesWithoutSwap(SWAP_FACE)).toEqual([]);
    expect(facesWithoutSwap(SWAP_FACE.replace('font-display:swap', 'font-display: swap'))).toEqual(
      []
    );
  });
});

describe('findWoffFiles', () => {
  it('flags .woff fonts and keeps .woff2', () => {
    expect(
      findWoffFiles([
        'assets/IBMPlexSans-Regular-Latin1.woff2',
        'assets/IBMPlexSans-Regular.woff',
        'assets/IBMPlexMono-Italic.WOFF',
        'assets/index.css',
      ])
    ).toEqual(['assets/IBMPlexSans-Regular.woff', 'assets/IBMPlexMono-Italic.WOFF']);
  });

  it('returns nothing for a woff2-only build', () => {
    expect(findWoffFiles(['index.html', 'assets/IBMPlexSans-Light-Pi.woff2'])).toEqual([]);
  });
});

describe('siteConfigProblem', () => {
  it('accepts a JSON object, the neutral file included', () => {
    expect(siteConfigProblem('{ "version": 1 }')).toBeNull();
    expect(siteConfigProblem('{}')).toBeNull();
  });

  it('refuses text that is not JSON', () => {
    expect(siteConfigProblem('<!doctype html>')).toBe('is not valid JSON');
    expect(siteConfigProblem('{ "version": 1, }')).toBe('is not valid JSON');
  });

  it('refuses JSON that is not an object', () => {
    expect(siteConfigProblem('[]')).toBe('is not a JSON object');
    expect(siteConfigProblem('null')).toBe('is not a JSON object');
    expect(siteConfigProblem('1')).toBe('is not a JSON object');
  });
});

const PAGES = ['index.html', 'correlation.html', 'waveform.html'];

describe('toolRecordsProblem', () => {
  it('accepts what the build writes', () => {
    expect(toolRecordsProblem(toolRecordsText(), PAGES)).toBeNull();
    expect(TOOL_RECORDS_FILE).toBe(WRITTEN_FILE);
  });

  it('accepts every tool, several versions and an empty table', () => {
    const entry = { settingsVersions: [1, 2] };
    const text = JSON.stringify({ trace: entry, correlation: entry, waveform: entry });
    expect(toolRecordsProblem(text, PAGES)).toBeNull();
    expect(toolRecordsProblem('{}', PAGES)).toBeNull();
  });

  it('refuses text that is not a JSON object', () => {
    expect(toolRecordsProblem('<!doctype html>', PAGES)).toBe('is not valid JSON');
    expect(toolRecordsProblem('[]', PAGES)).toBe('is not a JSON object');
  });

  it.each([
    'null',
    '[1]',
    '{}',
    '{"settingsVersions":1}',
    '{"settingsVersions":[]}',
    '{"settingsVersions":["1"]}',
    '{"settingsVersions":[true]}',
    '{"settingsVersions":[1.5]}',
    '{"settingsVersions":[0]}',
    '{"settingsVersions":[1,null]}',
    '{"settingsVersions":[1],"more":1}',
  ])('refuses the entry %s', (entry) => {
    expect(toolRecordsProblem(`{"waveform":${entry}}`, PAGES)).toBe(
      'does not give waveform as {"settingsVersions": [<whole numbers from 1>]}'
    );
  });

  it('refuses a tool whose page is not in the build, and one it does not know', () => {
    const text = '{"waveform":{"settingsVersions":[1]}}';
    expect(toolRecordsProblem(text, ['index.html', 'docs/waveform.html'])).toBe(
      'lists waveform, but waveform.html is not in the build'
    );
    expect(toolRecordsProblem('{"constructor":{"settingsVersions":[1]}}', PAGES)).toBe(
      'lists an unknown tool: constructor'
    );
  });
});

describe('the check of a build', () => {
  let dist: string;

  beforeEach(() => {
    dist = mkdtempSync(join(tmpdir(), 'check-dist-'));
    for (const page of PAGES) writeFileSync(join(dist, page), '<!doctype html>');
    writeFileSync(join(dist, 'index.css'), SWAP_FACE);
    writeFileSync(join(dist, 'config.json'), '{}');
    writeFileSync(join(dist, TOOL_RECORDS_FILE), toolRecordsText());
  });

  afterEach(() => rmSync(dist, { recursive: true }));

  function check() {
    const script = fileURLToPath(new URL('./check-dist.mjs', import.meta.url));
    const { status, stderr } = spawnSync(process.execPath, [script, dist], { encoding: 'utf8' });
    return { status, stderr: stderr.trim() };
  }

  it('passes with the table of the tools that support records', () => {
    expect(check()).toEqual({ status: 0, stderr: '' });
  });

  it('fails without it', () => {
    rmSync(join(dist, TOOL_RECORDS_FILE));
    expect(check()).toEqual({
      status: 1,
      stderr: 'check-dist: tool-records.json is missing; vite.config.ts writes it',
    });
  });

  it('fails when it lists a tool whose page was not built', () => {
    rmSync(join(dist, 'waveform.html'));
    expect(check()).toEqual({
      status: 1,
      stderr: 'check-dist: tool-records.json lists waveform, but waveform.html is not in the build',
    });
  });
});
