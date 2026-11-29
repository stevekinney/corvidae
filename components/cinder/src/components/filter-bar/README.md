# FilterBar

A single-row filtering toolbar for list views: status segments with counts, facets drawn as selects or chips, and a search field. It never wraps. It folds by width instead: the segments become a "Status: All 19" select, the search becomes an icon button, and on a phone only the select and a Filter menu remain.

## Overview

`FilterBar` composes `SegmentedControl`, `Select`, `Popover`, `Chip` and `SearchField` into one accessible filtering surface. It owns no routing, persistence or data fetching: it emits change events, and the consumer owns the filter state and the data.

The bar has four kinds of facet, and each is a single control in the row, except a `toggle` or `custom` facet with `menuOnly: true`, which is a checkbox row of the Filter menu in every layout (opened by one icon button) and shows in the row only as a removable chip while its filter is applied:

- **`select`**: an always-visible single-choice select that reads "Kind: All". The value is on the control, so it never becomes a chip. Use it for a short list the person switches between, such as a memory list's kind and writer.
- **`choice`**: an add-facet chip ("+ Started by") that opens a popover. With `multiple` (the default) the popover is a titled list of checkboxes with a count at the end of each row and a footer that reads "Matches any selected" beside a Clear link. With `multiple: false` it is a list of radio rows. A facet with a value becomes a tinted chip that reads "Started by: Chats, Goals" with an x that removes it.
- **`toggle`**: a chip that is on or off, with a dot and a count ("Missed runs 1"). It sits beside the segments for a warning filter that is not a segment, because a row can be both in a segment and in the filter. `menuOnly` (default `false`) keeps it out of the row.
- **`custom`**: a consumer-supplied snippet for a control that cannot be expressed as a list, such as a date-range picker. `menuOnly` (default `false`) keeps it out of the row.

## Layouts

The layout is chosen in script, because the controls that disappear move into a menu. The server has no viewport and measures nothing, so its markup is the wide form, wrapped so the bar never overflows at any width, until the client measures the row: the root carries `data-cinder-measured` from that point and never in server markup.

| Layout | When | What it draws |
| --- | --- | --- |
| `wide` | Viewport 1024px and wider, and the bar's row holds every control | The segments, the facet controls, and the search field at the end of the row. |
| `search-folded` | The bar's own row cannot hold the wide form (the viewport never asks for it) | The segments and the facet controls as in `wide`, and the search as an icon button that opens a popover. Search folds away before the segments do. |
| `medium` | Viewport 640px to 1023px | The segments folded into a "Status: All 19" select and the search as an icon button that opens a popover. The facet chips stay in the row while they fit. When the row cannot hold them, the unapplied choice and toggle chips (not `menuOnly` ones) move one at a time into a Filter menu behind an icon button, first in `foldOrder` order (list the least used first) and then from the end of the facet list. A chip with an applied filter never moves, and the bar folds to `narrow` only after every unapplied chip has moved. |
| `narrow` | Viewport under 640px | Only the Status select and a Filter button. The Filter menu lists every facet and Search, and a row opens its options in place. |

### The Filter menu

Both the narrow menu and the medium menu (the chips folded out of the row, and the `menuOnly` facets) draw one row per facet:

- A choice, select or custom facet is a row that opens its controls in place. While it has an applied filter its row shows the summary, and a remove button beside the row ("Remove filter: Region: Europe") calls `onFilterRemove` in one tap without opening the row. The button's 44px touch target is a hit area that takes no layout space, so an applied row is as tall as one with no value.
- A toggle facet is one checkbox row, with nothing to open: one tap turns it on (`onFacetChange(key, 'true')`) and another turns it off (`onFacetChange(key, '')`). It has no remove button, because its checkbox is the control.
- Each applied filter is named once. An `AppliedFilter`'s `key` is its facet's key, so its value is on that facet's row. A filter whose key no facet owns draws as a row of its own, with the same remove button, after the facets. A filter keyed differently from the facet it was meant for is therefore a row beside that facet's row, not a duplicate of it.
- The menu button is unset by default: the narrow form's reads "Filter", and the medium form's is an icon alone named "Filter", so a bar that does not ask keeps the room the icon gives it. Pass `menuLabel` ("Add filter") to name it visibly. Both forms then draw the funnel icon, the label and the applied count (an `aria-hidden` badge), and the accessible name is the label, or the label followed by ", 2 applied" while filters are applied. Use it when the button is how a person adds a filter and must stay on screen with a name, as a bar whose chips are mostly folded away.
- With `appliedPlacement="leading"` the narrow menu lists the applied rows first, in `appliedFilters` order (the filters no facet draws among them), then the facets that have no value in `facets` order, then Search.

