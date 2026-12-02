// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import { SideLegend, type SideLegendRow, type SideLegendTheme } from './SideLegend';
import { SIDE_LEGEND_STACK_BELOW, SIDE_LEGEND_WIDTH, sideLegendStacks } from './sideLegendLayout';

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

  it('is a fixed-width table beside the plot whose cells never wrap', () => {
    const { root, container, cell } = mount();
    expect(root.dataset.sideLegend).toBe('beside');
    expect(root.style.width).toBe(`${SIDE_LEGEND_WIDTH}px`);
    expect(root.style.flex).toBe('0 0 auto');
    expect((container.querySelector('table') as HTMLElement).style.tableLayout).toBe('fixed');
    // A value of any length is cut, never wrapped: the table keeps its size.
    expect(cell('t1', 'value')?.style.whiteSpace).toBe('nowrap');
    expect(cell('t1', 'value')?.style.overflow).toBe('hidden');
  });

  it('takes the panel’s width when stacked below the plot', () => {
    const { root } = mount({ stacked: true });
    expect(root.dataset.sideLegend).toBe('below');
    expect(root.style.width).toBe('100%');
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
