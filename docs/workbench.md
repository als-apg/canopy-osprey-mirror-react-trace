---
icon: lucide/panel-left
---

# The properties panel

Trace, Correlation and Waveform share one layout. The **actions bar** runs
across the top, the **canvas** fills the middle, and the **properties panel**
sits beside the canvas. The panel is one page that reads the same in all
three tools:

1. **What is plotted**, as lists:
   - **Signals**: the curves. In Trace they are grouped by Y axis.
   - The tool's peers of the signals: Waveform's **Reference** and
     **X axis PV**, Correlation's **X axis PV** and **Trigger**.
   - **Drawings**, once the plot has any.

   Each list ends with an add row where you type or search for a PV. In
   Trace, the search button beside the field opens **Search PVs**, for
   adding several PVs at once.

2. **How the whole plot behaves**, as sections you open and close. A closed
   section shows a one-line summary:
   - **Acquisition**: how data is taken (time window, persistence, sampling).
   - **Axes**: the Y axis and the X axis (range, scale, unit).
   - **Display**: legend, grid, crosshair, data tooltip, mouse drag,
     drawing tools (the drawing rail), drawings (shown or hidden) and the
     tool's own display options.
   - **Statistics**: the readout table under the chart.
3. **Show chart source**, a link at the bottom.

## Signals and cards

Each signal, reference or drawing is a **card**. Hover a card to show its
visibility eye, lock and remove buttons. Click a card to open it in place.
It shows the card's settings in titled blocks:

- **Signal**: label, and the list it is plotted on (**Plot on**).
- **Style**: color, line, width, dash and markers.
- **Data** (Trace): live and archive sources and their status.

Click the card again, or press ++escape++, to close it. Selecting a curve or a
drawing on the plot opens its card. To move a signal to another list or axis,
drag the card there, or change **Plot on**. A list that refuses the card says
why and does nothing on drop.

A list's own settings sit under its cards. Examples are the Reference's
**Rolling mean** and **Draw as**, and the Trigger's **Period**.

## The modified dot and reset

Some fields have an automatic value, such as a palette color, an automatic
axis or an unset option. When you change such a field, a **dot** appears next
to it to show it differs from the automatic value. Use the field's **reset**
to clear the change and go back to the automatic value. A field with no
automatic rule has no dot.

## More

Settings you rarely need sit under a **More** disclosure at the end of a
block or section. It starts closed and stays as you left it while the page
is open.

## Show chart source

**Show chart source** shows the chart configuration of the whole plot with a
**Copy** button. Data is never included: arrays print as `/* n points */`.
Use it to see exactly what is drawn, or to reproduce a plot somewhere else.

## Collapsing and resizing

The panel's header has a **collapse** button. Collapsed, the panel is a 32 px
rail; click the rail to bring it back. Selecting something on the plot brings
it back too. A field you were typing in keeps its draft while the panel is
collapsed.

Drag the separator between the panel and the canvas to resize it.
Double-click the separator to return to the default 300 px (minimum 220 px,
maximum 60 % of the width).

The width and the collapsed state are stored in the browser under the key
`trace.workbench`, and all three tools share them. A page embedded with a
storage scope uses its own key. Only your own clicks and drags write them.

## Where actions live

Commands that act on the whole canvas sit in the **actions bar** above it:
Pause, exports, Snapshot, Post to E-Log and so on, depending on the tool.
Trace's bar starts with **Search PVs** and has a **Config store** action
after Save. In Trace, the row starts with the name **Trace** and the active
plot's **N Live • N Archive** counter, before the actions. The bar ends with
the standard actions:

- **Theme** (standalone pages only; inside a host the host sets the theme),
- **Report a bug**,
- **Docs**, which opens this documentation site.

Each action's keyboard shortcut is listed with it in the bar. ++ctrl++ on
Windows and Linux is ++cmd++ on macOS; for example Export PNG is
++ctrl+i++ / ++cmd+i++.

Hidden or disabled:

- An action that your deployment cannot support is **hidden**. For example,
  Post to E-Log only appears when a logbook is configured.
- An action that you cannot use _right now_ stays visible but is
  **disabled**, and the bar tells you why. For example, Export is disabled
  until a frame has been drawn.

Actions on one card sit on the card. Actions on a whole list sit below the
lists (Trace: **Add formula**, **Add axis**).

## Embedding in a host { #embedding }

