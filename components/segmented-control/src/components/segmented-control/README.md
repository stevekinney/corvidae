# SegmentedControl

Compact segmented selector for a small fixed set of options, including bindable selections and route-backed navigation links.

## Usage

```svelte
<script lang="ts">
  import { Segment } from '@lostgradient/cinder';
  import { SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="view-filter" label="View filter" variant="navigation">
  <Segment href="/costs?source=actual" current>Actual</Segment>
  <Segment href="/costs?source=forecast">Forecast</Segment>
</SegmentedControl>
```

## Width and selection

A SegmentedControl is as wide as its options and no wider: it never stretches to fill a grid cell or a column, and its options never wrap onto a second line. When its options do not fit the room it has, a horizontal control falls back to a stacked radio list, one full-width option per row, so no option is clipped mid-word; it is the attached row again once the room fits them. A `density="toolbar"` control never stacks: a toolbar is one row and owns its own overflow. The arrow keys reach every option in both forms. `fullWidth` is the one explicit opt-in that spans the container.

The selected (or pressed) segment is a raised pill with a 1px ring in the control tier (`--cinder-border-control`), so the selection clears 3:1 against the track in both themes; the `segmented-control:selected-indicator:*` contrast pairings hold it there. A horizontal control follows the painted height of a Button of the same size. Under a coarse pointer, each horizontal option's 44px hit area stays inside the scroll box and takes no layout space. The selected tab in a tablist draws its indicator in place of the extended hit area. A stacked control's rows keep a list row's minimum.

## Lines between options

An attached control draws a short line between two unchosen neighbours. `divided={false}` draws none, in any state, size or direction, and leaves the track, the options' size and place, their padding and their touch targets as they are. Forced colors then draws one outline around the group instead of one on each option, and fills the chosen option. A detached control has no line either way: each option is its own outlined button.

```svelte
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="view" label="View" value="list" divided={false}>
  <Segment value="list">List</Segment>
  <Segment value="map">Map</Segment>
  <Segment value="week">Week</Segment>
</SegmentedControl>
```

## Compact spacing

An attached horizontal option pads 12px inline at `sm` and `md`, which keeps a label off the separator between options. `spacing="compact"` pads `--cinder-space-2` (8px) instead, so a few short labels fit one row on a phone, such as the six tabs of a run page in a `variant="navigation"` control with `density="toolbar"`. It is an explicit prop and never something the control decides from its width, so a page can predict where its labels sit. Detached, vertical and `lg` options keep their own padding, and the resolved value is carried as `data-cinder-spacing` (`default` or `compact`). Compact only narrows the padding: a control still scrolls sideways when its options do not fit even at 8px.

```svelte
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl
  id="run-tabs"
  label="Run sections"
  variant="navigation"
  density="toolbar"
  spacing="compact"
>
  <Segment href="#now" current>Now</Segment>
  <Segment href="#history">History</Segment>
  <Segment href="#failure">Failure</Segment>
</SegmentedControl>
```

## Option text size and color

`--cinder-segmented-control-font-size` sizes the options at every `size`, and `--cinder-segmented-control-option-color` colors an option that is neither selected nor disabled. Set either on the control or an ancestor. Hovered, selected, disabled and forced-colors options keep their own colors, and so do the labels on a `PageHeader` `accent` or `night` band. Stacked rows follow both, and grow with the size. The `Select` of `overflow="select"` follows neither.

Give the size in `rem` or `px`: `em` and `%` compound in stacked rows. An empty or invalid size does not fall back to the default: the options take the page's text size. `initial` resets it.

```css
.filters {
  --cinder-segmented-control-font-size: 0.875rem;
  --cinder-segmented-control-option-color: var(--cinder-text-default);
}
```

## Disabled options

Keep an unavailable choice visible when people need to know it exists. Add a note or use `aria-describedby` to explain why it is unavailable.

In attached and detached horizontal controls, an idle disabled option pairs disabled text with a flat `--cinder-fill-disabled` background. A selected disabled option keeps its raised pill. A disabled tab or navigation option uses disabled text on a transparent background.

## Overflow to a Select

