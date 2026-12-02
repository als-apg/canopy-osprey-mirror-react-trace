// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { SideLegend, type SideLegendRow, type SideLegendTheme } from './SideLegend';
import {
  SIDE_LEGEND_ONE_LINE_MIN,
  SIDE_LEGEND_STACK_BELOW,
  SIDE_LEGEND_WIDTH,
  sideLegendOneLine,
  sideLegendStacks,
} from './sideLegendLayout';

const THEME: SideLegendTheme = {
  text: 'rgb(10, 10, 10)',
  muted: 'rgb(90, 90, 90)',
  line: 'rgb(200, 200, 200)',
  background: 'rgb(255, 255, 255)',
};

const ROWS: SideLegendRow[] = [
  {
    id: 't1',
    name: 'SR:DCCT',
    color: 'rgb(51, 177, 255)',
    value: '499.8 mA',
    range: '480 … 502',
    description: 'Beam current',
  },
  { id: 't2', name: 'BR:Charge', color: 'rgb(250, 77, 86)', range: 'auto' },
];

function mount(props: Partial<Parameters<typeof SideLegend>[0]> = {}) {
  const onFocus = vi.fn();
  const { container } = render(
    <SideLegend rows={ROWS} theme={THEME} onFocus={onFocus} {...props} />
  );
  const row = (id: string) => container.querySelector(`[data-legend-row="${id}"]`) as HTMLElement;
  const cell = (id: string, name: string) =>
    row(id).querySelector(`[data-legend-${name}]`) as HTMLElement | null;
  const button = (id: string) => row(id).querySelector('button') as HTMLButtonElement;
  const root = container.querySelector('[data-side-legend]') as HTMLElement;
  return { container, onFocus, row, cell, button, root };
}

afterEach(cleanup);

