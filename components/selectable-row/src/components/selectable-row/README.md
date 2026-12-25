# SelectableRow

Full-width row with a native button or link primary action and independent trailing controls.

The row and its primary action are at least 44px tall on touch, including a condensed row with only a title.

Use `SelectableRow` when activating the main row body opens or selects an item while Rename, menu, or external-link controls need their own Tab stops. The primary action contains the leading, title, description, and metadata regions; `trailingActions` renders beside it rather than inside it, so the resulting HTML never nests interactive elements.

Trailing actions are always visible. `SelectableRow` never hides them until the row is hovered or focused, because a touch screen cannot hover and a keyboard user should not have to find the row first. When a row has more actions than fit beside its text, keep one visible control, such as a `Dropdown` with a `⋯` trigger, rather than revealing the actions on hover.

Choose `ActionRow` when the entire row is one button and its trailing content is non-interactive. Choose `StackedListItem` when the row is static and only its title needs to link.

Pass the `meta` snippet unconditionally. When it renders no text or elements, it takes no room. An empty element such as `<span></span>` still occupies the slot.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { SelectableRow } from '@lostgradient/cinder';

  let opened = $state(0);
  let renamed = $state(0);
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 48rem;">
  <SelectableRow
    selected
    onclick={() => {
      opened += 1;
    }}
  >
    {#snippet leading()}<span aria-hidden="true">●</span>{/snippet}
    {#snippet title()}
      Customer onboarding workflow investigation with a deliberately long session title
    {/snippet}
    {#snippet description()}Inspect the active workflow execution and event history.{/snippet}
    {#snippet meta()}Running, Updated 2 minutes ago{/snippet}
    {#snippet trailingActions()}
      <Button
        size="sm"
        onclick={() => {
          renamed += 1;
        }}>Rename</Button
      >
      <Button
        size="sm"
        href="https://example.com/temporal/session"
        target="_blank"
        rel="noopener noreferrer">Temporal Web</Button
      >
    {/snippet}
  </SelectableRow>

  <output data-testid="selectable-row-activation-counts">
    Opened {opened} times; renamed {renamed} times.
  </output>
</div>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `clampDescription` | `boolean` | no | `true` | Holds the description to two lines with an ellipsis, so a long one does not make the row grow. Set `false` to show the whole description. |
| `class` | `string` | no | — | Additional classes merged with `.cinder-selectable-row`. |
| `currentValue` | `"page"` \| `"step"` \| `"location"` \| `"date"` \| `"time"` \| `"true"` | no | `"true"` | `aria-current` value emitted for a selected link or a selected button using `selectedState="current"`. |
| `density` | `"comfortable"` \| `"condensed"` | no | `"comfortable"` | Density token surfaced as `data-cinder-density`. |
| `href` | `string` | no | — | Destination that renders the primary action as a native anchor. |
| `layout` | `"default"` \| `"status"` | no | `"default"` | Visual arrangement of the primary content. `status` uses a compact two-line status-first grid. |
| `rel` | `string` \| `null` | no | — | `rel` forwarded to the primary anchor and de-duplicated case-insensitively; `noopener noreferrer` is merged when `target="_blank"`. |
| `selected` | `boolean` | no | `false` | Whether the primary action represents the selected or current row. |
| `selectedIndicator` | `"bar"` \| `"tint"` | no | `"bar"` | How a selected row is drawn: `bar` is the tint with an accent bar at the inline start, `tint` is the tint alone, with a system-color border under forced colors. |
| `selectedState` | `"pressed"` \| `"current"` | no | `"pressed"` | Accessible state mapping for selected button rows. Links always use `aria-current`. |
| `style` | `string` | no | — | Inline style string applied to the `.cinder-selectable-row` root. |
| `type` | `"button"` \| `"submit"` \| `"reset"` | no | `"button"` | Native button type. |
| `description` | `(opaque)` | no | — | Secondary description below the title. Not expressible in JSON Schema; see the component types for the signature. |
| `leading` | `(opaque)` | no | — | Leading visual such as an icon, avatar, marker, or status dot. Not expressible in JSON Schema; see the component types for the signature. |
| `meta` | `(opaque)` | no | — | Tertiary metadata such as a timestamp, status, or compact badge. Not expressible in JSON Schema; see the component types for the signature. |
| `onclick` | `(opaque)` | no | — | Called when the native primary button activates. Optional for submit and reset buttons. Not expressible in JSON Schema; see the component types for the signature. |
| `status` | `(opaque)` | no | — | Status content in the fixed leading column of a `layout="status"` row. Not expressible in JSON Schema; see the component types for the signature. |
| `target` | `(opaque)` | no | — | Browsing context for the primary anchor. `_blank` merges `noopener noreferrer` into `rel`. Not expressible in JSON Schema; see the component types for the signature. |
| `time` | `(opaque)` | no | — | Timestamp or other short trailing text on the first line of a `layout="status"` row. Not expressible in JSON Schema; see the component types for the signature. |
| `title` | `(opaque)` | yes | — | Primary row label. Required. Not expressible in JSON Schema; see the component types for the signature. |
| `trailingActions` | `(opaque)` | no | — | Independent controls rendered as siblings after the primary action. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

Override these variables on the `SelectableRow` root with the `style` prop or a stylesheet rule targeting a custom class.

<!-- generated:variables:start -->

- `--cinder-selectable-row-column-gap`
- `--cinder-selectable-row-content-gap`
- `--cinder-selectable-row-leading-gap`
- `--cinder-selectable-row-padding-block`
- `--cinder-selectable-row-padding-inline`
- `--cinder-selectable-row-trailing-actions-gap`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
