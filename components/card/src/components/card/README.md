# Card

Surface container for grouping related content and actions into a distinct visual unit.

## Usage

```svelte
<script lang="ts">
  import { Card } from '@lostgradient/cinder';
</script>

<Card>
  <div
    style="min-block-size: 8rem; border: 1px dashed var(--cinder-border-muted); border-radius: var(--cinder-radius-sm); background: repeating-linear-gradient(-45deg, transparent, transparent 0.5rem, color-mix(in oklch, var(--cinder-border-muted), transparent 70%) 0.5rem, color-mix(in oklch, var(--cinder-border-muted), transparent 70%) 0.5625rem);"
  ></div>
</Card>
```

Cards size to their content and stretch when they are direct children of a grid or a stretched flex row. If a grid card is wrapped in a list item or another element, make that wrapper a grid or flex container too so the card fills the row.

## Danger Zones

Use `tone="danger"` when a settings section or action group has destructive, irreversible, or broad-scope consequences. The tone paints the Card container and generated title icon, and the border too when `edge="border"` so applications do not need to hand-roll danger-zone borders or backgrounds. Put the concrete state or action in the body and use `ConfirmDialog` for irreversible or workspace-wide changes.

## Suggested content

Use `tone="suggested"` for content the product drafted that is not saved until the person confirms it, such as a suggested next action. The card says so in words: a quiet "Suggested" label in the accent text colour on a line above its title, or at the top of the body when the card has no `title`. `suggestedLabel` changes the words, for example to "Suggested wording". The card keeps its own surface: no tint, no dashed or accent border and no pill, so a suggestion never reads as a drop zone or a wireframe.

```svelte
<script lang="ts">
  import { Button, Card } from '@lostgradient/cinder';
</script>

<Card tone="suggested" suggestedLabel="Suggested wording" title="Call the landlord about the lease">
  <p>Drafted from your note. Nothing is saved until you confirm it.</p>
  {#snippet footer()}
    <Button variant="primary" size="sm" label="Keep" />
    <Button variant="ghost" size="sm" label="Discard" />
  {/snippet}
</Card>
```

Do mark every drafted value the same way, and confirm or discard it with a visible action. Don't tint the card, outline it in the accent colour or add a badge to say it is a suggestion: the words carry it.

## Edge

A card draws one edge, never two. `edge="none"` (the default) draws neither: in light mode it draws only the quiet page hairline that parts a white card from the white page, and in dark mode the surface step separates the card from the page; `edge="border"` is a hairline outline for a real panel; `edge="shadow"` is a soft shadow with no visible border. There is no prop that asks for both, so a card cannot end up with a border and a shadow together. The choice applies across every `variant` and `tone`, including `variant="well"` and `tone="danger"`.

### No line at all

`edged={false}` makes a `card` or `well` card one fill, with no line and no shadow in either theme, whatever `edge` says. The fill is the `--cinder-surface-inset` tint an unedged `GroupedList` takes, or the danger tint under `tone="danger"`. A region set to `muted` has no tint of its own there: it is part of the one fill, spaced like any other, and follows the card on hover and press. A linked or clickable card deepens its fill on hover and press, and forced colors keeps an edge. A `plain` card has no box, so `edged` changes nothing on it. A linked or clickable `plain` card draws nothing at rest; hover and press tint the space behind it, a `space-3` step past its words on both sides, and forced colors thickens the card's own edge in the highlight color instead.

```svelte
<Card edged={false} title="Studio hours">Open all week.</Card>
```

## Header actions

Pass an `actions` snippet to a card with a `title` to put controls at the end of the title row, aligned to the title's baseline. Buttons inside draw at the `xs` control height (24px) whatever size they ask for, and a custom `header` snippet gets the same treatment, so a header is never taller than its title because of a button. On coarse pointers a button keeps a 44px hit area through invisible padding, not visual height. `actions` is ignored on an interactive card (`href` or `onclick`), because a control cannot nest inside the whole-card link or button.

## Flush lists

A `DataList` in a card with a header and `padding="none"` starts its rows on the title's own line, so the list needs no inset of its own.

## Footer

The `footer` is the last row of the card's content, not a band of its own: it draws no divider, its actions sit at the inline end, and the gap between the words and the actions is the body's own bottom padding, so the actions sit the card's padding in from its edges. `footerTone="muted"` is the one footer that separates itself, by an inset fill and never by a line. A footer under a `padding="none"` body, under the header with no body, or under a `variant="well"` body keeps its own top padding.

## Header divider

The header is separated from the body by its surface alone. Pass `headerDivider` to draw a rule under it; the divider is opt-in, so a card that already has an edge is not ruled a second time.

## Media

Pass a `media` snippet for an image or other media drawn at a set aspect ratio. It sits across the top of the card by default; `mediaPosition="leading"` puts it in a column before the content. `mediaAspectRatio` sets the ratio (`"16 / 9"` by default), and a plain `img`, `picture`, `video` or `svg` inside fills the box and is cropped to fit. Media is optional: a card without it draws no placeholder and reserves no space, so a design that has images for only some entries stays quiet for the rest.

