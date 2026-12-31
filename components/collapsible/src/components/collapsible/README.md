# Collapsible

Single-panel show/hide disclosure — the single-item counterpart to Accordion. A labeled trigger toggles one region, animating its height open and closed with Svelte's native `slide` transition.

## Usage

Uncontrolled — the component owns its state:

```svelte
<script lang="ts">
  import { Collapsible } from '@lostgradient/cinder';
</script>

<Collapsible trigger="Shipping details">
  <p>Orders ship within two business days.</p>
</Collapsible>
```

Controlled — the parent owns the state with `bind:open`:

```svelte
<script lang="ts">
  import { Collapsible } from '@lostgradient/cinder';

  let open = $state(false);
</script>

<Collapsible bind:open trigger="Controlled panel">
  <p>Open state is shared with the parent.</p>
</Collapsible>
```

Flat — a row on the surrounding surface, with no border, no raised trigger, and no horizontal padding. Use it where the page is already a stack of flat rows:

```svelte
<script lang="ts">
  import { Collapsible } from '@lostgradient/cinder';
</script>

<Collapsible variant="flat" trigger="Advanced options">
  <p>Settings most people never change.</p>
</Collapsible>
```

A Collapsible inside another Collapsible's panel is flat by default, so a disclosure never draws a box inside a box. Pass `framed` to keep the bordered card on a nested one.

### State model

`open` is bindable. Without `bind:open`, it seeds local state and can still be updated by parent prop changes, but trigger clicks update local state only. Use `bind:open` (or mirror `onOpenChange` in the parent) when parent and trigger interactions must stay fully synchronized. `onOpenChange` fires on every toggle with the next boolean, so one-way observers stay in sync.

The `trigger` prop is either a string or a snippet receiving `{ open, disabled }`, letting the label react to state (for example, swapping "Show" and "Hide"). Use `triggerAriaLabel` when you need a dedicated accessible name on the internal trigger button. It accepts either a static string or a state-aware function (`({ open, disabled }) => string`) for dynamic labels and stable `getByRole(..., { name })` selectors.

## Accessibility

- The trigger is a native `<summary>` inside a `<details>`, so Enter and Space activation and tab order come from the browser, with or without script. A disabled trigger carries `aria-disabled="true"` and `tabindex="-1"` and takes no pointer events.
- The browser announces the open state of the `<summary>` itself, so it carries no `aria-expanded`. The panel is a `role="region"` labeled by the trigger via `aria-labelledby`.
- Closed content stays in the DOM and in the server HTML, hidden by the closed `<details>`. With `lazy`, the panel mounts only while open and unmounts after the exit animation, and `aria-controls` is emitted only while the panel exists. Each open panel registers as a named `region` landmark — on a page with many open Collapsibles, weigh that against landmark-navigation noise.
- Height animation collapses to zero duration under `prefers-reduced-motion: reduce`, and the chevron rotation transition is disabled in CSS.

For multiple coordinated sections where opening one may close others, use [`Accordion`](../../../../accordion/src/components/accordion/README.md) instead. See [`collapsible.a11y.md`](./collapsible.a11y.md) for a detailed comparison of when to use each pattern.

## Label weight

The trigger's label is semibold in every variant. `--cinder-collapsible-label-font-weight`, on the collapsible or an ancestor, sets its weight.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `animated` | `boolean` | no | `true` | Whether opening and closing uses the slide transition. |
| `chevron` | `"start"` \| `"end"` | no | `"end"` | Where the chevron sits. `'end'` is at the trailing edge and points down, turning over when the disclosure opens. `'start'` is before the label and points right, turning down when it opens. |
| `class` | `string` | no | — | Additional classes merged onto the root element. |
| `disabled` | `boolean` | no | `false` | When true, the trigger cannot be toggled. |
| `framed` | `boolean` | no | `false` | Keeps the frame of a Collapsible that sits inside another Collapsible's panel. Nested, a disclosure is flat by default (a box inside a box reads as clutter); set this to keep the bordered card. It changes nothing for a Collapsible that is not nested. |
| `idBase` | `string` | no | — | Base used to derive the trigger, label, and panel ARIA ids. Auto-generated when omitted. |
| `labelClass` | `string` | no | — | Additional class names applied to the trigger label wrapper. |
| `lazy` | `boolean` | no | `false` | Mounts the panel content only while open and unmounts it after the exit animation. |
| `open` | `boolean` | no | `false` | Bindable open state. Without `bind:open`, this seeds local state and can be updated by parent prop changes. Use `bind:open` for full parent/trigger synchronization. |
| `trigger` | `string` | yes | — | Trigger label text. (The snippet form is template-only; see the type above.) |
| `triggerAriaLabel` | `string` | no | — | Accessible name override for the trigger button. The runtime prop also accepts a state-aware function (`{ open, disabled } => string`), but JSON Schema can only model the string variant. |
| `triggerClass` | `string` | no | — | Additional class names applied to the disclosure trigger button. |
| `variant` | `"default"` \| `"flat"` \| `"disclosure"` | no | `"default"` | Visual treatment. `'default'` is a bordered card with a raised trigger. `'flat'` drops the border, the raised trigger background, and the horizontal padding, so the disclosure reads as a row on the surrounding surface. Its trigger label is semibold. |
| `children` | `(opaque)` | yes | — | Panel content, hidden while closed. Not expressible in JSON Schema; see the component types for the signature. |
| `leadingIcon` | `(opaque)` | no | — | Optional decorative icon rendered inside the disclosure trigger. Not expressible in JSON Schema; see the component types for the signature. |
| `onOpenChange` | `(opaque)` | no | — | Fired on every successful toggle with the next open state. Not called while disabled. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
