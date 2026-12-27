---
icon: lucide/audio-waveform
---

# Waveform

Waveform draws array PVs live, one curve per PV, with the element index (or
another PV) on the X axis. It uses the shared
[properties panel](workbench.md).

## Lists

The panel's top block has three lists:

| List          | Holds                                 | Notes                                                                                         |
| ------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Signals**   | up to 8 waveform PVs                  | Drawn on the Y axis of their unit; **Axes › Y axis** sets Auto-scale, Min, Max and Log scale. |
| **Reference** | one PV, a snapshot, or a rolling mean | Drawn as a dashed line or a shaded band (_Draw as_, under the Reference's cards).             |
| **X axis PV** | one PV                                | Its values become the X axis. Its card's _Label_ titles the X axis.                           |

Only waveform PVs can be added. A scalar PV is refused at the add row.

To move a curve between lists, use its **Plot on** field or drag its card.
Moves never lose a PV. Moving into an occupied Reference or X axis PV swaps
the two PVs, and a snapshot reference is replaced. The only move that is
refused is one into a full Signals list ("Live is full (8/8)"). Styles
(Label, Color, Line, Width, Dash) belong to the PV, so a curve keeps them
when it moves between Signals and Reference.

**Two axes, one unit each.** The left Y axis takes the engineering unit of
the first PV, in order, that has one. The first PV with a different unit
opens a second Y axis on the right of the plot, which takes that unit, so you
can draw, for example, a B-dot signal in V beside its integral in V·s. Every
curve is drawn against the axis of its unit, and a curve without a unit is
drawn against the left axis. A PV in a third unit stays in its list but is
not drawn; its card names the units of both axes and tells you to open a new
Waveform tab for it.

The right axis has its own scale under **Axes › Right Y axis** (Auto-scale,
Min, Max and Log scale), shown while the plot has a second unit. While there
is one, each axis line and its labels take the colour of its curve when
exactly one curve is drawn against it, as in Trace's strip chart; only the
left axis draws grid lines. Dragging in the gutter beside an axis zooms or
pans that axis alone, and double-clicking it returns that axis to automatic.
A zoom box or a drag inside the plot acts on both axes. When the second unit
goes away, the right axis goes with it, and its scale is kept for when it
comes back.

## Snapshot → reference

**Snapshot → reference** in the actions bar copies the last drawn frame of
every visible live curve into the Reference list as a _snapshot_. It
happens at once, with one click and no dialog.

A snapshot is **session-only**. It is never written to the URL, a saved view
or the page state, so a reload or a shared link does not have it. To keep a
reference, use a Reference **PV** instead, or log the view: its record in the
logbook [holds the snapshot](#recorded-views).

The Reference list shows its **Source** under its cards, for example
"Snapshot 14:02:31 of 3 curves — this session only".

The button is disabled, with its reason, until some curve has data.

Right-click a curve's card or legend entry and choose **Take snapshot as
reference** for the same snapshot, or **Use as reference** to make that PV the
reference. Right-click the plot for **Use this shot as reference** and
**Freeze this shot** ([Right-click menus](workbench.md#right-click)).

## Rolling mean reference { #rolling-reference }

Turn on **Rolling mean** (under the Reference's cards)
and every live curve gets its own reference: the element-by-element **mean of
its frames over the last _Window_ seconds** (default 60 s, 1 s to 1 h). With
it comes a **σ per element** over the same frames, drawn as the **Spread
band** (±1σ by default; ±2σ, ±3σ or none) in the curve's color. The band is
the probability picture along the index: how far each element usually
strays. With Δ on, the live curve is drawn as its deviation from its rolling
mean and the band sits around zero, so an element outside the band is
deviating more than it has over the window.

- Turning Rolling mean on replaces any PV or snapshot reference, exactly as
  Snapshot → reference does; turning it off clears the reference.
- The reference row reads **collecting** until some curve's window holds two
  frames (a σ exists). Δ never waits for it: a curve subtracts its own mean as
  soon as it has a frame.
- The window keeps at most 600 frames per curve (fewer for long waveforms:
  32 MB per curve), thinning fast arrivals, so a 60 s window of a 10 Hz PV
  keeps every frame and a 1 kHz PV one in ten. It starts again when the PV
  reconnects or its length changes. Shortening the Window and lengthening it
  again keeps the frames in between.
- On a logarithmic Y axis the band is not drawn (its lower edge can be
  zero or negative); the rolling mean and Δ still are. With two axes this
  holds per axis: a curve on a linear axis keeps its band.
- Averaging (_Average_) does not feed the window: it is the raw frames.
- The rolling reference **is** written to the URL (`roll=60`) and to a saved
  view, with Δ (`delta=1`) and the band (`spread=2`), since a reload rebuilds
  it. Its history is not: a reopened page starts collecting again.

**Record a minute, then hold it.** Let the window fill, then click
**Snapshot → reference**: with a rolling reference in place the button
freezes the current rolling mean _and its σ_ into a snapshot ("Snapshot
14:02:31 of 3 curves of rolling 60 s"). The band stays, the reference stops
moving. Like any snapshot, it is session-only.

## Δ: subtract reference { #subtract-reference }

Turn on **Subtract reference** (under the Reference's cards) to draw
**live − reference** element by element instead of the raw curves. The field
appears once there is a reference.

- **Against a reference PV**: every live curve subtracts that PV's latest
  frame. Until the reference has sent a frame, no live curve is drawn, and the
  canvas reads "Δ needs a reference frame — waiting for …".
- **Against a snapshot**: each curve subtracts _its own_ entry in the
  snapshot. A curve that was not in the snapshot, or whose data restarted
  after the snapshot was taken (reconnect or length change), is not drawn and
  is marked **not in snapshot**.
- **Against a rolling mean**: each curve subtracts its own rolling mean; see
  [Rolling mean reference](#rolling-reference).
- A curve whose length differs from its reference frame is drawn as it is, not
  subtracted, and is marked **length mismatch**. The line above the canvas says
  so too.
- A curve whose unit differs from the reference PV's unit is not drawn either,
  because the difference would mean nothing, and is marked **unit mismatch**.
  A curve or a reference without a unit is subtracted as before.

Δ is written to the URL (`delta=1`) only together with a reference PV or a
rolling mean. Δ against a snapshot is session-only, like the snapshot.

## Persistence and averaging

Both are in the **Acquisition** section:

- **Persistence** (1–16; 1 = off) overlays the last N frames of each curve,
  older frames fading out. Curves drawn as bars show only the latest frame.
- **Average** (1–64; 1 = off) draws each element as the mean of the last N
  frames. Missing or non-numeric samples are skipped, not counted as zero.

Each curve keeps as many frames as the larger of the two settings. Its history
starts again when the PV reconnects, when its length changes, and when the
curve is hidden.

Under **More**:

- **Element range** draws only elements _first_ to _last_ (0-based,
  inclusive; leave a side empty for "to the end").
- **Decimation** caps the points drawn per curve (default 4096; 0 draws
  every point).
- **Update-rate cap** (1–10 Hz; 10 follows every update).

**Pause** in the actions bar freezes the drawing. Data keeps arriving in the
background and is drawn again when you resume.

## The X-axis PV rule

With a PV in **X axis PV**, the X axis can use that PV's values instead of
the element index (**Axes › X axis**, **Plot against**: _Element #_ or
_X axis PV_).

One rule decides whether the X axis PV can be used. A live curve is a
_candidate_ when it is connected, has data, has an accepted unit and, with Δ
on, has its reference's length. The X axis PV is **usable** when it is
connected, has data, is numeric and has the same length as at least one
candidate.

- **Usable**: candidates are drawn against the X axis PV's values. A curve of
  another length is hidden and marked **length mismatch**.
- **Not usable**: every curve is drawn against the element index, the X axis
  reads **Element**, and the X axis PV's card says why.

## Statistics

Turn on **Show statistics** (the **Statistics** section) and the shared
statistics panel docks under the chart, one row per drawn live curve. The
panel, the Metrics editor and the expression language are described on the
[Statistics](statistics.md) page. What Waveform computes over:

- the elements of the published frame inside the **element range**, after Δ
  when Δ is on, never over decimated data;
- `y` is the curve's values, in the unit of the axis the curve is drawn
  against, `i` the element index of each, `x` the X axis
  PV's value of each (the index without a usable X axis PV), `y1` … `y8` another
  live curve by list order, `n` the number of finite elements in range;
- `r` is the reference the curve subtracts (PV frame, snapshot entry or
  rolling mean), `s` its σ per element (a rolling mean, or a snapshot frozen
  from one) and `d = raw − r` the deviation, whether or not Δ is drawn;
  without a reference (or σ) a metric that uses them reads "–";
- the default columns are **n · mean · std · rms · p-p**; min, max, median,
  _peak at_ (`at(i, argmax(y))`), _trough at_, _dev rms_ (`rms(d)`), _dev
  max_ (`max(abs(d))`), _dev σ_ (`max(abs(d) / s)`, the largest deviation in
  units of σ) and _worst at_ (the element of that deviation) are in the list,
  off;
- strip charts tick once per published frame; **Show distribution** adds the
  density of each curve's values (see [Statistics](statistics.md)).

In the URL `stats=1` turns the panel on, `dist=1` the distribution block,
and repeated `m=` keys carry the metric list when it differs from the default.

## Curves from the host page { #host-curves }

A page that embeds Waveform can draw its own curves in it: a result it
computed, or a waveform no channel carries. A curve named `host:<id>` is a
_host curve_, where `<id>` is 1 to 64 letters, digits, `_`, `.` or `-`. You
use the name wherever a PV goes, in `pv`, `ref` or `xs`, and mix host curves
with PVs freely. The tool never asks the control system for a host curve. The
host posts its frames:

```js
frame.contentWindow.postMessage(
  {
    type: 'canopy:waveform-frames',
    frames: [
      { id: 'kicker', values: [0.1, 0.4, 0.2], unit: 'A' },
      { id: 't', values: [-2, 0, 2], unit: 'µs' },
    ],
  },
  location.origin
);
```

Each entry is one new frame of its curve, exactly as a new reading is of a
PV, so persistence, averaging, the rolling mean, Δ, statistics and export
treat a host curve like any other. `values` is a list of numbers or a numeric
typed array of at most 1,000,000 elements. `unit` is optional and stays until
an entry gives another; a host curve without one has no unit. A host curve
given as `xs` places the elements, for example on a time axis the host knows
and no channel carries; label the axis with `xl`.

The tool keeps the newest frame of each host curve, for up to 32 curves, so
the host need not wait for the tool to ask: answer `canopy:trace-ready` with
your newest frames and post each new one after that. Until its first frame
arrives a host curve's card reads **waiting for the host**. An entry that
does not fit (an id outside the pattern, values that are not all numbers, too
many elements) is dropped and the others in the message are drawn. The
message follows the rule of every host message: the tool takes it only when
the page is opened with `embedded=true` and the message comes from the
embedding page at the tool's own origin
([Embedding in a host](workbench.md#embedding)). On a page that is not
embedded a host curve stays waiting.

A host curve needs no live-data connection, so a page whose curves all come
from the host opens none and shows no connection message. The tool connects
when you add the first channel, in the properties panel or through the link,
and stays connected from then on.

## In a scrolling host page { #wheel-mod }

By default the mouse wheel over the plot zooms it, so a host page that stacks
several Waveform frames in a scrolling column cannot be scrolled while the
pointer is over a plot. The embedding page can change that by adding
`wheel=mod` to the frame's URL, next to `embedded=true`
([Embedding in a host](workbench.md#embedding)):

```html
<iframe src="waveform.html?embedded=true&side=0&wheel=mod&pv=..."></iframe>
```

With it, a plain wheel over the plot is left to the browser. It scrolls the
frame's own content when that can still scroll, and the host page after
that. To zoom, hold ++ctrl++ or ++cmd++ while you turn the wheel; the plot
then zooms as a pinch does, over the plot area or over one axis. A trackpad
pinch zooms as before. Shift or Alt with a plain wheel also go to the browser,
so in this mode the wheel never pans; drag an axis or the plot instead.
`wheel=mod` is a key of the embedding page, like `side=0`: the tool reads it
once when it loads and never writes it into the link it reports.

## What the canvas tells you

When nothing can be drawn, the canvas shows the first of these messages that
applies:

1. **Add a waveform PV**: the Signals list is empty.
2. **Δ needs a reference frame — waiting for …**: see [Δ](#subtract-reference).
3. **No curve can be drawn — see the Waveforms list**, with counts. Each row
   says why it is not drawn.
4. **waiting for data**.

A [recorded view](#recorded-views) whose curves hold no data reads **No
recorded curve has data** instead.

Above the canvas, one line reports the live-data connection while it is not
up (**Connecting to live data…**, **Live data connection lost —
reconnecting…**) and the X-axis PV when it cannot be used. The line is absent
while there is nothing to report, and on a page that has not connected yet.

## The legend and the plot's left edge { #plot-room }

Nothing is drawn over the curves or the axis labels, at any size of the page
or the tile:

- The drawing rail floats over the plot's left edge, and the Y axis starts to
  the right of it. In a short plot the rail takes two or more columns
  ([Drawing](drawing-tools.md#drawing)) and the axis moves right with it.
  Hide the rail (**Display → Drawing tools**, or `rail=0` in the link) and
  the plot gets that width back.
- The legend wraps onto as many rows as its entries need, and the plot starts
  below the last row. When the rows would take more than about a third of the
  plot's height, or one entry is wider than the plot, the legend shows one
  row with arrows to page through it.
- Each Y axis's unit stands above that axis, the right one's at the plot's
  right edge. A legend that reaches over either pushes the plot down by one
  more line, so they never overlap.
- With a right axis the plot ends early enough on the right for its labels,
  also when the tool is embedded in a narrow tile.

## Drawings

Waveform draws lines, boxes, notes and measurements like Trace; see
[Drawing in Correlation and Waveform](drawing-tools.md#other-plots). A
**Measure** card reads Δx and Δy, then, for each live curve shown, the
number of its elements whose x lies inside the measured span, their mean
(x̄) and σ; with more than one curve, each line starts with the curve's
name. It shows no Δ%. Right-click a drawing, or its card under
**Drawings**, to edit, lock or delete it.

With two Y axes every drawing belongs to one of them: a horizontal line marks
a value in that axis's unit, and a measurement's Δy is read in it. A new
drawing takes the axis of the curve the magnet snapped to, or else of the
curve nearest the pointer, or else the left axis. You can move a drawing to
the other axis with its card's **Axis** field. Each curve's line in a
**Measure** card reads x̄ and σ in the unit of its own axis. A drawing made
before the plot had a right axis stays on the left one. A drawing on the right
axis is hidden, with the reason **no right axis**, while the plot has none,
and returns when it does.

## A view from the logbook { #recorded-views }

When a host such as the CANOPY workspace logs a Waveform view, the entry gets a
record of it: the settings and drawings, and the curves as they were drawn. You
can open that record in two ways.

- **Show recorded** draws the curves of the record and nothing live. It needs no
  machine: Waveform connects to no channel, not even to the Reference PV or the X
  axis PV, until you add a PV under **Signals**. That PV is drawn beside the
  recorded curves, also when it is one of the recorded channels.
- **Reopen live** runs the same PVs live with the recorded settings. A Reference
  PV and a rolling mean run live too. A snapshot, a frozen shot and curves that
  were already recorded when the view was logged come back from the record.

A line above the canvas gives the time of the recorded data, and every recorded
curve has its own time in the legend.

**Subtract reference** works on recorded curves, because the record holds the
reference at each of their points. Element range, Average and Decimation do not
change them. A long curve can be in the record with fewer points than it was
drawn with. A snapshot can then lack elements as well, and a live curve's
difference is drawn only at the elements it has.

With **Show statistics** on, recorded curves have a table of their own, and each
number says where it is from:

- **from the capture**: computed from the full data when the view was logged;
- **from kept points**: computed now, from the points in the record. This is so
  for a metric that was not shown in the logged view, and after you switch
  Subtract reference. A metric that compares curves (`y1` … `y8`) reads "–".

Log the view again and each recorded curve keeps its time and the entry it came
from. A new snapshot or frozen shot is not in the tab's query, so a reload loses
it; the page says so while it has one.

## Link format { #link-format }

The tool's state travels in its page URL: the query a host page, a saved
view or a link opens the tool with, and the one it reports back to an
embedding host. `src/tools/waveform/query/` is the only parser of this
grammar.

| Key                                          | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pv=<pv>`                                    | A Live waveform, repeated, in color order; deduplicated, at most 8.                                                                                                                                                                                                                                                                                                                                                    |
| `ref=<pv>`                                   | The Reference PV (0–1). A snapshot reference is session data and is never written.                                                                                                                                                                                                                                                                                                                                     |
| `roll=<1..3600>`                             | A rolling reference instead: per live curve, the mean of its frames over the last N seconds.                                                                                                                                                                                                                                                                                                                           |
| `spread=<0..3>`                              | The ±kσ band around a reference that has a σ (rolling, or a snapshot frozen from one); default 1, 0 = none.                                                                                                                                                                                                                                                                                                            |
| `xs=<pv>`                                    | The X-source PV (0–1); absent means element index.                                                                                                                                                                                                                                                                                                                                                                     |
| `xl=<label>`                                 | The X-source item's Label (the X-axis title).                                                                                                                                                                                                                                                                                                                                                                          |
| `xaxis=index`                                | X axis on element index even with an X source (default: from the X source when one is set).                                                                                                                                                                                                                                                                                                                            |
| `delta=1`                                    | Subtract reference; written only together with `ref` or `roll` (Δ against a snapshot is session state).                                                                                                                                                                                                                                                                                                                |
| `persist=<1..16>`                            | Overlay the last N frames (default 1 = off).                                                                                                                                                                                                                                                                                                                                                                           |
| `avg=<1..64>`                                | Average over N frames (default 1 = off).                                                                                                                                                                                                                                                                                                                                                                               |
| `hz=<1..10>`                                 | Update-rate cap (default 10 = Hare's cadence, i.e. off).                                                                                                                                                                                                                                                                                                                                                               |
| `elems=<first>:<last>`                       | Element range, 0-based inclusive; either side may be empty (`elems=10:`); absent = all.                                                                                                                                                                                                                                                                                                                                |
| `dec=<0\|256..100000>`                       | Decimation, points drawn per curve (default 4096; 0 = off).                                                                                                                                                                                                                                                                                                                                                            |
| `draw=band`                                  | Reference drawn as a shaded band (default: dashed line).                                                                                                                                                                                                                                                                                                                                                               |
| `legend=0` `grid=0`                          | Display toggles that are on by default.                                                                                                                                                                                                                                                                                                                                                                                |
| `cross=1` `stats=1`                          | Display toggles that are off by default (crosshair, Show statistics).                                                                                                                                                                                                                                                                                                                                                  |
| `tip=0`                                      | The hover read-out off (on by default).                                                                                                                                                                                                                                                                                                                                                                                |
| `drag=pan`                                   | A left-drag in the plot pans (default: draws a zoom box).                                                                                                                                                                                                                                                                                                                                                              |
| `rail=0`                                     | The drawing tools off: no drawing rail, no drawing keys (on by default).                                                                                                                                                                                                                                                                                                                                               |
| `dist=1`                                     | Show distribution (the statistics panel's density block).                                                                                                                                                                                                                                                                                                                                                              |
| `m=<token>`                                  | One statistics metric, repeated, in column order: a preset id or a custom `label=expr[=unit]`, `-` first when it is not a table column, `~` when it is a strip chart. Written only when the list differs from the default, and then all of them. A lone empty `m=` is no metric.                                                                                                                                       |
| `yauto=0` `ymin=<n>` `ymax=<n>` `ylog=1`     | The left Y axis scale; min/max apply only when auto is off and are kept otherwise.                                                                                                                                                                                                                                                                                                                                     |
| `y2auto=0` `y2min=<n>` `y2max=<n>` `y2log=1` | The right Y axis scale, the same way; kept while the plot has no second unit.                                                                                                                                                                                                                                                                                                                                          |
| `xauto=0` `xmin=<n>` `xmax=<n>`              | The X axis scale, in the drawn X's units, the same way.                                                                                                                                                                                                                                                                                                                                                                |
| `hide=<pv>`                                  | A hidden Live or Reference curve, repeated.                                                                                                                                                                                                                                                                                                                                                                            |
| `plot=<json>`                                | Per-curve styles in Trace's positional form, `{"v":1,"traces":[…]}`: one entry per `pv` key in order, then one for the `ref` PV; fields `displayName`, `color`, `lineType` (line, step, bars, points), `lineWidth` (0.5–20), `lineStyle` (solid, dashed, dotted, dashDot, dashDotDot). An unknown value or an empty entry is automatic; trailing empties are trimmed and the key is omitted when every entry is empty. |
| `ann=<json>`                                 | The drawings, in the shared context-link form: the axis reference is `y` for the left axis and `y2` for the right one, a magnet trace is its curve PV, and each drawing's `xRef`/`delta` goes in the binding table. Written last; omitted when there are none. A drawing placed against Δ while the reference is a snapshot is session data and is never written.                                                      |

The query is URL-encoded, has no leading `?` and is at most 4 KB. Every key
is omitted at its default. Unknown keys are ignored; invalid values fall back
to their defaults, with one console warning per parse naming every key that
did. Over 4 KB, a query carrying `ann` is retried without it; otherwise it is
rejected whole and the defaults open.

A link that would exceed 4 KB is shortened in a fixed order, with one
warning: first the labels (the `plot` labels and `xl`), then the whole `plot`
and the `m` keys (the metrics reopen at the default), then the drawings (note
text trimmed, then drawings dropped from the end, leaving room for the page
keys), then trailing Live PVs. `ref` and `xs` are never dropped.

### On a page opened from a record { #record-query }

On a page the host opens with a record (`fromrecord=1`, see
[Embedding in a host](workbench.md#embedding)) the query is the complete state.
Waveform reports the settings also at their defaults, and a key that is missing
has its default, never the record's value. The recorded curves have no key: they
always come from the record. To change such a page, take the query it reported,
change it and send all of it. `pv` names live curves only, so adding `pv=<pv>`
adds a live curve to a recorded view.

These keys exist only there; any other page ignores them:

| Key              | Meaning                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `snap=1`         | The reference is the snapshot of the record. It wins over `ref` and `roll`. `delta=1` subtracts it.                                                                                            |
| `held=1`         | The frozen shot of the record is shown.                                                                                                                                                        |
| `dhide=0`        | The drawings are hidden. The value lists plots, counted from 0, and Waveform has one; empty means shown.                                                                                       |
| `keep=<key>,...` | These keys have the record's value, because it does not fit the 4 KB or cannot be written: any of `ann`, `plot`, `m`, `xl`, `hide` and `pv`. A key that is also written has the written value. |

Two keys can say more there. `delta` is written for every kind of reference. In
`plot`, a rolling mean or a snapshot has an entry for its own style after those
of the `pv` keys.

`snap`, `held` and `keep` are written only while the page still shows what the
record holds.
