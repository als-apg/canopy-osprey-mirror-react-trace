// @vitest-environment jsdom
//
// LayoutControls: the Rulers and Legend chips each open a Carbon menu of
// their setting's choices with the current one marked; a pick writes that
// setting alone through onLayout and closes the menu, re-picking the current
// choice writes nothing, Esc closes without writing, and without a writer
// the chips are disabled. A chip names its setting and value in its title.
// A second click on a chip closes its menu, also when the press has already
// closed it, and a click right after a pick opens it again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, within } from '@testing-library/react';
import { fireEvent } from '@testing-library/dom';
import type { PlotLayout } from '../plotView';
import { LayoutControls } from './LayoutControls';

afterEach(cleanup);

const DEFAULT: PlotLayout = { rulers: 'all', legend: 'bottom' };

function setup(layout: PlotLayout = DEFAULT, wired = true) {
  const onLayout = vi.fn<(patch: Partial<PlotLayout>) => void>();
  const view = render(<LayoutControls layout={layout} onLayout={wired ? onLayout : undefined} />);
  const chip = (setting: keyof PlotLayout) =>
    view.container.querySelector(`[data-layout-chip="${setting}"]`) as HTMLButtonElement;
  return { onLayout, view, chip };
}

const menuOf = (setting: keyof PlotLayout) =>
  document.body.querySelector(`[data-plot-menu="layout-${setting}"]`) as HTMLElement | null;

/** The menu's items: label and whether it is marked. */
function items(menu: HTMLElement): [string, boolean][] {
  return Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]')).map((el) => [
    (el.textContent ?? '').trim(),
    el.getAttribute('aria-checked') === 'true',
  ]);
}

function pick(menu: HTMLElement, label: string): void {
  act(() => {
    fireEvent.click(within(menu).getByText(label).closest('li') as HTMLLIElement);
  });
}

describe('LayoutControls', () => {
  it('names each setting and its value', () => {
    const { chip } = setup({ rulers: 'focus', legend: 'side' });
    expect(chip('rulers').getAttribute('aria-label')).toBe('Rulers');
    expect(chip('rulers').title).toBe('Rulers: Focused curve');
    expect(chip('legend').getAttribute('aria-label')).toBe('Legend');
    expect(chip('legend').title).toBe('Legend: Side');
    expect(chip('legend').getAttribute('aria-haspopup')).toBe('menu');
  });

  it('Rulers lists both modes, the current one marked, and a pick writes rulers alone', () => {
    const { chip, onLayout } = setup();
    expect(menuOf('rulers')).toBeNull();
    fireEvent.click(chip('rulers'));
    expect(chip('rulers').getAttribute('aria-expanded')).toBe('true');
    const menu = menuOf('rulers')!;
    expect(items(menu)).toEqual([
      ['All axes', true],
      ['Focused curve', false],
    ]);
    pick(menu, 'Focused curve');
    expect(onLayout.mock.calls).toEqual([[{ rulers: 'focus' }]]);
    expect(menuOf('rulers')).toBeNull();
  });

  it('Legend lists the three placements, the current one marked, and a pick writes legend alone', () => {
    const { chip, onLayout } = setup({ rulers: 'focus', legend: 'side' });
    fireEvent.click(chip('legend'));
    const menu = menuOf('legend')!;
    expect(items(menu)).toEqual([
      ['Bottom', false],
      ['Side', true],
      ['Off', false],
    ]);
    pick(menu, 'Off');
    expect(onLayout.mock.calls).toEqual([[{ legend: 'off' }]]);
  });

  it('re-picking the current choice writes nothing', () => {
    const { chip, onLayout } = setup();
    fireEvent.click(chip('legend'));
    pick(menuOf('legend')!, 'Bottom');
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('Esc closes without writing', () => {
    const { chip, onLayout } = setup();
    fireEvent.click(chip('rulers'));
    const menu = menuOf('rulers')!;
    act(() => {
      fireEvent.keyDown(menu, { key: 'Escape' });
    });
    expect(menuOf('rulers')).toBeNull();
    expect(onLayout).not.toHaveBeenCalled();
  });

  it('a second click on the chip closes its menu', () => {
    const { chip } = setup();
    fireEvent.click(chip('legend'));
    expect(menuOf('legend')).not.toBeNull();
    fireEvent.click(chip('legend'));
    expect(menuOf('legend')).toBeNull();
  });

  it('the press that closes the open menu (Carbon, before the click) does not reopen it', () => {
    const { chip } = setup();
    fireEvent.click(chip('legend'));
    const menu = menuOf('legend')!;
    // The press lands on the chip, then the menu closes as Carbon closes it
    // on an outside press, then the click arrives.
    fireEvent.pointerDown(chip('legend'));
    act(() => {
      fireEvent.keyDown(menu, { key: 'Escape' });
    });
    expect(menuOf('legend')).toBeNull();
    fireEvent.click(chip('legend'));
    expect(menuOf('legend')).toBeNull();
    // The next click opens it again.
    fireEvent.pointerDown(chip('legend'));
    fireEvent.click(chip('legend'));
    expect(menuOf('legend')).not.toBeNull();
  });

  it('right after a pick, a click on the same chip opens its menu', () => {
    const { chip, onLayout } = setup();
    fireEvent.click(chip('legend'));
    pick(menuOf('legend')!, 'Side');
    fireEvent.pointerDown(chip('legend'));
    fireEvent.click(chip('legend'));
    expect(menuOf('legend')).not.toBeNull();
    expect(onLayout).toHaveBeenCalledTimes(1);
  });

  it('without a writer the chips are disabled', () => {
    const { chip } = setup(DEFAULT, false);
    expect(chip('rulers').disabled).toBe(true);
    expect(chip('legend').disabled).toBe(true);
  });
});
