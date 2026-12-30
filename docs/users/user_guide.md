# User Guide

---

## The Trace Window

The Trace window has three areas:

- **① Actions bar** — searching for PVs, saving, exporting, printing, and other actions. It starts with Trace's name and a counter, such as **2 Live • 3 Archive**, of how many traces on the active plot use live and archive data. A trace that uses both counts in each.
- **② Properties panel** — the plot's traces, grouped by Y-axis, and the plot-wide sections **Acquisition**, **Axes**, **Display**, and **Statistics**. See [The properties panel](../workbench.md).
- **③ Plot area** — the plot itself, with plot tabs, range controls, and view controls above it and the drawing tools beside it.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/trace_window.png"><img src="../images/trace_window.png" alt="The Trace window" style="width:80%; border-radius:0.5rem;"></a>
</div>

When Trace is embedded in another page, the counter is shown without the name, since the page around it already names the tool.

### Resize and Collapse Panels

Drag the separator between the properties panel and the plot to resize the panel, or collapse it with the button in its header when you want more room for the plot. See [Collapsing and resizing](../workbench.md#collapsing-and-resizing).

---

## Plot a PV

Every plot starts with one empty Y-axis. To plot a process variable (PV), add it to an axis's list in the properties panel. New traces show both archived and live data, so the plot fills the whole time range and keeps updating.

**Workflow:**

1. Click the **Add PV** field under the axis you want to use (①).
2. Type part of the PV name (②). Matching PVs from the archiver appear in a list as you type.
3. Click the PV you want (③), or press **Enter** to use exactly what you typed.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/plot_pv_add_trace.png"><img src="../images/plot_pv_add_trace.png" alt="Add PV field in the properties panel" style="width:80%; border-radius:0.5rem;"></a>
</div>

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/plot_pv_search.png"><img src="../images/plot_pv_search.png" alt="Searching for a PV in the Add PV field" style="width:50%; border-radius:0.5rem;"></a>
</div>

Once you choose a PV, the trace starts drawing:

- **④ Card** — the trace's card in the list of its axis. Click it any time to open its settings in place; see [Signals and cards](../workbench.md#signals-and-cards).
- **⑤ Units axis** — the trace moves to an axis named after the PV's units (here **mm**). See [Axes and Units](#axes-and-units).
- **⑥ Status** — the status lines at the end of the card's **Data** block, among them **Live status** and **Archive status**. Useful when a trace isn't drawing and you want to know why; see [When a Trace Doesn't Draw](#when-a-trace-doesnt-draw).

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/plot_pv_plotted.png"><img src="../images/plot_pv_plotted.png" alt="A PV plotted with live and archive data" style="width:80%; border-radius:0.5rem;"></a>
</div>

### Add Several PVs at Once

To add many PVs in one go, click **Search PVs**, the first icon in the actions bar, or the search button next to any **Add PV** field. Both open the **Search PVs** dialog for the active plot.

1. Type part of a PV name in **Pattern**. Matches from the plot's archiver appear as you type. `*` matches any run of characters and `?` matches one, so `SIM:BPM*:X` finds every PV that starts with `SIM:BPM` and ends with `:X`.
2. Tick the PVs you want, or use **Select all** at the top of the list. Matches are listed alphabetically. Ticks are kept when you change the pattern, so you can gather PVs from several searches; the **Selected** row shows them and lets you remove one or clear them all.
3. Click **Add N PVs**. Double-clicking a match adds it straight away, together with anything already selected.

The new traces appear under the plot's first axis and move to their units axes as the lookups finish (see [Axes and Units](#axes-and-units)). The last one added is selected, so its card opens. PVs that are already on the plot are marked **on plot**; you can still add them again. The dialog lists at most 500 matches; when there are more, it says **Showing the first 500 matches**, so narrow the pattern if the PV you want isn't shown.

With more than one plot open, the dialog starts on the current plot and **Add to plot** lets you pick another. The search uses that plot's **Default archiver**, and if you pick a plot with a different archiver, your ticks are cleared. After adding, Trace switches to that plot.

### Axes and Units

When you add a PV, Trace looks up its engineering units and moves the trace to the axis with the same units. If there isn't one, Trace creates a new axis named after the units, alternating between the left and right sides of the plot. Traces with the same units share an axis, so they are easy to compare.

You can always move a trace yourself: pick a different axis under **Plot on** in its card, or drag the card onto another axis's list. The original **Y-Axis 1** stays even when it is empty; click **Remove axis** in its block under **Axes** if you don't need it.

### Live and Archive Data

**Data sources:**

- **Live** — streams new values as they arrive. **Live retention** sets how much live history is kept; left empty, it follows the time range.
- **Archive** — loads the plot's time range from the archiver. For ranges longer than 30 minutes, the archiver returns averaged bins, and Trace draws a shaded min/max band behind the line. Turn the band off with **Min/max band**.

Both switches are in the card's **Data** block; the other settings are under its **More**. With both on, archive data covers the past and live data takes over from the last archived sample. Each trace uses the plot's **Default archiver** (in **Acquisition**) unless you choose a different one under **Archiver**.

### Values From Before the Time Range

A PV that is archived only when it changes can go a long time without a sample. Its value at any time is its last archived sample at or before that time, so Trace reads that sample even when it lies before the time range:

- When the range holds samples, the line is solid from the left edge to the first of them, at the value from before the range.
- When the range holds no sample, the trace is one dashed line across the whole plot at the last archived value (the **Extend to now** line; with it off, nothing is drawn). It is never a solid line and never a single marker: nothing was measured in the range.
- Wherever you read such a value, it comes with the time it was archived, not the time at the edge of the plot. The data tooltip shows it as **last archived** with that date and time and how long ago it was (for example **last archived 2026-11-24 08:31:07, 12 d ago**), and **Copy value at cursor** and **Copy reading** name the same time.
- Statistics and measurements count only samples inside the range, so they leave this value out. **Export CSV** writes it as a row with the time it was archived.

To see silence as a gap instead, turn on **Break on gaps longer than 3× the sample spacing** under the card's **More**. It is meant for a PV that is archived at a steady rate, where a long silence means the recorder stopped. With it on, a range with no sample stays blank, the line starts at the first sample when the silence before it is longer than the threshold (30 s at least), and the line breaks at every later silence of that length. A **Step** trace holds each value until the next sample, so the switch isn't available on it.

### When a Trace Doesn't Draw

Check the status lines at the end of the card's **Data** block. Each line shows only when it applies:

- **Data points** — how many samples the trace holds: the archive's while **Archive** is on, otherwise the live data's.
- **Live status** — **Connecting…**, **Connected**, **Waiting for value**, **Disconnected**, or **Disabled**.
- **Severity** — the PV's alarm severity, while it is connected.
- **Live error** — the live connection's error message.
- **Archive status** — **Idle**, **Loading…**, **Loaded (raw)** or **Loaded (binned)** (with **· decimated** when the archiver thinned out the samples), **Disabled**, or the name of an archive error.
- **Source** — the archiver that answered.
- **Archive error** — the full message of an archive error.

The dot at the left of the card shows problems too. Hover over it to see the full message for each source that failed, live and archive.

- **Disconnected** (Live status) — the live connection dropped. Trace reconnects on its own; see [Live Outages](#live-outages).
- **Waiting for value** (Live status) — connected, but no value has arrived for this PV yet.
- **Archiver down** — the archiver isn't responding.
- **Timeout** — the archiver took too long to answer.
- **Bad response** — the archiver's answer couldn't be read.
- **Auth error** — Trace isn't allowed to read the archive.
- **Offline** — the network between Trace and the archiver is down.
- **Not archived** — the archiver has no PV with that name. Check the spelling in **PV name**, or choose another archiver.
- **No archiver** — no archiver is configured for this PV. Choose one in the plot's **Default archiver** setting or the trace's **Archiver** setting.
- Any other archive error shows its error code.

Trace retries most archive errors by itself, waiting a little longer after each try. Two are different:

- **Not archived** is asked again when the length of the time range changes (a new range, or a zoom) or when you choose another archiver.
- **No archiver** isn't retried by itself; choosing another archiver asks again.

Click the refresh icon (**Refresh archive data**) in the actions bar to ask the archiver again for every trace, whatever its error.

### Live Outages

When the live connection drops, the line holds its last value up to the moment of the disconnect, then leaves a gap. When the PV reconnects, the line picks up again from that moment with the new value.

If only Trace's connection to the server dropped, and the server's live buffer kept recording the PV in the meantime, Trace fills the gap from that buffer once it answers. A gap where the PV itself disconnected stays.

---

## Set the Time Range

Each plot has its own time range. Open **Axes** in the properties panel; the time settings are under **X axis**.

**Time settings:**

- **① Time range** — choose a preset from **Last 30 Seconds** to **Last 1 Month**, or **Custom Range...** for fixed start and end times.
- **② Span** — type any length of time, such as `30s`, `90m`, `1.5h`, or `2w`, and press **Enter**. Units are `s` (seconds), `m` (minutes), `h` (hours), `d` (days), `w` (weeks), and `M` (months).
- **③ Autoscroll (track now)** — keeps the current time at the right edge of the plot.

**Refresh interval**, in **Acquisition**, sets how often, from 1 to 60 seconds, archive and formula data refresh while autoscroll is on. The buttons above the plot (**1h**, **6h**, **24h**, **All**, **Now**) and its date field change the range in one click; see [Moving through time](../drawing-tools.md#navigation).

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/time_range.png"><img src="../images/time_range.png" alt="X axis time settings" style="width:50%; border-radius:0.5rem;"></a>
</div>

### Custom Range

Choose **Custom Range...**, then set **From** and **To (blank = now)**. Leave **To** blank to end the range at the current time. If the range isn't valid (for example, **From** is after **To**), an error appears below the fields and the plot shows the last hour instead.

### Returning to the Full Range

Zooming or panning the plot stops it from following the current time and turns **Autoscroll** off. Any of these returns to the full time range and follows the current time again:

- Turn **Autoscroll** back on.
- Click **1h**, **6h**, or **24h** above the plot, even the one that is already selected.
- Click in **Span** and press **Enter**, even without changing it. Leaving the field without pressing **Enter** keeps the zoom.
- Click **Now** above the plot to use the last span you used, or choose a different **Time range** or **Span**.

---

## Zoom, Pan, and Read Values

**Mouse controls:**

- **Scroll inside the plot** — zoom time around the pointer; auto-scaled Y-axes refit. **Alt** + scroll zooms the Y-axes too; **Shift** + scroll moves along the time axis.
- **Drag inside the plot** — draw a zoom box; the plot zooms to it when you let go. Click the **Zoom box** button on the drawing rail to switch to panning along the time axis instead (with the rail hidden, set **Mouse drag** in **Display** to **Pan**).
- **Scroll over a Y-axis** (②) — zoom only that axis, around the mouse pointer.
- **Drag up or down on a Y-axis** — move only that axis. **Shift** + drag zooms it in or out instead.
- **Double-click inside the plot** — go back to the plot's time range (for example the last hour) and auto-scale every Y-axis.

See [Moving through time](../drawing-tools.md#navigation) and [Scaling the Y axes](../drawing-tools.md#axes) for every gesture. Zooming or panning time stops following the current time (see [Returning to the Full Range](#returning-to-the-full-range)). Zooming or moving a Y-axis switches it from **Auto-scale** to fixed limits; double-click the axis to undo it.

Move the mouse over the plot to see the data tooltip (①) with each trace's value at that time. Each value is the sample nearest the pointer, and the time in parentheses shows how far that sample is from the pointer (for example **+2s**). A value from before the time range shows when it was last archived instead (see [Values From Before the Time Range](#values-from-before-the-time-range)). The tooltip follows the pointer; turn **Dock data tooltip** on in **Display** to keep it in a corner of the plot instead, where its grip moves it. Crosshair lines are on in a new plot; turn **Crosshair** off in **Display** to hide them, or click **Data tooltip** on the drawing rail to hide the tooltip.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/read_values.png"><img src="../images/read_values.png" alt="Data tooltip and Y-axis zoom area" style="width:70%; border-radius:0.5rem;"></a>
</div>

The legend below the plot lists the visible traces. Clicking it doesn't hide a trace; use the eye on the trace's card instead. With **Rulers** on **Focused curve** a click on an entry puts that trace in focus (see [Rulers](#rulers)). Right-click an entry for the trace's menu (see [Right-click menus](../workbench.md#right-click)).

**Legend**, in **Display**, sets where the legend sits:

- **Bottom** — the row of names below the plot. Names that don't fit on one row wrap onto more, and the plot gives up the height of each further row, so the legend never covers the time axis or the curves. Rows that would take more than about a third of the plot's height become a single row with arrows to page through the names.
- **Side** — a table beside the plot, one row per visible trace: its colour, its name, its live value (with **Live value in legend** on), the range of its axis (**auto** while the axis fits itself to the data) and the trace's **Description**, when it has one. A row takes two lines: the name on the first, the description, the value and the range on the second. A name too long for its line is cut, and shown whole when you hover over it; the value with its unit and the range are always shown whole, at four significant digits at most. Click a name to put that trace in focus, or right-click a row for the trace's menu. On a narrow plot the table moves below the plot and takes its full width; there, when the plot is at least 480 px wide, a row is a single line, with the values and the ranges in aligned columns. A saved image of the plot shows the row of names instead of the table.
- **Off** — no legend.

You don't need the properties panel to switch it: the legend button above the plot, beside **Now**, lists the three places with the current one ticked, and so does **Legend ›** in the menu you get by right-clicking inside the plot. Both set the same **Legend** as **Display**, so the panel, a saved view and a link to the view all show your pick.

---

## Work with Axes

A plot can have several Y-axes, each with its own scale, on the left or right side. Traces with different units usually go on different axes.

**Workflow:**

1. In the properties panel, click **Add axis** (②) below the lists. New axes alternate between the left and right sides.
2. Open **Axes**: each Y-axis has its own block there, headed by its name (①).

**Axis settings:**

- **Label** — the axis name shown in the list and along the axis.
- **Unit** — the units shown for the axis; they start from the PV's units.
- **Side** — **Left** or **Right**.
- **Visible** — show or hide the axis. Hiding an axis also hides its traces.
- **Auto-scale** (③) — fit the axis to the data. Turn it off to set **Min** and **Max** yourself.
- **Log scale** (④) — switch between a linear and a logarithmic scale.
- **Ruler** — turn it off to drop only the axis's ruler (its line, ticks, labels and title, and the room they take beside the plot). The traces stay on the plot, on that axis's own scale. This suits a plot where every trace has its own range and one ruler is enough.

### Rulers

A plot with many axes can spend much of its width on rulers. Three settings in **Display** deal with that:

- **Rulers** — **All axes** draws a ruler for every visible axis. **Focused curve** draws one ruler only: that of the trace in focus. The trace in focus is the first visible one until you pick another: click a trace on the plot, or its name in the legend. The traces on other axes stay on the plot, dimmed, each on its own scale. With **All axes** a click on a trace on the plot does nothing.
- **Colour rulers** — draws each ruler in the colour of its trace when every visible trace on that axis has the same colour.
- **Tidy rulers** — short tick labels (very large and very small values in exponent form), labels that would overlap are left out, and the axis title sits at the top of the ruler instead of along it.

To switch **Rulers** while you work, use the ruler button above the plot, beside **Now**, or **Rulers ›** in the menu you get by right-clicking inside the plot. Each lists **All axes** and **Focused curve** with the current one ticked, and sets the same **Rulers** as **Display**. The two buttons are in the bar above every plot: the tab bar, each plot of the grid, a full-screen plot and a plot in its own window.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/axes.png"><img src="../images/axes.png" alt="Axis settings" style="width:80%; border-radius:0.5rem;"></a>
</div>

### Move Traces Between Axes

Drag a trace's card onto another axis's list, pick an axis under **Plot on** in its card, or right-click the card and use **Move to axis**.

### Delete an Axis

Click **Remove axis** in the axis's block under **Axes**. Its traces move to another axis on the same plot. A plot always keeps at least one axis.

_Note: Deleting an axis, trace, or plot happens immediately, without asking for confirmation._

---

## Style Traces

Click a trace's card to change how it looks. In its **Signal** block, **Label** sets the name used in the legend, tooltip, and card (leave it blank to use the PV name); **Description** adds a line of text to the trace's row in the side legend; the eye on the card shows or hides the trace.

**Style block:**

- **① Color** — pick a color.
- **② Line** — **Step** (holds each value until the next sample; the default) or **Line** (straight lines between samples).
- **Width** — 0.5 to 20 px.
- **③ Dash** — solid, dashed, dotted, and mixed patterns, or **None** to show only markers.
- **④ Extend to now** — draw a dashed line from the last value to the end of the time range. A trace with no sample in the range is this line alone, at its last archived value.
- **Alarm coloring** — tint the live curve by each sample's alarm severity.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/trace_style.png"><img src="../images/trace_style.png" alt="Style settings" style="width:50%; border-radius:0.5rem;"></a>
</div>

Turn on **Markers** to mark each sample, then choose a **Marker** and **Marker size**. A dot next to a field means it differs from its automatic value; see [The modified dot and reset](../workbench.md#the-modified-dot-and-reset). **Show chart source**, at the bottom of the panel, shows the chart settings behind the plot.

### Color Palettes

New traces get their colors from the plot's palette. Open **Display**, then **More**, and choose one of 13 palettes under **Palette** (①). Every trace on the plot that still has a palette color is recolored; colors you picked yourself stay.

A plot for which you have chosen no palette uses the automatic one. On its own page that is **Default**. Inside CANOPY it is **Theme**, the chart colours of the CANOPY theme: such a plot's traces change colour with the theme and with light and dark mode, while colours you picked yourself stay. **Theme** is listed under **Palette** only inside CANOPY. Choose **Default** there to keep the built-in colours whatever the theme; the dot beside **Palette** then shows, and its reset returns the plot to the automatic palette.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/palette.png"><img src="../images/palette.png" alt="Color palette settings" style="width:50%; border-radius:0.5rem;"></a>
</div>

---

## Formulas

A formula curve calculates new values from other traces, for example the ratio of two detectors or a scaled copy of a signal.

**Workflow:**

1. Click **Add formula** below the lists. The new formula's card (③) is added to the first axis and opens; move it with **Plot on**.
2. Enter a **Label**.
3. Type an expression in the **Formula** box (①). Refer to other traces with variables in braces, such as `{x1}` and `{x2}`. Trace checks the expression as you type and shows **Valid** or an error.
4. Below the box (②), choose the trace each variable stands for.
5. The curve draws once every variable is bound.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/formula.png"><img src="../images/formula.png" alt="Formula editor" style="width:80%; border-radius:0.5rem;"></a>
</div>

Expressions support arithmetic (`+`, `-`, `*`, `/`, and parentheses) and math functions such as `mean`, `ln`, `abs`, and `sqrt`. For example, `{x1} * 1.5 + 10`.

Formula curves are recalculated whenever the plot's time range moves, including with autoscroll.

### Create a Formula from a Trace

Click **Create formula from this curve** in a PV trace's **Data** block, or in its right-click menu. Trace adds a formula curve with `{x1}` already bound to that trace; edit the expression from there. The original trace is unchanged.

_Note: Variables can refer only to PV traces on the same plot, not to other formulas._

---

## Multiple Plots

Add more plots to view different groups of PVs side by side. Each plot has its own axes, traces, time range, and settings.

**View controls** (①, at the right end of the tab bar):

- **Tab view** — show one plot at a time, with a tab for each plot.
- **Grid view** — show all plots at once.
- **Add plot** (**+**) — add a new, empty plot and switch to it.

**Managing plots:**

- **Rename a plot** — open **Display** and edit **Title**.
- **Close a plot** — click **×** on its tab, or in the corner of its grid cell. This appears only when there is more than one plot.

The properties panel shows the active plot. In grid view, click a plot to make it active.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/multiple_plots.png"><img src="../images/multiple_plots.png" alt="Grid view with four plots" style="width:80%; border-radius:0.5rem;"></a>
</div>

### Fullscreen and Separate Windows

Each plot tab and grid cell (②) has the plot's own buttons, among them:

- **Fullscreen** — show the plot over the whole window. Click **×** in its title bar, or press **Escape**, to return.
- **Detach to window** — move the plot into its own browser window. Useful with a second monitor. Click **Reattach** in that window, or close it, to bring the plot back.

_Note: If your browser blocks pop-up windows, the plot stays in the main window. Allow pop-ups for Trace to detach plots._

---

## Inspect Data

The Data Insight tool lists a PV's samples in a table. Useful when you need exact values and timestamps, or want to export one PV's data.

**Open it by:**

- Clicking the Data Insight icon in the actions bar (++option+d++ on macOS, ++alt+d++ elsewhere)
- Clicking **Inspect data** in a trace's **Data** block, or in its right-click menu

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/data_insight.png"><img src="../images/data_insight.png" alt="Data Insight tool" style="width:80%; border-radius:0.5rem;"></a>
</div>

**Controls:**

- **① PV** — choose which PV to inspect. In grid view, the list includes PVs from every plot.
- **② Pages** — the table shows 2,000 rows per page; use the arrows to move between pages.
- **③ Export** — download all rows as **CSV**, **JSON**, or **MAT** (MATLAB). Exports include the PV name, units, and description.
- **④ Pop out, Minimize, Close** — move the tool into its own window, shrink it to a bar below the plot, or close it.

The refresh icon to the left of **Export** loads the data again.

The table covers the plot's current time range and shows each sample's **Datetime** (to the millisecond), **Value**, **Severity**, and **Source** (**Archive** or **Live**). The PV's units and description appear above the table. For very long ranges the archiver may thin out the samples; the row count then shows **(decimated)**.

---

## Save and Open Workspaces

A workspace stores your plots, axes, traces, styles, time ranges, and theme. It doesn't store data; Trace loads the data again when you open the workspace.

- **Save** (++cmd+s++ / ++ctrl+s++) — click the save icon in the actions bar to download the workspace as a `.trc.json` file.
- **Import** (++cmd+o++ / ++ctrl+o++) — click the import icon and choose a workspace file. It replaces whatever is open.

Trace can also open `.trc` files from the older PyDM-based Trace. Settings that have no equivalent are skipped, and Trace lists them in a message after importing.

_Note: Importing replaces the current workspace without asking. Save first if you want to keep it._

### The Config Store

The config store keeps workspaces on the server, so you can open them again or share them as a link. Click the **Config store** icon, just after the save icon in the actions bar, to open it.

- **Save** — under **Save current workspace**, enter a **Name** and, optionally, a **Description**, then click **Save & copy share link**. Trace saves the workspace and copies its link to the clipboard. If the browser doesn't allow the copy, the message shows the link so you can copy it yourself.
- **Open** — under **Saved configs**, click **Load** on a row. It replaces the open workspace without asking.
- **Manage** — **Rename** changes a config's name, the copy icon copies its share link, and the delete icon removes it after you confirm. Deleting a config breaks every link to it and can't be undone.

A share link is Trace's address with `?config=<slug>`, where the slug is the short id shown under each config's name. Opening it loads that workspace when Trace starts. A `config` link wins over any other plot settings in the same address, such as `pv`, `range`, or `plot`; those are ignored. Afterwards, whether or not the workspace loaded, Trace removes `config` from the address bar, so reloading the page doesn't load the stored workspace over your changes. When Trace is embedded in another page, it never changes that page's address.

---

## Export and Print

- **Export CSV** — downloads one CSV file per plot, named after the plot title. Each row has the PV name, the time (in nanoseconds and as a date), and the value. Archive and formula data are included; traces with only live data are not. For ranges longer than 30 minutes, the archive values are the averaged bins shown on the plot. A trace's last archived value from before the range, when the plot draws it, is a row with the time it was archived.
- **Export PNG** (++cmd+i++ / ++ctrl+i++) — downloads an image of each plot on screen: the active plot in tab view, every plot in grid view, or the fullscreen plot.
- **Print** (++cmd+p++ / ++ctrl+p++) — prints the plots on screen, arranged in a grid on the page.

Plots detached into separate windows are left out of PNG exports and printouts.

---

## Post to E-Log

Click the E-Log icon in the actions bar (++cmd+e++ / ++ctrl+e++) to post the plots on screen to the E-Log. The icon appears only when Trace is connected to an E-Log.

<div style="text-align:center; margin:1.5rem 0;">
  <a class="glightbox" href="../images/post_elog.png"><img src="../images/post_elog.png" alt="Post to E-Log dialog" style="width:80%; border-radius:0.5rem;"></a>
</div>

**Workflow:**

1. Choose one or more **Logbooks** (①).
2. Enter a **Title** (②) and, optionally, a **Body**.
3. Under **Attach plots** (③), clear any plot you don't want to include. The images are taken when the dialog opens: the active plot in tab view, or every plot in grid view.
4. Check **Attach current configuration** (④) to add the workspace as `trace_config.json`, so others can open the same view in Trace.
5. Click **Post** (⑤). A message in the top-right corner confirms the new entry.

---

## Open a View From the Logbook { #recorded-views }

When Trace runs in a workspace that logs views, such as CANOPY, a logbook entry can hold a record of every plot: its settings and drawings, and the curves as they were drawn. There are two ways to open it.

- **Show recorded** draws the curves of the record and loads nothing, so it needs no machine and no archive. Add a trace to compare: its present is laid over the end of the recorded period, also when it is a PV that was recorded.
- **Reopen live** opens the same plots and loads their data again. A fixed time range loads the same period; a relative one, such as the last hour, shows the present. Traces that were already recorded when the view was logged come back from the record, moved to end where the plot ends.

A line above the plots gives the time of the recorded data. In the legend and the tooltip every recorded or moved trace has its own time, and a moved one says by how much, for example **shifted by −7 d**. The time axis is right only for the traces that are not moved.

With **Show statistics** on, recorded traces have a table of their own, and each number says where it is from:

- **from the capture**: computed from the full data when the view was logged.
- **from kept points**: computed now, from the points in the record, which can be fewer than were drawn. You see this when the plot shows only part of a recorded trace, or did when you logged the view again, and for a metric that was not shown in the logged view. A metric that compares traces (`y1`, `y2`, …) reads "–".

Log the view again and each recorded trace keeps its time and the entry it came from. If an edit cannot be kept when the tab reloads, a second line above the plots says what will be lost.

---

## Keyboard Shortcuts

| Action                 | macOS        | Windows / Linux |
| ---------------------- | ------------ | --------------- |
| Save workspace         | ++cmd+s++    | ++ctrl+s++      |
| Import workspace       | ++cmd+o++    | ++ctrl+o++      |
| Print                  | ++cmd+p++    | ++ctrl+p++      |
| Export PNG             | ++cmd+i++    | ++ctrl+i++      |
| Post to E-Log          | ++cmd+e++    | ++ctrl+e++      |
| Data Insight           | ++option+d++ | ++alt+d++       |
| Switch light/dark mode | ++option+t++ | ++alt+t++       |

Shortcuts don't run while you are typing in a text field. The drawing tools have their own keys; see [Keys](../drawing-tools.md#keys).

---

## Icons and Tooltips

Every icon in Trace has a tooltip that appears on hover. Here's a quick reference:

<table style="margin:1.5rem auto; border-collapse:collapse; width:auto;">
  <thead>
    <tr>
      <th style="text-align:center; padding:0.75rem 1.5rem; border-bottom:2px solid #ddd;">Icon</th>
      <th style="text-align:left; padding:0.75rem 1.5rem; border-bottom:2px solid #ddd;">Meaning</th>
    </tr>
  </thead>
  <tbody>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/refresh.png" alt="Refresh icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Refresh archive data</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/data_insight.png" alt="Data Insight icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Open Data Insight</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/post_elog.png" alt="Post to E-Log icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Post to E-Log</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/save.png" alt="Save icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Save workspace</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/print.png" alt="Print icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Print</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/import.png" alt="Import icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Import workspace</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/export_csv.png" alt="Export CSV icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Export CSV</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/export_png.png" alt="Export PNG icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Export PNG</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/theme.png" alt="Theme icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Switch between light and dark mode</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/report_bug.png" alt="Report a bug icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Report a bug</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/docs.png" alt="Docs icon" width="40"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Open the documentation</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/fullscreen.png" alt="Fullscreen icon" width="20"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Show the plot fullscreen</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/detach.png" alt="Detach icon" width="20"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Detach the plot to its own window</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/close_plot.png" alt="Close plot icon" width="20"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Close the plot</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/tab_view.png" alt="Tab view icon" width="28"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Tab view</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/grid_view.png" alt="Grid view icon" width="28"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Grid view</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;"><img src="../images/icons/add_plot.png" alt="Add plot icon" width="28"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle; border-bottom:1px solid #eee;">Add a plot</td></tr>
    <tr><td style="text-align:center; padding:0.4rem 1.5rem; vertical-align:middle;"><img src="../images/icons/delete.png" alt="Delete icon" width="20"></td><td style="padding:0.4rem 1.5rem; vertical-align:middle;">Remove the trace or drawing (on its card)</td></tr>
  </tbody>
</table>

---

## Dark Mode

Click the sun/moon icon in the actions bar (++option+t++ / ++alt+t++) to switch between dark and light mode. Your choice is saved in the browser and used on future visits. Plots with the default background follow the theme; a plot with a custom **Background color** keeps it.

---

## When Part of Trace Fails

If one part of the window runs into an error, only that part stops: the **Signals** list, the plot-wide sections, the plot area or a single plot, a fullscreen or detached plot, or Data Insight. It shows the error message with **Try again**, which redraws just that part, and **Reload**, which reloads the page. The rest of Trace keeps working, so you can still save your workspace first. Data Insight also offers **Close Data Insight**.

The **Signals** list and the plot-wide sections also try again by themselves when you switch plots, select something else, or open a workspace.

---

## Getting Help

Click the bug icon in the actions bar to report a problem or request a feature. See [Support and Contact Information](../index.md#support-and-contact-information) for what to include.