The bar also measures its own row, so a wide viewport beside a wide sidebar steps down instead of overflowing: it takes the narrower of what the viewport asks for and the widest form whose drawn controls fit, with the search field at no less than its 11rem basis. The fit is read from the rendered row (the far edge of its last control against its width, never its `scrollWidth`, which also counts a hit area drawn past a control's box), never estimated from the length of the labels, and it is decided after the DOM updates and before the browser paints, so a form that does not fit is never seen. A form it has not drawn with the current labels, counts and chips is drawn once to be measured, except while focus or an open popup is inside the bar, so a count that changes under an open Status select does not remount it; the bar measures again when focus leaves. Wherever the row has no layout to measure (a hidden bar, or a DOM with no layout), the viewport alone decides. On the server there is no viewport either, so it draws the wide controls, wrapped (the controls wrap onto further lines, and the search field takes its own line when the row is full instead of shrinking to nothing, and the segments scroll inside their own box when they are wider than a line), until the client measures and `data-cinder-measured` marks that point; a bar drawn that way is replaced by the measured form on hydration. Pass `layout` to force one. A bar with no segments, chips or toggles (selects and a search field alone) has nothing to fold, so it keeps one form and stacks its controls in one column inside a narrow container, as a list pane's filters do.

An applied choice chip is drawn after the chips still waiting for a value, whatever order the facets are listed in, in the DOM as well as on screen. The facets are one keyed list, so a chip that gains a value moves without remounting and its popover stays open. An applied filter that no facet draws (a window a link put in the address) still gets a removable chip, and in the narrow form a row in the Filter menu.

## Usage

```svelte
<script lang="ts">
  import { FilterBar } from '@lostgradient/cinder';
  import type { AppliedFilter, FacetDefinition } from '@lostgradient/cinder';

  const segments = [
    { value: 'all', label: 'All', count: 19 },
    { value: 'waiting', label: 'Waiting on you', count: 2 },
    { value: 'done', label: 'Done', count: 15 },
    { value: 'failed', label: 'Failed', count: 1 },
  ];

  const facets: FacetDefinition[] = [
    {
      type: 'choice',
      key: 'startedBy',
      label: 'Started by',
      options: [
        { value: 'chats', label: 'Chats', count: 5 },
        { value: 'goals', label: 'Goals', count: 8 },
      ],
    },
    {
      type: 'choice',
      key: 'agent',
      label: 'Agent',
      multiple: false,
      options: [{ value: 'tool-runner', label: 'Tool runner' }],
    },
  ];

  let segmentValue = $state('all');
  let appliedFilters = $state<AppliedFilter[]>([]);
  let searchQuery = $state('');

  function setFilter(key: string, values: readonly string[]) {
    const rest = appliedFilters.filter((filter) => filter.key !== key);
    appliedFilters =
      values.length === 0 ? rest : [...rest, { key, label: key, value: values.join(','), values }];
  }
</script>

<FilterBar
  aria-label="Run filters"
  {segments}
  segmentsLabel="Status"
  {segmentValue}
  {facets}
  {appliedFilters}
  {searchQuery}
  searchPlaceholder="Search runs"
  onSegmentChange={(value) => (segmentValue = value)}
  onSearchChange={(query) => (searchQuery = query)}
  onFacetChange={(key, value) => setFilter(key, value === '' ? [] : [value])}
  onFacetValuesChange={setFilter}
  onFilterRemove={(key) => setFilter(key, [])}
/>
```

Segment values must not be empty, and a segment's `count` is part of its accessible name ("Waiting on you, 2"). Zero is shown ("Running 0"); `'pending'` draws a dash.

### Naming the segments

A bar that draws segments names them with `segmentsLabel`, which is required whenever `segments` is passed (an empty array included) and has no default. The label is the radio group's accessible name and the prefix of the collapsed select ("Show: All 19"). Pass `"Status"` when the segments are run or record states, and a label that says what they choose otherwise. A bar with no segments takes no label. The types make the two props a pair, so a value typed `readonly FilterSegment[] | undefined` has to be narrowed, or both props passed conditionally, and an untyped caller that passes segments without a name gets `FilterBar requires a non-empty segmentsLabel when segments are passed.`

### Applied filters first

By default (`appliedPlacement="trailing"`, design row 53i) the chips still waiting for a value come first and an applied choice chip follows them, so a facet's place does not depend on whether it has a value. Pass `appliedPlacement="leading"` for a row that reads in the order the query was built. The row's children are then, in this order, in the DOM and not by CSS `order`:

- every applied filter that is drawn as a chip (an applied choice chip, an applied toggle chip, an applied filter no facet draws, an applied `menuOnly` facet), in `appliedFilters` order, so a filter that is newly applied lands where `appliedFilters` puts it;
- the add chips still waiting for a value (choice and toggle), in `facets` order;
- the select and custom facets, in `facets` order. A select or custom facet keeps its value on its own control, so it is not an applied chip. List a custom "Add filter" control last in `facets` to keep it last in the row.

The root carries `data-cinder-applied-placement="leading"` in that case. The Filter menu button keeps its place, folding is unchanged (an applied chip never folds), and a chip that gains a value moves to its place without remounting, so its open popover stays with it.

### Search position

A bar with segments, chips or toggles puts its search field at the end of the row. A bar of selects alone starts with it. Pass `searchPosition` to choose.

### Custom facet

Use `type: 'custom'` with a `control` snippet for any facet that cannot be expressed as a list. In the narrow layout it is drawn inside the Filter menu, under its label.

```svelte
<script lang="ts">
  import { FilterBar } from '@lostgradient/cinder';
</script>

{#snippet dateRangeControl({
  value,
  onValueChange,
}: {
  value: string;
  onValueChange: (v: string) => void;
  disabled: boolean;
})}
  <!-- render your date-range control here; call onValueChange(value) on selection -->
{/snippet}

<FilterBar
  aria-label="Order filters"
  facets={[
    {
      type: 'custom',
      key: 'dateRange',
      label: 'Date range',
      control: dateRangeControl,
    },
  ]}
/>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appliedPlacement` | `"trailing"` \| `"leading"` | no | — | Where the applied filters are drawn in the row. `trailing` (the default) is design row 53i of the agreed canvas: the chips still waiting for a value come first, then each applied choice chip, so a facet's place does not depend on whether it has a value. `leading` reads in the order a person built the query: every applied filter drawn as a chip (an applied choice or toggle chip, an applied filter no facet draws, an applied `menuOnly` facet) first, in the order of `appliedFilters`; then the add chips still waiting for a value (choice and toggle), in `facets` order; then the select and custom facets, in `facets` order. A select or custom facet keeps its value on its own control, so it is not an applied chip. The Filter menu button keeps its place, and folding is unchanged. The narrow form's Filter menu lists the applied rows first in the same order. Carried on the root as `data-cinder-applied-placement` only when `leading`. |
| `aria-label` | `string` | no | — | Defines a string value that labels the current element. |
| `class` | `string` | no | — | Additional CSS classes applied to the root element. |
| `disabled` | `boolean` | no | — | When true, all filter controls and chips are disabled. |
| `foldOrder` | `string`[] | no | — | The keys of the choice and toggle facets, least used first, in the order their chips move into a Filter menu when the medium form cannot hold them. A chip with an applied filter never moves, so a filter that is on stays visible and removable; the bar folds to `narrow` only once every unapplied chip has moved. Facets left out fold after those named, from the end of the list. |
| `layout` | `"auto"` \| `"wide"` \| `"search-folded"` \| `"medium"` \| `"narrow"` | no | — | Force a layout. By default the bar follows the viewport (phone under 640px, tablet under 1024px) and narrows further when its own width cannot hold the wider form. |
| `menuLabel` | `string` | no | — | Names the Filter menu button visibly ("Add filter"). Unset (the default), the narrow form's button reads "Filter" and the medium form's is an icon alone named "Filter", so a bar that does not ask keeps the room the icon gives it. Set, both forms show the funnel icon, this text and the applied count, and the accessible name is this text, or this text followed by ", 2 applied" while filters are applied. |
| `searchAriaLabel` | `string` | no | — | Accessible label for the search input. Defaults to 'Search'. |
| `searchPlaceholder` | `string` | no | — | Placeholder text shown in the search field. |
| `searchPosition` | `"start"` \| `"end"` | no | — | Which end of the row the search field sits at. A bar with segments or chips puts it at the `end`; a bar of selects alone puts it at the `start`. |
| `searchQuery` | `string` | no | — | Current text search query. When provided, the search field is controlled. |
| `searchVisible` | `boolean` | no | — | Whether to render the search field. Defaults to `true`. |
| `segmentsLabel` | `string` | no | — | Accessible name of the segments and the prefix before the value in the collapsed select. Required whenever `segments` is passed; it has no default. |
| `segmentValue` | `string` | no | — | The chosen segment's value. Defaults to the first segment. |
| `appliedFilters` | `(opaque)` | no | — | The facets that have a value. A select facet reads its value here, a choice facet draws a tinted chip for its entry, and a toggle facet is on while it has an entry. Controlled by the consumer; each entry is a key/value/label triple. Not expressible in JSON Schema; see the component types for the signature. |
| `facets` | `(opaque)` | no | — | Facet definitions rendered as filter controls. Each entry is a select, a choice, a toggle or a custom snippet-driven facet. Not expressible in JSON Schema; see the component types for the signature. |
| `onFacetChange` | `(opaque)` | no | — | Fires when a select, single choice, toggle or custom facet changes, with the facet key and the new value. A cleared facet reports an empty string. Not expressible in JSON Schema; see the component types for the signature. |
| `onFacetValuesChange` | `(opaque)` | no | — | Fires when a multiple choice facet changes, with the facet key and every chosen value. Not expressible in JSON Schema; see the component types for the signature. |
| `onFilterRemove` | `(opaque)` | no | — | Fires when an applied filter chip is removed. Not expressible in JSON Schema; see the component types for the signature. |
| `onSearchChange` | `(opaque)` | no | — | Fires when the search query changes. Not expressible in JSON Schema; see the component types for the signature. |
| `onSegmentChange` | `(opaque)` | no | — | Fires when a segment is chosen. Not expressible in JSON Schema; see the component types for the signature. |
| `segments` | `(opaque)` | no | — | Segments drawn first in the row ("All 19", "Waiting on you 2"). The first is the default. Below the wide layout they collapse to one select reading "Show: All 19", the prefix being `segmentsLabel`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

<!-- generated:subcomponents:end -->

## Types

```ts
import type { Snippet } from 'svelte';

type FacetOption = { value: string; label: string; disabled?: boolean; count?: number };

// "Kind: All": an always-visible single-choice select.
type SelectFacet = {
  type: 'select';
  key: string;
  label: string;
  placeholder?: string; // the row that clears it; defaults to "All"
  options: readonly FacetOption[];
  disabled?: boolean;
};

// "+ Started by": an add-facet chip that opens a popover of options.
type ChoiceFacet = {
  type: 'choice';
  key: string;
  label: string;
  title?: string;
  options: readonly FacetOption[];
  multiple?: boolean; // default true: checkboxes, reported through onFacetValuesChange
  matchLabel?: string; // default "Matches any selected"
  disabled?: boolean;
};

// "Missed runs 1": a chip that is on or off.
type ToggleFacet = {
  type: 'toggle';
  key: string;
  label: string;
  count?: number;
  tone?: 'warning' | 'danger' | 'info' | 'success' | 'neutral';
  menuOnly?: boolean; // default false: keeps the chip out of the row; a checkbox row of the Filter menu in every layout, shown in the row as a removable chip while applied
  disabled?: boolean;
};

type CustomFacet = {
  type: 'custom';
  key: string;
  label: string;
  menuOnly?: boolean; // default false: keeps the control out of the row; a row of the Filter menu in every layout, shown in the row as a removable chip while applied
  control: Snippet<[{ value: string; onValueChange: (value: string) => void; disabled: boolean }]>;
};

type AppliedFilter = {
  key: string; // is its facet's key; a filter that matches no facet draws as a row of its own
  value: string; // the chosen value; a multiple choice facet joins its values with a comma
  label: string; // the facet's label
  values?: readonly string[]; // the chosen values of a multiple choice facet; wins over `value`
};

type FilterSegment = {
  value: string;
  label: string;
  count?: number | 'pending';
  disabled?: boolean;
};
```

## Accessibility

`FilterBar` uses `role="search"` on the root element to expose the filtering surface as a landmark. Consumers should provide a meaningful `aria-label` prop (for example `"Run filters"`) so screen reader users can navigate to it by landmark.

The segments are a radio group named by `segmentsLabel`, and each count is part of its segment's name. A chip's label button opens a dialog named by the facet's title; its x is a separate button named "Remove filter: Started by: Chats, Goals". The Filter button names how many filters are applied. A `role="status"` live region (polite) always stays in the DOM and announces the active filter count and each value whenever `appliedFilters` changes.

See `filter-bar.a11y.md` for the full keyboard and pointer interaction model.