A host page can embed a tool in an iframe of the same origin. Five query keys
on the iframe's URL tell the tool how it is embedded; the tool reads them once
when it loads:

- `embedded=true`: the tool runs inside a host. The theme follows the host,
  so the theme toggle is gone, and the tool reports its state back to the
  host. Trace shows its Live/Archive counter without its name, and never
  changes the host page's URL (a `?config=` link is left as it is).
- `hostbar=1` (only together with `embedded=true`): the host draws the tool's
  tile bar and its verbs. The actions bar is hidden, but every keyboard
  shortcut still works; ++ctrl+s++ / ++cmd+s++ asks the host to save its view;
  the plot area draws no verbs of its own; and the tool reports its actions
  so the host can draw and invoke them. Trace's counter still shows, alone,
  above the panel and canvas. Trace's **Search PVs…** and **Config store…**
  go in the host's menu.
- `side=0` (only together with `embedded=true`): the properties panel opens
  collapsed to its rail, for a tile too narrow to hold the panel and the
  plot. It applies only while the browser has no arrangement stored for the
  page. Once the operator expands, collapses or resizes the panel, that
  choice is stored and opens the next time, and the key itself stores
  nothing.
- `wheel=mod` (only together with `embedded=true`; Waveform reads it): a
  plain mouse wheel over the plot scrolls the host page instead of zooming,
  and the plot zooms only while you hold ++ctrl++ or ++cmd++. Set it when the
  host stacks several tool frames in a page that scrolls. A trackpad pinch
  still zooms. Without the key the wheel zooms as described in
  [Drawing](drawing-tools.md).
- `fromrecord=1` (only together with `embedded=true`): the host opens a
  recorded view. The tool draws nothing and connects to nothing until
  `canopy:tool-open` brings the record.

