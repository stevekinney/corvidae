# Callout

Inline note for tips, warnings, or contextual notes within content flow. It is quiet by default: with no `variant` it is the neutral note, an icon and muted text with no tint. Emphasis comes from position, size and weight first; tints are for a warning or a blocking condition, with at most one tinted box on a screen. A caller that wants the tinted info look passes `variant="info"`.

## Usage

```svelte
<script lang="ts">
  import { Callout } from '@lostgradient/cinder';
</script>

<Callout title="Note">
  This setting applies to all projects in your organization and cannot be changed for a single
  project.
</Callout>
```

## Neutral note with an action

`variant="neutral"`, the default, is a note that is not a status. It is the same card as every tone (a fill, a hairline edge, the radius and the inset); the tone changes only the tint and the icon, and neutral's fill is the quiet sunken surface. The message is capped at 68 characters wide, and the `action` sits at the trailing end of the text while it fits and wraps under it, at the start edge, when it cannot (`actionLayout="stacked"` always puts it under). Under about 30rem of callout width the icon sits beside the first line only, so later lines, the progress line and the action row start at the callout's own padding. Use it to explain a state, with one link or button:

```svelte
<script lang="ts">
  import { Callout, Link } from '@lostgradient/cinder';
  import { Info } from '@lucide/svelte';
</script>

<Callout variant="neutral" semantic="note">
  {#snippet icon()}
    <Info size={16} />
  {/snippet}
  Gave up after 5 attempts. The check was never met. Open the last attempt to see what the agent produced,
  or start again with the same prompt and check.
  {#snippet action()}
    <Link href="/goals/draft-release-notes/attempts/5">Open attempt 5</Link>
  {/snippet}
</Callout>
```

## The one notice

Callout is the single notice in Cinder's chat surfaces: one box, one layout, and only the tone varies.

- `variant`: `info`, `success`, `warning` or `danger` tint the box with a 1px edge in the tone's colour; `neutral` is the quiet, untinted note.
- `icon`: the leading tone icon, a 16px glyph in the first track. Pass the icon for the tone (`Info`, `TriangleAlert`, `OctagonAlert`).
- `title`: an optional string or snippet rendered in a paragraph. A snippet must emit phrasing content, such as text and `<code>`. Supply `titleText`, `aria-label`, or `aria-labelledby` to name the callout.
- children: the text.
- `progress`: an optional snippet under the text inside the content column, usually a small `Progress` with its own accessible name.
- `action` (`actionLayout="inline"`, the default): one `sm` secondary `Button` at the trailing end of the text. It wraps under the text, at the text's own edge, only when the row cannot hold both. `actionLayout="stacked"` puts the action under the text at the trailing edge, and `actionLayout="stacked-start"` under it at the leading edge, for a notice whose action is the next step and should lead (a failure's Retry or Refresh preview). `actionLayout="beside"` is for one icon-only or one-word action (a retry glyph, a Review button): it stays beside the text at every width, phone included, and the text wraps beside it. `actionLayout="fit"` is the default's layout with that same reach: the action sits beside the text at every width while both fit, a phone's included, and drops under it, at the trailing edge, only when they cannot. Draw a worded action as that one `sm` secondary `Button` (its tone is the callout's, never the accent or a bare link) so every notice's action reads the same.
- `onDismiss` and `dismissLabel`: a compact dismiss button at the trailing end, 20px painted with a 44px hit area that takes no layout space. Callout stays static, so the caller removes it.

```svelte
<script lang="ts">
  import { Button, Callout, Progress } from '@lostgradient/cinder';
  import { TriangleAlert } from '@lucide/svelte';
</script>

<Callout variant="warning" semantic="note" actionLayout="inline" onDismiss={hide}>
  {#snippet icon()}<TriangleAlert size={16} />{/snippet}
  Connection lost. Trying again in 8 s.
  {#snippet progress()}<Progress value={40} max={100} size="sm" ariaLabel="Next try" />{/snippet}
  {#snippet action()}<Button size="sm" variant="secondary" label="Try again" />{/snippet}
</Callout>
```

## Keep controls out of a callout

A callout is a note beside the content it qualifies. Do not wrap a form control or an inline choice, such as a [`SegmentedControl`](../../../../segmented-control/src/components/segmented-control/README.md), in a tinted callout: the tint makes a choice look like a warning, the control stretches to fill a box it was not drawn for, and its own colours clash with the status colour. Place the control in the page flow with a plain label, and keep the callout for one short note, with one link or button at its end.

## Title weight

The title is semibold. `--cinder-callout-title-font-weight`, on the callout or an ancestor, sets its weight.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `actionLayout` | `"stacked"` \| `"stacked-start"` \| `"inline"` \| `"beside"` \| `"fit"` | no | — | Layout for the action slot. Default `'inline'`: one compact action at the trailing end of the message while it fits, wrapping under the message at its start edge when it cannot. `stacked` always puts the action under the message, at the trailing edge. `stacked-start` puts it under the message, at the leading edge, for a notice whose action is the next step and should lead. `beside` keeps one icon-only or one-word action at the trailing end of the message at every width, and the message wraps beside it, so a phone's callout is not made a row taller by a small button. `fit` is `inline` that keeps its action beside the message at every width, a phone's too, while both fit in one row, and drops it under the message, at the trailing edge, only when they cannot. |
| `class` | `string` | no | — | Extra classes appended to the root element. |
| `dismissLabel` | `string` | no | — | Accessible name of the dismiss button. Default `'Dismiss'`. |
| `semantic` | `"aside"` \| `"note"` | no | — | Root semantics. Default `'aside'`; use `'note'` for static note semantics without a complementary landmark. |
| `title` | `string` | no | — | Optional title rendered in a paragraph. In Svelte, a title snippet must emit phrasing content. The string title or its plain-text equivalent names the root unless an ARIA label takes precedence. |
| `titleText` | `string` | no | — | Plain text for a snippet title. Used as the accessible name after `aria-labelledby` and `aria-label`. |
| `variant` | `"neutral"` \| `"info"` \| `"success"` \| `"warning"` \| `"danger"` | no | — | Visual + semantic variant. Default `'neutral'`, a quiet note of an icon and muted text with no tint; the status variants are tinted, so keep them for a warning or a blocking condition. |
| `action` | `(opaque)` | no | — | Optional action rendered under the message, usually one `Link` or `Button`, such as "Open attempt 5". Several actions sit in a row that wraps, and a button label never wraps. It is interactive content, so it is the one part of a callout a person can act on; the callout itself stays static. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | yes | — | Callout body content. Not expressible in JSON Schema; see the component types for the signature. |
| `icon` | `(opaque)` | no | — | Decorative icon rendered inside an `aria-hidden` wrapper. The icon is a second visual channel alongside variant color — it helps satisfy WCAG 1.4.1 (Use of Color) by ensuring the variant is conveyed by more than color alone. Every status variant (`info`, `success`, `warning`, `danger`) draws its own glyph by default: pass a snippet to draw another, or `false` to draw none. A `neutral` callout draws an icon only when given one. The accessible meaning still lives in `title` and/or `children`; the icon must not be the only carrier of information. Not expressible in JSON Schema; see the component types for the signature. |
| `onDismiss` | `(opaque)` | no | — | When set, a compact dismiss button renders at the trailing end and calls this on activation. The callout stays static: the caller removes it. Not expressible in JSON Schema; see the component types for the signature. |
| `progress` | `(opaque)` | no | — | Optional progress line rendered under the message inside the content column, usually a small `Progress`. It is decorative to the callout: give the Progress its own accessible name. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
