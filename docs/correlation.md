---
icon: lucide/chart-scatter
---

# Correlation

Correlation plots one PV (the X) against up to eight others (the Ys), as a
scatter or a density plot. It uses the shared
[properties panel](workbench.md): the Ys are its **Signals**, the X is the
**X axis PV**, and the **Trigger** list sets when a point is taken.

This page covers what is specific to Correlation's **statistics**. The
panel, the Metrics editor, the expression language and the URL grammar are
the same in every tool and are described on the [Statistics](statistics.md)
page.

## Statistics

Turn on **Show statistics** (the **Statistics** section) and the readout table
docks under the plot: one row per Y and one column per metric. Each value is
computed over the points on screen, so it changes when you change Max points
or Lookback. Below the table, optional **strip charts** plot a metric over
time, one line per Y, on the data clock (the newest row on screen); _Clear_
empties their history.

**The quiet default.** The table shows five columns: n, mean, std, r and
slope. Every strip chart is off. The other built-in metrics are in the list,
turned off.

### Built-in metrics

| Id          | Label     | Expression        | Unit    | On by default |
| ----------- | --------- | ----------------- | ------- | ------------- |
| `n`         | n         | `n`               | none    | yes           |
| `mean`      | mean      | `mean(y)`         | Y       | yes           |
| `std`       | std       | `std(y)`          | Y       | yes           |
| `r`         | r         | `corr(x, y)`      | none    | yes           |
| `slope`     | slope     | `slope(x, y)`     | Y per X | yes           |
| `r2`        | R²        | `r2(x, y)`        | none    | no            |
| `intercept` | intercept | `intercept(x, y)` | Y       | no            |
| `min`       | min       | `min(y)`          | Y       | no            |
| `max`       | max       | `max(y)`          | Y       | no            |
| `p2p`       | p2p       | `ptp(y)`          | Y       | no            |
| `rms`       | rms       | `rms(y)`          | Y       | no            |
| `xmean`     | X mean    | `mean(x)`         | X       | no            |
| `xstd`      | X std     | `std(x)`          | X       | no            |

X statistics are metrics too (_X mean_, _X std_), so the table has rows for
the Ys only. An X metric is computed over the rows where X and that row's Y
are both valid, so it can differ slightly between rows when a Y has gaps.
The r strip is fixed to −1 … 1 and the R² strip to 0 … 1; the others scale
to their data.

### Variables

- `x` is the X PV and `y` is the Y of the row being computed.
- `y1` … `y8` are the Ys by position in the Y list, the same in every row.
- `t` is the time of each point in seconds relative to the newest one, so it
  is 0 or negative.
- `n` is the number of points, and `pi` and `e` are constants.

**Unit** picks the unit shown after the value: none, the Y's unit, the X's
unit, or Y per X.

### In the URL

`readout=1` turns the panel on; the metric list is written as repeated
`m=` keys, as the [Statistics](statistics.md#in-the-url) page describes.
When a URL grows past its 4 KB budget, the `m=` keys are dropped after the
labels, colors, markers and hidden list, and Ys only after that.

## Drawings

Correlation draws lines, boxes, notes and measurements like Trace; see
[Drawing in Correlation and Waveform](drawing-tools.md#other-plots). A
**Measure** card reads Δx, Δy and Δy/Δx (the slope of its diagonal), then
the number of points of its Y series inside the box, their mean (ȳ) and σ.
It shows no Δ%. Right-click a drawing, or its card under **Drawings**, to
edit, lock or delete it.

## A view from the logbook { #recorded-views }

When a host such as the CANOPY workspace logs a Correlation view, the entry gets a
record of it: the settings and drawings, and the points with their fit and
statistics. You can open that record in two ways.

- **Show recorded** draws the recorded points and collects nothing. It needs no
  machine: Correlation connects to no channel until you add a PV under
  **Signals**. That PV is collected against the recorded X and drawn beside the
  recorded points, also when it is one of the recorded channels.
- **Reopen live** runs the same PVs with the recorded settings, over a lookback
  that ends now. Points that were already recorded when the view was logged come
  back from the record.

A line above the canvas gives the time of the recorded data. Recorded points are
hollow marks and their fit line is dashed; the legend gives the time of each set.

A record has a size limit, so a long table is in it with fewer rows. A row is kept
or dropped whole, with its X and every Y. The first and last row, the rows with
the smallest and largest X and Y, and those farthest from each fit line always
stay. The rest are spread evenly over time, so dense parts of a recorded plot
look thinner than they were.

The fit and the statistics say where they are from:

- **from the capture**: computed from all rows when the view was logged;
- **from kept points**: computed now, from the rows in the record. This is so for
  a metric or a fit line that was not shown in the logged view. A metric that
  reads a Y by its position (`y1` … `y8`) is then "–".

A drawing belongs to a Y PV. In a recorded view it is drawn on the recorded set of
that PV; a new drawing needs a live Y. A measurement counts the recorded rows in its
box too, and marks those numbers **from kept points**. The distribution, the strip
charts and Export CSV cover live points only.

Log the view again and each recorded set keeps its time, the entry it came from
and what its numbers were computed from. After a new _Clear_, a reload brings the
cleared points back; the page says so.

### On a page opened from a record { #record-query }

On a page the host opens with a record (`fromrecord=1`, see
[Embedding in a host](workbench.md#embedding)) the query is the complete state.
Correlation reports the settings also at their defaults, and a key that is missing
has its default, never the record's value. The recorded points have no key: they
always come from the record. To change such a page, take the query it reported,
change it and send all of it. `y` names live PVs only, so adding `y=<pv>` adds a
live Y to a recorded view.

These keys and values exist only there; any other page ignores them:

| Key                | Meaning                                                                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dy=recorded:<id>` | The density view shows the recorded set with this curve id. `dy=<id>` means the same while no Y has that name.                                                                                                                      |
| `dhide=0`          | The drawings are hidden. The value lists plots, counted from 0, and Correlation has one; empty means shown.                                                                                                                         |
| `keep=<key>,...`   | These keys have the record's value, because it does not fit the 4 KB or cannot be written: any of `ann`, `m`, `xl`, `hide`, `l1`…`l8`, `c1`…`c8`, `m1`…`m8`, `y`, `x` and `trig`. A key that is also written has the written value. |

A lone `m=` is no metric. `keep` is written only while the page still shows what
the record holds.
