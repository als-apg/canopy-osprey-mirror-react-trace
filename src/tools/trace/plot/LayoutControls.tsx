// The plot's layout switches, beside the time-range chips at every plot
// mount (tab bar, grid cell, fullscreen header, detached title bar):
//
//   Rulers  All axes / Focused curve   (the plot's `rulers`)
//   Legend  Bottom / Side / Off        (the plot's legend placement)
//
// Each is one icon chip that opens a plain Carbon `Menu` under it, the
// current choice marked, as the plot's right-click menus are built
// (menus.tsx): focus, keyboard navigation, Esc, outside-click and
// close-on-select come from Carbon. Two chips keep the toolbar narrow enough
// for a 590 px panel, where the tab bar gives the tabs' room to its controls.
//
// A pick goes through `onLayout`, which TraceApp runs through the same
// `withPlotLayout` write as the Properties fields, so the fields, the `plot=`
// query and saved views read one value. Without a writer the chips are
// disabled.
//
// The root stops native pointerdown/mousedown propagation, as the range
// chips do, so a press on a chip in a grid cell never starts a plot gesture.
//
// No colour/font literals here.
import { useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Menu, MenuItemSelectable } from '@carbon/react';
import { Legend, Ruler } from '@carbon/icons-react';
import { stopPressPropagation } from '../../../plot/geometry';
import {
  LEGEND_LABEL,
  LEGEND_PLACEMENTS,
  RULER_LABEL,
  RULER_MODES,
  type PlotLayout,
} from '../plotView';
import { chipStyle } from './RangeControls';

export interface LayoutControlsProps {
  /** The layout the plot shows. */
  layout: PlotLayout;
  /** Writes a pick; absent disables the chips. */
  onLayout?: (patch: Partial<PlotLayout>) => void;
}

type Setting = keyof PlotLayout;

interface SettingSpec {
  label: string;
  icon: ComponentType<{ size?: number }>;
  choices: readonly { value: string; label: string }[];
}

const SETTINGS: Readonly<Record<Setting, SettingSpec>> = {
  rulers: {
    label: 'Rulers',
    icon: Ruler,
    choices: RULER_MODES.map((value) => ({ value, label: RULER_LABEL[value] })),
  },
  legend: {
    label: 'Legend',
    icon: Legend,
    choices: LEGEND_PLACEMENTS.map((value) => ({ value, label: LEGEND_LABEL[value] })),
  },
};

const ORDER: readonly Setting[] = ['rulers', 'legend'];

/** An open menu: which setting, and where it opens (portal target, viewport point). */
interface OpenMenu {
  setting: Setting;
  target: Element;
  x: number;
  y: number;
}

/** The text a chip names its setting by: `Rulers: All axes`. */
function current(setting: Setting, layout: PlotLayout): string {
  const value = layout[setting];
  const choice = SETTINGS[setting].choices.find((c) => c.value === value);
  return `${SETTINGS[setting].label}: ${choice?.label ?? value}`;
}

/** One plot's toolbar: the range chips, then the layout switches, on one row. */
export function PlotToolbar({ children }: { children: ReactNode }) {
  return (
    <div data-plot-toolbar="" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      {children}
    </div>
  );
}

export function LayoutControls({ layout, onLayout }: LayoutControlsProps) {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  // A press on the open menu's own chip closes the menu (Carbon's outside
  // click) before the chip's click arrives, and that click must not reopen
  // it. The press is seen in the capture phase, ahead of Carbon, so it still
  // knows the menu was open.
  const pressedOpen = useRef<Setting | null>(null);
  const pick = (setting: Setting, value: string) => {
    if (layout[setting] === value) return;
    onLayout?.({ [setting]: value } as Partial<PlotLayout>);
  };
  const menu = open ? SETTINGS[open.setting] : null;
  return (
    <div
      ref={stopPressPropagation}
      data-layout-controls=""
      role="group"
      aria-label="Plot layout"
      style={{ display: 'flex', alignItems: 'center', gap: 2 }}
    >
      {ORDER.map((setting) => {
        const spec = SETTINGS[setting];
        const Icon = spec.icon;
        const isOpen = open?.setting === setting;
        const disabled = onLayout === undefined;
        return (
          <button
            key={setting}
            type="button"
            data-layout-chip={setting}
            data-layout-value={layout[setting]}
            aria-label={spec.label}
            aria-haspopup="menu"
            aria-expanded={isOpen}
            title={current(setting, layout)}
            disabled={disabled}
            style={{
              ...chipStyle(isOpen, disabled),
              display: 'flex',
              alignItems: 'center',
              padding: '2px 4px',
            }}
            onPointerDownCapture={() => {
              pressedOpen.current = isOpen ? setting : null;
            }}
            onClick={(e) => {
              const wasOpen = isOpen || pressedOpen.current === setting;
              pressedOpen.current = null;
              if (wasOpen) return setOpen(null);
              const r = e.currentTarget.getBoundingClientRect();
              setOpen({
                setting,
                target: e.currentTarget.ownerDocument.body,
                x: r.left,
                y: r.bottom,
              });
            }}
          >
            <Icon size={16} />
          </button>
        );
      })}
      {open && menu && (
        <Menu
          label={menu.label}
          open
          target={open.target}
          x={open.x}
          y={open.y}
          size="sm"
          onClose={() => setOpen(null)}
          data-plot-menu={`layout-${open.setting}`}
        >
          {menu.choices.map((c) => (
            <MenuItemSelectable
              key={c.value}
              label={c.label}
              selected={layout[open.setting] === c.value}
              onChange={() => pick(open.setting, c.value)}
            />
          ))}
        </Menu>
      )}
    </div>
  );
}