describe('SideLegend', () => {
  it('renders a row per curve: swatch, name, value, range and description', () => {
    const { container, cell, button } = mount();
    expect(container.querySelectorAll('[data-legend-row]')).toHaveLength(2);
    expect(button('t1').textContent).toBe('SR:DCCT');
    expect(cell('t1', 'value')?.textContent).toBe('499.8 mA');
    expect(cell('t1', 'range')?.textContent).toBe('480 … 502');
    expect(cell('t1', 'description')?.textContent).toBe('Beam current');
    expect(cell('t1', 'swatch')?.style.background).toBe('rgb(51, 177, 255)');
  });

  it('states its own line height, taller than the font, and no name overrides it', () => {
    const { root, button } = mount();
    // A name clips its overflow; a line of the font size alone would cut the
    // underscores of a PV name.
    expect(root.style.lineHeight).toMatch(/px$/);
    expect(parseFloat(root.style.lineHeight)).toBeGreaterThanOrEqual(
      parseFloat(root.style.fontSize) * 1.3
    );
    // `font: inherit` on the button covers its line height.
    expect(button('t1').style.lineHeight).toBe('inherit');
  });

  it('leaves the value empty and prints no description where a curve has none', () => {
    const { cell, button } = mount();
    expect(button('t2').textContent).toBe('BR:Charge');
    expect(cell('t2', 'value')?.textContent).toBe('');
    expect(cell('t2', 'range')?.textContent).toBe('auto');
    expect(cell('t2', 'description')).toBeNull();
  });

  it('keeps rows in the order given', () => {
    const { container } = mount({ rows: [ROWS[1], ROWS[0]] });
    const ids = [...container.querySelectorAll<HTMLElement>('[data-legend-row]')].map(
      (r) => r.dataset.legendRow
    );
    expect(ids).toEqual(['t2', 't1']);
  });

  it('a click on a row puts its curve in focus', () => {
    const { onFocus, row, cell } = mount();
    fireEvent.click(row('t2'));
    expect(onFocus).toHaveBeenLastCalledWith('t2');
    // Anywhere in the row, not only on the name.
    fireEvent.click(cell('t1', 'range')!);
    expect(onFocus).toHaveBeenLastCalledWith('t1');
    expect(onFocus).toHaveBeenCalledTimes(2);
  });

  it.each([['Enter'], [' ']])('%j on a row’s name puts its curve in focus', (key) => {
    const { onFocus, button } = mount();
    button('t2').focus();
    expect(document.activeElement).toBe(button('t2'));
    // The key is handled here and cancelled (Space would scroll the table).
    expect(fireEvent.keyDown(button('t2'), { key })).toBe(false);
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenLastCalledWith('t2');
  });

  it('other keys do nothing', () => {
    const { onFocus, button } = mount();
    expect(fireEvent.keyDown(button('t1'), { key: 'Tab' })).toBe(true);
    fireEvent.keyDown(button('t1'), { key: 'a' });
    expect(onFocus).not.toHaveBeenCalled();
  });

  it('marks the row in focus, for the eye and for assistive technology', () => {
    const { row, button } = mount({ focusedId: 't2' });
    expect(row('t2').dataset.focused).toBe('true');
    expect(row('t1').dataset.focused).toBeUndefined();
    expect(button('t2').getAttribute('aria-pressed')).toBe('true');
    expect(button('t1').getAttribute('aria-pressed')).toBe('false');
  });

  it('hands a right-click on a row to the menu', () => {
    const onMenu = vi.fn();
    const { row, onFocus } = mount({ onMenu });
    fireEvent.contextMenu(row('t1'));
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenu.mock.calls[0][0]).toBe('t1');
    expect(onFocus).not.toHaveBeenCalled();
  });

  it('is a fixed-width table beside the plot', () => {
    const { root, container } = mount();
    expect(root.dataset.sideLegend).toBe('beside');
    expect(root.style.width).toBe(`${SIDE_LEGEND_WIDTH}px`);
    expect(root.style.flex).toBe('0 0 auto');
    expect(root.style.overflowX).toBe('hidden');
    expect((container.querySelector('table') as HTMLElement).style.tableLayout).toBe('fixed');
  });

  it('gives the name a line of its own, cut with its full text in the title', () => {
    const name = 'BTS To SR Injection Efficiency';
    const { button, cell } = mount({ rows: [{ ...ROWS[0], name }] });
    expect(button('t1').title).toBe(name);
    expect(button('t1').style.display).toBe('block');
    expect(button('t1').style.overflow).toBe('hidden');
    expect(button('t1').style.textOverflow).toBe('ellipsis');
    // The value, the range and the description are on the line under it.
    const details = button('t1').nextElementSibling as HTMLElement;
    expect(details.dataset.legendDetails).toBe('');
    for (const part of ['description', 'value', 'range']) {
      expect(cell('t1', part)?.parentElement).toBe(details);
    }
    expect(details.contains(button('t1'))).toBe(false);
  });

  it('never cuts the value with its unit, or the range', () => {
    const { cell, row } = mount();
    for (const part of ['value', 'range']) {
      const style = cell('t1', part)!.style;
      expect(style.whiteSpace).toBe('nowrap');
      expect(style.overflow).toBe('');
      expect(style.textOverflow).toBe('');
      // It keeps its own width whatever else is on the line.
      expect(style.flex).toBe('0 0 auto');
    }
    // Should the two ever outgrow the line, the line wraps.
    const details = row('t1').querySelector('[data-legend-details]') as HTMLElement;
    expect(details.style.flexWrap).toBe('wrap');
  });

  it('cuts a description to the room the value and the range leave', () => {
    const { cell } = mount();
    const description = cell('t1', 'description')!;
    expect(description.title).toBe('Beam current');
    expect(description.style.minWidth).toBe('0px');
    expect(description.style.overflow).toBe('hidden');
    expect(description.style.textOverflow).toBe('ellipsis');
  });

  it('takes the panel’s width when stacked below the plot', () => {
    const { root } = mount({ stacked: true });
    expect(root.dataset.sideLegend).toBe('below');
    expect(root.style.width).toBe('100%');
    // Two lines unless it is told one fits.
    expect(root.dataset.legendLines).toBe('2');
  });

  it('keeps two lines beside the plot even when asked for one', () => {
    const { root, button } = mount({ oneLine: true });
    expect(root.dataset.legendLines).toBe('2');
    expect((button('t1').nextElementSibling as HTMLElement).dataset.legendDetails).toBe('');
  });

  describe('stacked on one line', () => {
    const mountOne = (rows: SideLegendRow[] = ROWS) =>
      mount({ rows, stacked: true, oneLine: true });
    const cells = (row: HTMLElement) => [...row.children] as HTMLElement[];

    it('puts swatch, name, description, value and range in cells of one row', () => {
      const { root, row, cell, button, container } = mountOne();
      expect(root.dataset.legendLines).toBe('1');
      expect(container.querySelector('[data-legend-details]')).toBeNull();
      const [swatch, name, description, value, range] = cells(row('t1'));
      expect(cells(row('t1'))).toHaveLength(5);
      expect(swatch.contains(cell('t1', 'swatch'))).toBe(true);
      expect(name.contains(button('t1'))).toBe(true);
      expect(description.contains(cell('t1', 'description'))).toBe(true);
      expect(value.contains(cell('t1', 'value'))).toBe(true);
      expect(range.contains(cell('t1', 'range'))).toBe(true);
      // A row without a description keeps the column, empty, so the value and
      // the range line up with the rows above.
      expect(cells(row('t2'))).toHaveLength(5);
      expect(cell('t2', 'description')).toBeNull();
      expect(cell('t2', 'range')?.textContent).toBe('auto');
    });

    it('lays the table out by its texts, so value and range are columns as wide as their widest', () => {
      const { container, row } = mountOne();
      expect((container.querySelector('table') as HTMLElement).style.tableLayout).toBe('auto');
      const [, name, description, value] = cells(row('t1'));
      // Name and description share what is left; their text never widens the table.
      expect(name.style.maxWidth).toBe('0px');
      expect(description.style.maxWidth).toBe('0px');
      expect(value.style.textAlign).toBe('right');
    });

    it('never cuts the value or the range, and cuts the name and description', () => {
      const { cell, button } = mountOne();
      for (const part of ['value', 'range']) {
        const style = cell('t1', part)!.style;
        expect(style.whiteSpace).toBe('nowrap');
        expect(style.overflow).toBe('');
      }
      for (const text of [button('t1'), cell('t1', 'description')!]) {
        expect(text.style.overflow).toBe('hidden');
        expect(text.style.textOverflow).toBe('ellipsis');
        expect(text.title).toBe(text.textContent);
      }
    });

    it('has no description column when no row has a description', () => {
      const { row } = mountOne([ROWS[1], { ...ROWS[0], id: 't3', description: undefined }]);
      expect(cells(row('t2'))).toHaveLength(4);
      expect(cells(row('t3'))).toHaveLength(4);
      expect(cells(row('t3'))[1].style.width).toBe('100%');
    });

    it('a click anywhere in the row puts its curve in focus', () => {
      const { onFocus, cell } = mountOne();
      fireEvent.click(cell('t1', 'range')!);
      expect(onFocus).toHaveBeenLastCalledWith('t1');
    });
  });
});

