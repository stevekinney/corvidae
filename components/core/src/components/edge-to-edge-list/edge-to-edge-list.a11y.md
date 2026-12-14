# EdgeToEdgeList accessibility

## Pattern

EdgeToEdgeList is a layout wrapper. It adds no role, name or keyboard behavior, and it does not change reading order or focus order.

Purpose: Runs a list out to both screen edges on a phone while its rows keep their content on the page's gutter.

## Use when

- A DataList, or a Skeleton list placeholder, sits inside a page with an inline gutter and should reach the screen edges below 640px.

## Avoid when

- The list should stay inside the page gutter at every width.

## Keyboard and focus

The wrapper is not focusable and adds no tab stops. Focus rings on the list's rows are drawn by the rows themselves.

## Screen reader behavior

The wrapper is a plain `div` with no role, so assistive technology reads the list inside it unchanged.
