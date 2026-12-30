# GridListItem

Keyboard-navigable cell within a grid-list layout for selectable item grids.

## Usage

`GridListItem` is a compose-only leaf of [`GridList`](../grid-list/README.md). The idiomatic API is `GridList.Item`, reached through the parent namespace — see the [grid-list README](../grid-list/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

## Selection

Pass `selectable` to draw a [`Checkbox`](../../../../checkbox/src/components/checkbox/README.md) in the card's corner, and bind `selected` to read and write its state. `onSelectedChange` is called with the new state when the checkbox toggles.

```svelte
<script lang="ts">
  import { GridList } from '@lostgradient/cinder';

  let selected = $state(false);
  let toggles = $state(0);
</script>

<GridList aria-label="Photos">
  <GridList.Item selectable bind:selected onSelectedChange={() => (toggles += 1)}>
    {#snippet title()}Sunrise{/snippet}
  </GridList.Item>
</GridList>
```

- The checkbox is named "Select" and the `title`, such as "Select Sunrise", so it does not share its name with the title's link. A selectable item needs a `title`. Pass `selectLabel` to translate the word "Select".
- With an `image`, the checkbox sits inside the image's top start corner, a step in from its edges. Without one, it sits at the content's top start corner and the title, subtitle and meta make room for it on one shared edge (the actions keep the card's content edge), so the box and the title's first line share a centre line. The checkbox never covers the title.
- A selected item sets `data-cinder-selected` on its `<li>`, draws an outline from `--cinder-accent-solid` and tints its fill, so selection reads without the outline and apart from a focused card.
- The checkbox is always visible, so a selectable card never shows an empty gutter. `GridList` still sets `data-cinder-selecting` on the list for as long as one item is selected, as a styling hook.
- On a linked item the checkbox's wrapper carries `data-cinder-stretched-link-escape`, so pressing the checkbox toggles selection and does not follow `href`.

`selected` has no effect without `selectable`. `GridList` does not hold a selection set: bind each item's `selected` to your own state.

## Highlight

Pass `highlighted` to mark an item that wants attention, such as one just uploaded. It sets `data-cinder-highlighted` on the `<li>`, draws the border from `--cinder-accent-border`, and lays a solid accent bar across the card's top edge, so the mark is a shape as well as a color and survives greyscale and a dark page.

The bar says that the item stands out, not why: pair it with text or a [`Badge`](../../../../badge/src/components/badge/README.md) that does.

```svelte
<script lang="ts">
  import { Badge, GridList } from '@lostgradient/cinder';
</script>

<GridList aria-label="Photos">
  <GridList.Item highlighted>
    {#snippet title()}Sunrise{/snippet}
    {#snippet meta()}<Badge variant="accent">New</Badge>{/snippet}
  </GridList.Item>
</GridList>
```

When an item is both highlighted and selected, the selected outline wins: its rule comes later in `grid-list.css`, so the selection color, not the accent border, is the one you see.

## Current item

Pass `current` to a linked item to mark the one whose content is being viewed, such as the chosen card in a strip above a viewer. It sets `aria-current="true"` on the card's link, sets `data-cinder-current` on the `<li>` and draws an accent outline that stays visible in forced colors. Pass a value such as `current="page"` or `current="step"` when a more specific `aria-current` fits. Mark only one item at a time.

```svelte
<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList aria-label="Artifacts">
  <GridList.Item href="?artifact=home" current>
    {#snippet title()}Home page{/snippet}
  </GridList.Item>
  <GridList.Item href="?artifact=settings">
    {#snippet title()}Settings page{/snippet}
  </GridList.Item>
</GridList>
```

Current is not [selection](#selection): it draws no checkbox. An item can be both, and then it keeps the selected fill and its outline is twice as thick, so the one being viewed stands out among several selected items. Its outline also wins over a highlight's border. An item without `href` can't be current, because `aria-current` belongs on the link.

## Media bleed

By default the `image` slot sits inside the card's padding, which makes a card with a thumbnail taller than the padding alone suggests. Pass `mediaBleed` to run the image to the card's left, right and top edges instead. It sets `data-cinder-media-bleed` on the `<li>`; the image takes the card's radius on its top corners and clips to it.

```svelte
<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList aria-label="Photos">
  <GridList.Item mediaBleed>
    {#snippet image()}<img src="/photos/sunrise.jpg" alt="" />{/snippet}
    {#snippet title()}Sunrise{/snippet}
  </GridList.Item>
</GridList>
```

`mediaBleed` applies to the `image` slot only. Title, subtitle, meta and actions keep the card's padding, and the stretched-link overlay still covers the whole card.

## Focus ring

On a linked card the focus ring wraps the whole card, not just the title's text. It is drawn on the stretched link's overlay, a step outside the card's border with a gap between them. A selected card's outline sits over the border instead, so focused and selected differ by shape as well as by color.

## Subtitle lines

A subtitle wraps freely, so a long one can stretch a card well past its neighbours at a narrow width. Pass `subtitleLines` (`1` or `2`, as on `GroupedListItem`) to cap the subtitle at that many lines, ending it in an ellipsis. It sets `data-cinder-subtitle-lines` and a `--cinder-grid-list-subtitle-lines` custom property on the subtitle wrapper, and the stylesheet clamps with `line-clamp` and `-webkit-line-clamp`.

```svelte
<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList aria-label="Videos">
  <GridList.Item subtitleLines={1} subtitleTooltip="Uploaded three days ago by the harbor team">
    {#snippet title()}Harbor at dusk{/snippet}
    {#snippet subtitle()}Uploaded three days ago by the harbor team{/snippet}
  </GridList.Item>
</GridList>
```

The clamp caps how tall a card can grow; it does not give every card one height, because a card with a shorter subtitle or no subtitle stays shorter. The clamp is CSS only: the full text stays in the DOM, so assistive technology reads all of it. Unset, the subtitle is unclamped.

Pass `subtitleTooltip` with the subtitle's full text so a pointer can read what the clamp cut. It is drawn as the card's one native tooltip, on the `<li>` and not on the subtitle, so it can be read anywhere on a linked card, where the link's overlay lies over the subtitle.

## Interactive content on a linked item

A linked item's title is a stretched link: its `::after` overlay covers the whole card, so a press anywhere on the card follows `href`. Only the `actions` slot and descendants marked with `data-cinder-stretched-link-escape` sit above the overlay and stay clickable.

`data-cinder-stretched-link-escape` is stable public API. Put it on any interactive element that lives outside `actions`, such as a link in `meta` or a control you place yourself:

```svelte
<script lang="ts">
  import { GridList } from '@lostgradient/cinder';
</script>

<GridList aria-label="People">
  <GridList.Item href="/people/jane">
    {#snippet title()}Jane Cooper{/snippet}
    {#snippet meta()}
      <a href="/teams/design" data-cinder-stretched-link-escape>Design team</a>
    {/snippet}
  </GridList.Item>
</GridList>
```

The attribute lifts the element above the overlay with `position: relative; z-index: 1`, so give it no `position` of your own. The selection checkbox of a [selectable item](#selection) uses it. The contract is the test `escape attribute renders inside a non-actions wrapper` in `grid-list-item.test.ts`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class merged onto the `.cinder-grid-list__item` root element. |
| `current` | `false` \| `true` \| `"page"` \| `"step"` \| `"location"` \| `"date"` \| `"time"` \| `"true"` | no | `false` | Marks the one card whose item is being viewed. Sets `aria-current` on the card's link, `"true"` for `true` or the value given, sets `data-cinder-current` on the card and draws an accent outline. It is not selection: it draws no checkbox, and a card that is also `selected` keeps its tinted fill and has a thicker outline. |
| `highlighted` | `boolean` | no | `false` | Marks an item that wants attention, such as one just uploaded: sets `data-cinder-highlighted` and draws the border in the accent color with a solid accent bar across the card's top edge, so the mark is a shape as well as a color. Say why the item stands out in text or a `Badge`. A selected item's outline wins over the highlight. |
| `href` | `string` | no | — | Destination URL. When set, the `title` snippet is rendered as a stretched `<a>` anchor covering the entire tile. |
| `mediaBleed` | `boolean` | no | `false` | Runs the `image` slot to the card's left, right and top edges, with the card's radius on its top corners, instead of insetting it by the card's padding. Sets `data-cinder-media-bleed`. Title, subtitle, meta and actions keep their padding. |
| `rel` | `string` \| `null` | no | — | `rel` attribute forwarded to the stretched-link anchor; `noopener noreferrer` is merged automatically when `target="_blank"`. |
| `selectable` | `boolean` | no | `false` | Draws a checkbox on the card, named "Select" and the `title`, so the item can be selected. It sits in the image's top corner, or beside the title when there is no image. A press on the checkbox toggles selection and never follows `href`. The checkbox is always visible, so a selectable card never shows a blank gutter. |
| `selected` | `boolean` | no | `false` | Bindable selection state. Applies only when `selectable`. A selected item sets `data-cinder-selected` and draws its outline. |
| `selectLabel` | `string` | no | `"Select"` | The word before the title in the selection checkbox's accessible name, so the box is named "Select Sunrise" and not "Sunrise", which is the link's name. Translate it for another language. |
| `subtitleLines` | `1` \| `2` | no | — | The most lines the `subtitle` takes, at every width, before it ends in an ellipsis. It caps how tall a card can grow, so a long subtitle cannot stretch one card far past its neighbours; it does not give every card one height. Sets `data-cinder-subtitle-lines` and `--cinder-grid-list-subtitle-lines` on the subtitle wrapper. The full text stays in the DOM, so assistive technology reads all of it; pass `subtitleTooltip` so a pointer can read what the clamp cut. Left unset, the subtitle wraps unclamped. |
| `subtitleTooltip` | `string` | no | — | The subtitle's full text, drawn as the card's one native tooltip. The tooltip is on the card rather than on the subtitle, so a pointer reads it anywhere on a linked card, where the link's cover lies over the subtitle. |
| `actions` | `(opaque)` | no | — | Action buttons. This wrapper is lifted above the stretched-link overlay via `position: relative; z-index: 1` so buttons remain clickable. Not expressible in JSON Schema; see the component types for the signature. |
| `image` | `(opaque)` | no | — | Optional image region (avatar, thumbnail). Not expressible in JSON Schema; see the component types for the signature. |
| `meta` | `(opaque)` | no | — | Tertiary metadata (badges, supplementary text). Not expressible in JSON Schema; see the component types for the signature. |
| `onSelectedChange` | `(opaque)` | no | — | Called with the new state after the checkbox toggles. Not expressible in JSON Schema; see the component types for the signature. |
| `onSelectedChangeRequest` | `(opaque)` | no | — | Return the final selection state before the checkbox writes it. Omit the return to accept the proposal. Not expressible in JSON Schema; see the component types for the signature. |
| `subtitle` | `(opaque)` | no | — | Secondary description. Not expressible in JSON Schema; see the component types for the signature. |
| `target` | `(opaque)` | no | — | When `target` matches `"_blank"` (case-insensitive), the component automatically composes `rel="noopener noreferrer"` with any consumer-supplied `rel` tokens to prevent reverse-tabnapping. Not expressible in JSON Schema; see the component types for the signature. |
| `title` | `(opaque)` | no | — | Primary label. Provides the accessible name for the stretched link when `href` is set. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
