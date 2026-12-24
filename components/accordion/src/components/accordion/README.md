# Accordion

A vertically stacked set of disclosure regions. The `Accordion` parent owns expansion state and provides a context the `AccordionItem` children read.

## Usage

`Accordion` is a compound component. Import the parent and compose `Accordion.Item` via the namespace API.

```svelte
<script lang="ts">
  import { Accordion } from '@lostgradient/cinder';

  let expandedIds = $state<string[]>([]);
</script>

<Accordion bind:expandedIds multiple>
  <Accordion.Item id="one" title="One">First panel content.</Accordion.Item>
  <Accordion.Item id="two" title="Two">Second panel content.</Accordion.Item>
</Accordion>
```

The leaf is also a named export of `@lostgradient/cinder`.

Item headings default to `h3`. If the accordion sits under an `h3` group heading, set `headingLevel={4}` on `Accordion` so its items render `h4` headings. Set `headingLevel` on an individual item to override the group level for that item.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional CSS class merged with `.cinder-accordion`. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | `3` | Heading level inherited by items without an explicit level. |
| `multiple` | `boolean` | no | `false` | When true, multiple items may be expanded simultaneously. |
| `children` | `(opaque)` | yes | — | AccordionItem children. Not expressible in JSON Schema; see the component types for the signature. |
| `onExpandedIdsChange` | `(opaque)` | no | — | Called with the new IDs when a person opens or closes an item. Not called when the parent sets `expandedIds`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

- `Accordion.Item` — child disclosure panel; receives the accordion context via Svelte's context API. See [`accordion-item`](../accordion-item/README.md).

<!-- generated:subcomponents:end -->

## Accordion vs Collapsible

[`Collapsible`](../../../../collapsible/src/components/collapsible/README.md) is the single-panel counterpart to Accordion.

Use Accordion when you have multiple named sections sharing a parent, and opening one may close another. The panels intentionally omit `role="region"` to avoid polluting the page's landmark list — see [accordion.a11y.md](./accordion.a11y.md).

Use [`Collapsible`](../../../../collapsible/src/components/collapsible/README.md) for a single independent disclosure that benefits from a named landmark region, animated open/close, or a trigger label that reacts to state.

### Why AccordionItem does not compose Collapsible

AccordionItem and Collapsible differ in enough dimensions that sharing internals would require adding an `accordion-mode` flag to Collapsible or removing `role="region"` conditionally — either change would alter Collapsible's public API and bleed accordion-specific concerns into a general-purpose primitive. Instead, they share the same visual vocabulary (heading button + chevron icon + panel) while keeping their semantics separate. See [collapsible.a11y.md](../../../../collapsible/src/components/collapsible/collapsible.a11y.md) for a side-by-side comparison.
