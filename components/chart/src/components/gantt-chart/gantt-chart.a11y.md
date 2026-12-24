# GanttChart Accessibility

Every bar is one focusable element whose accessible name holds its name, row, start, end and status. Tab moves between bars in row and start order, the arrow keys step between them, Home and End jump to the first and last, and Escape clears the readout. The data table has one row for each bar with its name, row, start, end and status. There is no limit on the number of bars, and no bar is left out of the tab order.

A status is shown by color and by an icon that the legend names. A bar at least 20 pixels wide holds its icon; a narrower one has it alongside, after the bar or else before it, when its lane has 18 free pixels there. A narrow bar with no room, and every narrow bar before the script runs, shows only its color, so its status is read from its name, readout or table row. When the clocks repeat an hour, tick labels that would read the same also name the zone, such as EDT and EST. Pending and skipped bars share the neutral color. The running spinner is drawn still.

In forced colors the fills give way to system colors: succeeded is filled, failed has a double border, pending is dashed, skipped is dotted and running is solid.

In right-to-left documents the rows and the time axis mirror, so time runs toward the inline end. The arrow keys keep their order in the chart's data, as on the other charts.

## Rendering review

Rows are HTML with bars placed by percentage, so the server's HTML is complete and fits any width. Below 640 pixels of the chart's own width a row's label sits above its bars, and the axis hides only the tick labels that would collide. Before the script runs, a chart that narrow keeps only its end and middle ticks. A bar widened to the 2 pixel minimum may cover the start of the next bar in its lane.