In a short tile the drawing rail wraps onto more columns instead of leaving
the plot ([Drawing](drawing-tools.md#drawing)). When you want the whole width
for the plot, hide the rail in the link
([Hiding the rail](drawing-tools.md#hiding-the-rail)).

The tool and the host talk through fourteen messages. Every message is posted
with `postMessage` at the page's own origin, and the tool accepts a message
only when it comes from `window.parent` at that same origin.

| Type                      | Direction   | When                                                                        | Payload                                                                                                             |
| ------------------------- | ----------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `canopy:quick-open`       | tool → host | `embedded=true`: ++ctrl+k++ / ++cmd+k++ outside a text field                | none                                                                                                                |
| `canopy:save-view`        | tool → host | `hostbar=1`: ++ctrl+s++ / ++cmd+s++, even in a text field                   | none                                                                                                                |
| `canopy:tool-actions`     | tool → host | `hostbar=1`: on load and whenever an action changes                         | `version: 1`; `state` (optional one-line state, e.g. `2 curves · live`); `actions`; `links: {docs?, bug?}`          |
| `canopy:tool-invoke`      | host → tool | `hostbar=1`: the operator picks a reported entry                            | `id`                                                                                                                |
| `canopy:trace-ready`      | tool → host | `embedded=true`: once, when the tool listens                                | none                                                                                                                |
| `canopy:trace-visibility` | host → tool | `embedded=true`: the host shows or hides the tool; hidden, it stops polling | `visible` (boolean)                                                                                                 |
| `canopy:trace-theme`      | host → tool | `embedded=true`: after `canopy:trace-ready` and when the host theme changes | `mode` (`light` or `dark`); `theme` (optional host theme id, ignored when invalid); `series` (optional)             |
| `canopy:trace-query`      | tool → host | `embedded=true`: 500 ms after the last change to the tool's state           | `query` (Trace's link query, no leading `?`); `live` (boolean, only with `fromrecord=1`: the view has a live curve) |
| `canopy:trace-open`       | tool → host | `embedded=true`: the operator opens another tool                            | `tool` (registry id); `query` (that tool's query, no leading `?`)                                                   |
| `canopy:waveform-frames`  | host → tool | `embedded=true`, Waveform only: the host has a new frame of a host curve    | `frames`: a list of `{id, values, unit?}` ([Curves from the host page](waveform.md#host-curves))                    |
| `canopy:tool-capture`     | host → tool | `embedded=true`: the host records what the tool shows                       | `version: 1`; `id`; `maxBytes` (the most `part` may take as compact UTF-8 JSON)                                     |
| `canopy:tool-captured`    | tool → host | the answer to `canopy:tool-capture`                                         | `version: 1`; `id`; `part` (the tool's fields of the record) and `image` (a PNG `Blob`), or `error`                 |
| `canopy:tool-open`        | host → tool | `fromrecord=1`: after `canopy:trace-ready`                                  | `version: 1`; `id`; `show` (`live` or `recorded`); `source` (`<n>-<entry id>`, names the record); `record`          |
| `canopy:tool-opened`      | tool → host | the answer to `canopy:tool-open`                                            | `version: 1`; `id`; `linkable`, `query` and `live`, or `error`                                                      |

`series` of `canopy:trace-theme` carries the host theme's chart colours:
`{light: [...], dark: [...]}`, two lists of colour literals (hex, `rgb()` or
`rgba()`) of the same, non-zero length, one colour per curve slot. Trace
draws the curves of every plot that states no palette in the list for the
current mode, and recolours them when the mode or the lists change; a colour
the operator picked and a plot with a stated palette stay. A `series` that
does not fit this form is ignored. The lists arrive only with the message, so
the first paint uses Trace's default colours until the host replies to
`canopy:trace-ready`. The recolouring changes nothing in Trace's link query,
so no `canopy:trace-query` follows it.

`query` of `canopy:trace-query` is described in
[Trace's link query](#trace-query) and, for Waveform, in
[Link format](waveform.md#link-format). On a page opened from a record the
query the view opens with is posted too.

The host chooses the `id` of `canopy:tool-capture` and `canopy:tool-open`, and
the answer repeats it. `error` is one sentence for the operator; the tool also
sends it for a `version` it does not know. A request that arrives before the
tool is drawn is answered once it is. In `canopy:tool-opened`, `query` is the
tool's full query, `live` says whether the view has a live curve, and
`linkable` whether a page with that query alone, without `fromrecord=1`, shows
the same view.

Each entry of `actions` has `id`, `label`, `kind` (`button` or `toggle`),
`placement` (`bar` or `menu`), and when they apply `pressed`, `disabled` (the
reason, as text), `shortcut` and `icon` (a Carbon icon component name). Bar
entries come first, in the bar's display order, then the menu entries in
menu order. An action the deployment hides is not reported. The tool runs a
`canopy:tool-invoke` only for an `id` that its last report listed and did not
disable; any other `id` is ignored.

### Trace's link query { #trace-query }

Trace's state travels in its page URL: the query a host opens it with, and the
one it reports back. It covers every plot and every formula curve.

| Key            | Meaning                                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pv=<pv>`      | A curve of the first plot, repeated, in order.                                                                                                      |
| `range=<span>` | The first plot's time range up to now: `-30s`, `-15m`, `-1h`, `-2d`, `-1w`, `-1M` (30 days). Default `-1h`.                                         |
| `range=custom` | A fixed range, with `from=<time>` and optionally `to=<time>`; without `to` it runs until now.                                                       |
| `plot=<json>`  | The first plot's settings, curve looks, axes and drawings. A setting that is left out has its default. The fields are in `src/embed/plotConfig.ts`. |
| `plots=<json>` | The plots after the first, and the formula curves of every plot.                                                                                    |

A time is a UTC instant (`2026-09-30T17:00:00Z`) or a wall time without a zone
(`2026-09-30T10:00`), which each browser reads in its own time zone. Use UTC
when the link has to name the same period everywhere.

This `plots` value, before URL encoding, adds a second plot with one curve, and
a formula curve on it:

```json
{
  "v": 1,
  "plots": [{ "range": "-1h", "pvs": ["TEST:B"], "plot": { "title": "Pump" } }],
  "formulas": [{ "plot": 1, "expression": "{a} * 2", "inputs": { "a": "TEST:B" } }]
}
```

Each entry of `plots` takes `range`, `from`, `to`, `pvs` and `plot`, with the
meaning of the keys above. A formula names its plot, counted from 0 (the first
plot is 0). Each of its `inputs` is the PV of a curve on that same plot; an
input that is not there stays unbound, and the formula draws nothing. A formula
also takes the looks of a curve, such as `displayName` and `color`. A query
opens at most 32 plots.

The query is URL-encoded, has no leading `?` and is at most 4 KB. A query that
would be longer is shortened, with a console warning: first the curve
descriptions go, then drawings of the first plot, then the drawings of the
other plots, then the other plots with all formula curves, then the first
plot's settings, and last its curves.

#### On a page opened from a record { #trace-record-query }

On a page the host opens with a record (`fromrecord=1`) the query is the
complete state. A key that is missing has its default, never the record's
value. To change such a page, take the query it reported, change it and send all
of it. `pv`, `pvs` and `formulas` name live curves only; the recorded curves
have no key and always come from the record, as do the plot background, **Break
on gaps** and a pinned live retention. A paused time axis comes from the record
while the plot keeps the record's range. The recorded curves belong to a plot by
its place: close a plot before another one, and a reload draws them in the wrong
plot. Trace says so while it is the case.

On a plot with recorded curves, a live curve without a `color` gets the first
colour of the palette that no other curve of the plot has, recorded or live;
Trace leaves that colour out of the query it reports. A new palette, picked or
from the host's theme, gives no live curve the colour of a recorded one either.
When every colour is taken, a curve gets the colour of its place, as on any
other page.

Trace writes fixed ranges in UTC there and, while there is room, the switches
and axis scales of every plot also at their defaults. These keys exist only
there; any other page ignores them. Plots are counted from 0:

| Key                      | Meaning                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view=tabs`, `view=grid` | How the plots are shown.                                                                                                                                                      |
| `active=<plot>`          | The plot in front.                                                                                                                                                            |
| `win=<plot>,<from>,<to>` | The window that plot shows instead of its range, two UTC instants; one key per plot that was panned or zoomed. To give a plot a new range, take its `win` out.                |
| `dhide=<plot>,...`       | The plots whose drawings are hidden; empty means none.                                                                                                                        |
| `keep=<key>,...`         | These keys have the record's value, because it does not fit the 4 KB or cannot be written: any of `plot`, `plots` and `pv`. A key that is also written has the written value. |

## Right-click menus { #right-click }

Right-click a signal's card, or its entry in the plot legend, for its menu.
The first line is the full PV name. Right-click inside the plot for a menu
about the point under the pointer; its first line is the reading there. The
three tools share one list of actions, so the same action has the same name
and place everywhere.

On a signal:

- **Copy PV name** (or ++ctrl+c++ / ++cmd+c++ while the menu is open).
  ++ctrl++/++cmd++- or ++shift++-click cards to pick several, then right-click
  one of them: the names are copied one per line, and Hide and Remove act on
  all of them.
- **Copy value at cursor** (Trace: the value at the last time you pointed at
  in the plot, else the latest; a value from before the time range is named
  with the time it was last archived), **Copy this shot** (Waveform: the array, one
  value per line), **Copy fit** (Correlation, while the fit is on).
- Waveform: **Use as reference** (moves the PV to Reference) and **Take
  snapshot as reference**. Correlation: **Use as X**, which swaps it with the
  current X.
- **Open in ›** another tool (Trace, Waveform, Correlation as X or as Y).
  Trace adds **Correlate against** another PV of the same plot.
- **PV info…**: units, limits and description of the channel.
- Trace: **Inspect data**, **Create formula from this curve**, **Move to
  axis ›**. Every tool: **Hide** and **Remove**.

On a point: **Copy reading**, **Copy PV name** of the nearest curve, **Add
note here** (and the other drawings), **Reset zoom**, **Copy plot as image** and **Copy link to this view**. Waveform adds **Copy
this shot**, **Use this shot as reference** and **Freeze this shot**, which
keeps the shot on the plot, dotted, without pausing; choose **Release frozen
shot** to drop it. Correlation adds **Copy fit**. Trace adds **Rulers ›**
(**All axes**, **Focused curve**) and **Legend ›** (**Bottom**, **Side**,
**Off**) after **Reset zoom**, the plot's current choice ticked.

On a drawing (right-click it on the plot, or its card under **Drawings**):
the first line is its name, then **Edit** (selects it and opens its card),
**Lock** or **Unlock**, and **Delete**.

Each copy is confirmed at the bottom of the tool for two seconds.

## Defaults

A **mouse drag zooms** (a zoom box) in all three tools; change it in
**Display**, or with the drag toggle on the plot's tool strip. A new Trace
plot shows the **crosshair**; Correlation and Waveform open with it off.
Change it in **Display**. A deployment can choose other defaults for new
plots and views ([Site defaults](site-defaults.md)).
