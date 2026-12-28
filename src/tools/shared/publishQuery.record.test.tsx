// @vitest-environment jsdom
// The publisher on a page opened from a record: the opening query is reported
// too, every message says whether the view is live, and the page can tell what
// a reload will lose.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { NO_SHED } from '../../annotations/host/shedStore';
import { reloadLoss, STATE_OUT_DEBOUNCE_MS, usePublishedQuery } from './publishQuery';

function Tool({ query, live }: { query: string; live?: boolean }) {
  usePublishedQuery(query, NO_SHED, undefined, live);
  return null;
}

let post: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, '', '/?embedded=true&fromrecord=1');
  post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function settle() {
  act(() => {
    vi.advanceTimersByTime(STATE_OUT_DEBOUNCE_MS);
  });
}

const posted = () => post.mock.calls.map((call: unknown[]) => call[0]);
const message = (query: string, live: boolean) => ({ type: 'canopy:trace-query', query, live });

describe('usePublishedQuery on a page opened from a record', () => {
  it('reports nothing before the record is shown, then the opening query once', () => {
    const { rerender } = render(<Tool query="" />);
    settle();
    expect(post).not.toHaveBeenCalled();
    rerender(<Tool query="pv=A" live={true} />);
    settle();
    settle();
    expect(posted()).toEqual([message('pv=A', true)]);
    expect(window.location.search).toBe('?embedded=true&fromrecord=1&pv=A');
  });

  it('reports the opening query of a page that starts with its record', () => {
    render(<Tool query="stats=0" live={false} />);
    settle();
    expect(posted()).toEqual([message('stats=0', false)]);
    expect(window.location.search).toBe('?embedded=true&fromrecord=1&stats=0');
  });

  it('reports a change of the query and a change of live, each once', () => {
    const { rerender } = render(<Tool query="a=1" live={false} />);
    settle();
    rerender(<Tool query="a=2" live={false} />);
    settle();
    rerender(<Tool query="a=2" live={true} />);
    settle();
    rerender(<Tool query="a=2" live={true} />);
    settle();
    expect(posted()).toEqual([message('a=1', false), message('a=2', false), message('a=2', true)]);
  });
});

describe('reloadLoss', () => {
  const report = (lost: string[]) => ({ query: '', live: true, linkable: false, lost });

  it('is one sentence with every part, or nothing', () => {
    expect(reloadLoss(report([]))).toBeNull();
    expect(reloadLoss(report(['the labels']))).toBe('Lost when this tab reloads: the labels.');
    expect(reloadLoss(report(['the labels', '2 drawings', '1 live curve']))).toBe(
      'Lost when this tab reloads: the labels, 2 drawings and 1 live curve.'
    );
  });
});