```svelte
<script lang="ts">
  import { Card } from '@lostgradient/cinder';
</script>

<Card title="The Rooftop" mediaAspectRatio="3 / 2">
  {#snippet media()}<img src="/places/rooftop.jpg" alt="The rooftop terrace at dusk" />{/snippet}
  Half-price wells until 8:00 pm.
</Card>
```

## Interaction States

A card becomes interactive when it receives `href` (the whole card renders as an anchor) or `onclick` (the whole card renders as a `<div>` with a stretched hit-target `<button>` covering it). Either way, hover strengthens whichever edge the card has (a darker border for `edge="border"`, a deeper shadow for `edge="shadow"`) under a hover-capable pointer, and keyboard focus paints a visible ring on the outer card itself — never only on the inner control — so the whole-card-is-a-link pattern gets a correct focus indicator without a consumer needing to do anything extra.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `bodyTone` | `"default"` \| `"muted"` | no | — | Body surface treatment. `muted` renders a grey/inset body region. |
| `class` | `string` | no | — | Custom class merged with `.cinder-card`. |
| `description` | `string` | no | — | Optional subheading rendered as a paragraph below the title inside the header. |
| `edge` | `"none"` \| `"border"` \| `"shadow"` | no | — | The one edge the card draws: `none` (default), a `border`, or a `shadow`, never both. In light mode a `none` card draws the quiet page hairline so it parts from the white page; in dark it draws nothing and the surface step separates it. An interactive card strengthens whichever edge it has on hover. |
| `edged` | `boolean` | no | `true` | With `false`, a `card` or `well` card is one fill, the `--cinder-surface-inset` tint (the danger tint under `tone="danger"`), with no line and no shadow, whatever `edge` says. A linked or clickable card deepens the fill on hover and press. Forced colors keeps an edge. A `plain` card has no box, so nothing changes. |
| `edgeToEdgeOnMobile` | `boolean` | no | — | Remove side borders/radius and bleed to the viewport edge on narrow screens. The card grows by `--cinder-card-mobile-bleed` (one space-4 step by default) on each side, so the page's own side padding must be at least that wide or the page scrolls sideways. |
| `footerTone` | `"default"` \| `"muted"` | no | — | Footer surface treatment. `muted` renders a grey/inset footer region. |
| `headerDivider` | `boolean` | no | — | Draw a divider rule under the header. Off by default: the header is separated from the body by its surface alone, and a divider is opt-in. |
| `headerTone` | `"default"` \| `"muted"` | no | — | Header surface treatment. `muted` renders a grey/inset header region, for a card whose title row reads as a band over its rows. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | — | Heading level for the generated title. Defaults to `3`. Set this so the card title nests correctly within the surrounding document outline. |
| `href` | `string` | no | — | Destination URL that makes the entire card an anchor. |
| `mediaAspectRatio` | `string` \| `number` | no | `"16 / 9"` | The aspect ratio of the media box, such as `"16 / 9"` or `1`. The media fills it and is cropped to fit. Used with `media`. |
| `mediaPosition` | `"top"` \| `"leading"` | no | `"top"` | Where the media sits: `top` spans the card above the header, `leading` is a column before the content. Used with `media`. |
| `padding` | `"none"` \| `"default"` | no | — | Body padding. `none` leaves header and footer padding intact while making body content flush with the card edges. |
| `suggestedLabel` | `string` | no | `"Suggested"` | The words of the `suggested` label, such as "Suggested wording". Used with `tone="suggested"`. |
| `title` | `string` | no | — | Primary heading text rendered inside the card's header region. |
| `tone` | `"default"` \| `"danger"` \| `"suggested"` | no | — | Container treatment. `danger` renders a danger-zone surface for high-risk settings or destructive actions. `suggested` marks drafted content that is not saved until confirmed: a quiet accent text label on a line above the title (or at the top of the body when the card has no `title`), with no tint, border or pill. |
| `variant` | `"card"` \| `"well"` \| `"plain"` | no | — | Visual container style. `card` is raised; `well` is flatter and inset; `plain` is a heading on the page with no box. |
| `actions` | `(opaque)` | no | — | Actions rendered at the end of the title row, aligned to the title's baseline. Buttons inside draw at the `xs` control height, so they never make the header taller. Ignored when the card is interactive (`href` or `onclick`), because a control cannot nest inside the whole-card link or button. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | yes | — | Basic card with no generated header. Not expressible in JSON Schema; see the component types for the signature. |
| `footer` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `header` | `(opaque)` | no | — | Card with a custom header snippet — full control over header content. Not expressible in JSON Schema; see the component types for the signature. |
| `media` | `(opaque)` | no | — | An optional image or other media, drawn at a set aspect ratio at the top of the card or in a leading column. A card with no media draws no placeholder and reserves no space. Not expressible in JSON Schema; see the component types for the signature. |
| `onclick` | `(opaque)` | no | — | Click handler that makes the entire card a button. Not expressible in JSON Schema; see the component types for the signature. |
| `type` | `(opaque)` | no | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-card-mobile-bleed`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
