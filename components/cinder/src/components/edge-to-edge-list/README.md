# EdgeToEdgeList

Layout wrapper that runs a list out to both screen edges below 640px while its rows keep their content on the page's gutter.

## Usage

```svelte
<script lang="ts">
  import { EdgeToEdgeList } from '@lostgradient/cinder';
</script>

<EdgeToEdgeList gutter="var(--cinder-pad-page)">
  <p>Rows</p>
</EdgeToEdgeList>
```

## Props

`EdgeToEdgeList` supports `gutter`, `class`, and `children`.

`gutter` is the page's inline gutter as a CSS length expression and defaults to `var(--cinder-pad-page)`. Below 640px the wrapper takes a negative inline margin of one gutter and sets `--cinder-data-list-inline-inset` to the same length, so a `DataList`'s row hairlines, group headers and insertion strip reach the screen edges while row text stays on the page's edge. A `Skeleton` list placeholder reads the same property. At 640px and wider the wrapper adds nothing.

## Accessibility

EdgeToEdgeList adds no role, name or keyboard behavior. See [the accessibility notes](./edge-to-edge-list.a11y.md).