`overflow="select"` keeps every option on screen when the segments are wider than the room the control has, such as four long choices on a phone. The control then draws the same options as a `Select` with the same accessible name, the same value and the same change callback, and returns to the strip when the room is there again. The strip stays in the document, out of sight and out of reach (`aria-hidden`, `inert`), so the control knows how wide the segments are by themselves and the choice never flips back and forth on its own: it measures the strip against the room its parent gives it, and showing the Select changes neither. It applies to a single-choice `radiogroup`; a tab list, a navigation and a multiple selection ignore it, because each is something a Select does not hold. Without the prop (`scroll`, the default) a control that does not fit scrolls sideways, as before.

```svelte
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="then" label="Then" value="webhook" overflow="select">
  <Segment value="webhook">Send a webhook</Segment>
  <Segment value="workflow">Start a workflow</Segment>
  <Segment value="notify">Notify me</Segment>
  <Segment value="plugin">Run an action from a plugin</Segment>
</SegmentedControl>
```

## In a form

`name` puts the choice in the surrounding form: `name=<value>` for one choice, and one entry per chosen value with `selectionMode="multiple"`. It has no effect on a single-choice `navigation` or `tablist`, which pick a place or a panel and not a value.

A named option is a `<label>` around a native radio button or checkbox, which has the role, the state and the focus, before the script arrives and after it. A page that never hydrates lets a person change it and submit the change, by pointer, by the arrow keys between radios and by Space on checkboxes. A choice made before the script arrives is kept, and `onValueChange` is called once for a single choice.

A lookup by role finds the inputs: `getByRole('radio', { name: 'List' })`, or `checkbox` with `selectionMode="multiple"`, where an unnamed option is a button with `aria-pressed`. Read `checked` on the input. A `Segment`'s `class`, `style`, `id` and `data-*` attributes are on the label; its `aria-*` attributes, `title`, `onfocus` and `onblur` are on the input.

Single-choice controls that share a `name` in one form, or outside any form on one page, are one radio group, as with `RadioGroup`: only one of them keeps a choice, Tab stops at one, and the form sends one value. Give each its own name. With `selectionMode="multiple"` the entries submit in the order the options are drawn.

## Tabs without a script

A tab `Segment` (`variant="tablist"`) is a link to the panel its `controls` names. A click selects the tab and leaves the address alone, a click with a modifier key follows the link, and a tab without `controls`, or a disabled one, is not a link. On a page that never hydrates, following the link shows that panel, if you wrote it as below; the panel shown at first stays, and the selected style does not move. A panel the address names when the control mounts selects its tab, and `onValueChange` is called once.

The panels are yours. Hide the others with `hidden="until-found"`, not with plain `hidden`, select a panel's tab on `beforematch`, and put the panels in a container with no `gap`, because a closed `until-found` panel still counts as a grid or flex item.

```svelte
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';

  let view = $state('editor');
</script>

<SegmentedControl id="view" label="View" variant="tablist" bind:value={view}>
  <Segment id="editor-tab" value="editor" controls="editor-panel">Editor</Segment>
  <Segment id="diff-tab" value="diff" controls="diff-panel">Diff</Segment>
</SegmentedControl>

<div>
  <div
    id="editor-panel"
    role="tabpanel"
    aria-labelledby="editor-tab"
    hidden={view === 'editor' ? undefined : 'until-found'}
    onbeforematch={() => (view = 'editor')}
  >
    The editor.
  </div>
  <div
    id="diff-panel"
    role="tabpanel"
    aria-labelledby="diff-tab"
    hidden={view === 'diff' ? undefined : 'until-found'}
    onbeforematch={() => (view = 'diff')}
  >
    The differences.
  </div>
</div>
```

## Counts

A `Segment` takes a `count`, drawn after its label in a muted, tabular figure ("Waiting on you 2"). The count is part of the segment's accessible name ("Waiting on you, 2"), and zero still shows ("Running 0"). Only `undefined` hides it.

