// Waveform field schemas; the layout is listed in ./index.ts.
//
// The Annotations section over `state.drawings`, from the generic workbench
// pieces and the pieces Correlation shares (../../shared/drawingOutline.ts).
// Every write goes through `ctx.update`, so the app's writer runs `apply` and
// records drawing history (undoable). The section header's eye is the plot's
// Hide all (`ui.drawingsHidden`).

import { WAVEFORM_CATALOG } from '../../../annotations/catalog';
import type { AxisRef } from '../../../annotations/catalog/types';
import type { DrawingAccess } from '../../../annotations/host/workbench';
import type { SectionSchema, ToolContext } from '../../../workbench/types';
import {
  drawingsVisibleSection,
  patchListedDrawing,
  type DrawingsUiWriter,
} from '../../shared/drawingOutline';
import { waveformDrawingAxes } from '../drawings';
import { removeDrawing } from '../edit';
import type { WaveformState } from '../query';
import type {
  WaveformSchemaModel,
  WaveformSchemaOptions,
  WaveformUi,
  WaveformUiWriter,
} from './common';

type S = WaveformState;

/** Waveform's drawing axes with one unit: the left y axis alone. */
export const WAVEFORM_DRAWING_AXES: readonly AxisRef[] = waveformDrawingAxes(null);

/**
 * How the generic drawing schema reaches Waveform's drawings: `state.drawings`.
 * The Axis field offers the plot's y axes, which follow the model's units.
 */
export const WAVEFORM_DRAWING_ACCESS: DrawingAccess<S, Partial<WaveformSchemaModel>> = {
  list: (state) => state.drawings,
  patch: patchListedDrawing,
  remove: (state, id) => removeDrawing(state, id, WAVEFORM_CATALOG),
  axes: (_state, _id, model) => waveformDrawingAxes(model?.waveform),
};

interface UiWithWriter {
  drawingsHidden?: boolean;
  setUi?: WaveformUiWriter;
}

/** The hide-all writer: the `ui` record's own writer, else `options.setUi`. */
export function drawingsUiWriter<M, U extends WaveformUi>(
  ctx: ToolContext<S, M, U>,
  options: WaveformSchemaOptions
): DrawingsUiWriter | undefined {
  return ((ctx.ui as UiWithWriter | undefined)?.setUi ?? options.setUi) as
    DrawingsUiWriter | undefined;
}

/** The Annotations section; its eye writes through {@link drawingsUiWriter}. */
export function drawingsSectionSchema<M, U extends WaveformUi>(
  options: WaveformSchemaOptions
): SectionSchema<S, M, U> {
  return drawingsVisibleSection<S, M, U>((ctx: ToolContext<S, M, U>) =>
    drawingsUiWriter(ctx, options)
  );
}
