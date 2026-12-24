# DotPlot Accessibility

Each observation and estimate drawn in the plot is one focusable SVG target when there are no more than `maximumInteractivePoints`. Its accessible name holds the series, category and value, with the low and high ends for an estimate. An open chevron at the plot's edge is a visual sign that an interval is cut there; the real ends are in the name and the table. Tab moves between targets, the arrow keys step through them from the start of the plot, Home and End jump to the first and last, and Escape clears the readout. Past the limit there are no targets, and the chart says to use the data table.

The data table has one row for each observation and estimate of the visible series, including any outside the value axis limits. Those are drawn as triangles at the edge of the plot, differ from dots by shape without color, and take focus like any other value, with `above the axis` or `below the axis` in their names.

Several series in one category are told apart by color and by side-by-side order, the same order as the legend; the readout and the table name the series. In forced colors the marks use the system text color, so order and names are what separate series. When the plot holds more categories than fit, it scrolls sideways, and with no targets it takes a tab stop of its own.

## Rendering review

The plot's positions are percentages and its labels are HTML at the theme's text size, so server HTML fits a narrow screen without scaling text. Long category names wrap within their column. The plot keeps the left-to-right order of the other charts in right-to-left documents.