```svelte
<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="status" label="Status" selectionMode="single" value="all">
  <Segment value="all" count={19}>All</Segment>
  <Segment value="waiting" count={2}>Waiting on you</Segment>
</SegmentedControl>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-segmented-control`. |
| `density` | `"toolbar"` | no | — | Opt the control into compact toolbar sizing so it lines up cleanly with sibling `Button` (size="sm"), `Chip` (density="toolbar"), and other toolbar elements. Toolbar density is the compact `"sm"` font and padding scale, so the resolved size (`data-cinder-size`) is `"sm"` and the control's outer height is `--cinder-control-height-sm`. It cannot be combined with `size`. |
| `description` | `string` | no | — | Helper text under the control, wired into the group's `aria-describedby`. |
| `detached` | `boolean` | no | — | Render segments as detached individual buttons instead of a unified strip. |
| `disabled` | `boolean` | no | — | Disable the whole control. |
| `divided` | `boolean` | no | `true` | Draws a short line between two unchosen neighbours of an attached control. Set `false` for no line between options in any state, size or direction; the options keep their size and place, and forced colors draws one outline around the group in place of one on each option. A detached control draws no such line either way. |
| `error` | `string` | no | — | Validation error under the control, with a warning glyph; sets `aria-invalid="true"` on the group. |
| `fullWidth` | `boolean` | no | — | Stretch the control to fill available width. |
| `id` | `string` | yes | — | Unique identifier for the control. |
| `label` | `string` | yes | — | Accessible label for the group. |
| `labelVisible` | `boolean` | no | `true` | Whether the label is visibly rendered. Set `false` to visually hide it while keeping it available to assistive technology. |
| `name` | `string` | no | — | Native form field name, carried by a radio button or checkbox in each option. Give each single-choice control its own. |
| `note` | `string` | no | — | Neutral explanation under the helper text, wired into `aria-describedby`. Not an error and not a warning. |
| `orientation` | `"horizontal"` \| `"vertical"` | no | — | Layout orientation. |
| `overflow` | `"scroll"` \| `"select"` | no | `"scroll"` | What the control does when its segments are wider than the room it has (COR-2181). `scroll` (the default) keeps the strip and lets it scroll sideways, as it always has. `select` draws the same options as a Select with the same accessible name, so every option stays on screen on a phone; the segments stay in the document, hidden, so the control knows how much room they need and returns to the strip when the room is there. It applies to a single-choice `radiogroup` only. |
| `selectionMode` | `"single"` \| `"multiple"` | no | — | Selection mode. `"single"` allows exactly one segment to be selected at a time; `"multiple"` allows any number of segments to be selected simultaneously. Default `"single"`. |
| `selectionRequired` | `boolean` | no | `true` | When true, clicking the already-selected option is a no-op. When false, clicking the selected option clears value to undefined. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | — | Requested visual size of the control. Defaults to `"md"`. The control's outer height is the shared `--cinder-control-height-*` step for the size (`sm` 28px, `md` 32px, `lg` 40px), the same as a Button or Input of that size. The resolved size is reflected as `data-cinder-size` on the root. `size="md"` option text uses `--cinder-text-sm`; `size="sm"` uses `--cinder-text-xs`; `size="lg"` uses `--cinder-text-sm`. |
| `spacing` | `"default"` \| `"compact"` | no | `"default"` | Inline padding of each option in an attached horizontal control (COR-2794). `default` keeps `--cinder-space-3` (12px) at `sm` and `md`, which holds a label off the separator between options. `compact` pads `--cinder-space-2` (8px) so a few short labels, such as six tabs, fit one row on a phone. It is an explicit prop, never something the control decides from its width, so a page can predict where its labels sit. Detached, vertical and `lg` options keep their own padding; the resolved value is reflected as `data-cinder-spacing` on the root. |
| `variant` | `"radiogroup"` \| `"tablist"` \| `"navigation"` | no | — | ARIA interaction pattern. Use `navigation` for route-backed links. |
| `children` | `(opaque)` | yes | — | Child `<Segment>` elements. Not expressible in JSON Schema; see the component types for the signature. |
| `errorAction` | `(opaque)` | no | — | Rendered after the error message inside the same live region, such as a quiet "Try again". Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Called when the selected value changes (single mode only). Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | no | — | Currently selected value. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