describe('sideLegendStacks', () => {
  it('stacks under 720 px, and not at 720 px or wider', () => {
    expect(SIDE_LEGEND_STACK_BELOW).toBe(720);
    expect(sideLegendStacks(590)).toBe(true);
    expect(sideLegendStacks(719)).toBe(true);
    expect(sideLegendStacks(720)).toBe(false);
    expect(sideLegendStacks(1200)).toBe(false);
  });

  it('keeps the table beside a panel not measured yet', () => {
    expect(sideLegendStacks(0)).toBe(false);
  });
});

describe('sideLegendOneLine', () => {
  it('gives a stacked table one line from 480 px', () => {
    expect(SIDE_LEGEND_ONE_LINE_MIN).toBe(480);
    expect(sideLegendOneLine(479)).toBe(false);
    expect(sideLegendOneLine(480)).toBe(true);
    expect(sideLegendOneLine(590)).toBe(true);
    expect(sideLegendOneLine(719)).toBe(true);
  });

  it('keeps two lines in a narrow stacked panel, beside the plot and before a measurement', () => {
    expect(sideLegendOneLine(280)).toBe(false);
    expect(sideLegendOneLine(720)).toBe(false);
    expect(sideLegendOneLine(1200)).toBe(false);
    expect(sideLegendOneLine(0)).toBe(false);
  });
});
