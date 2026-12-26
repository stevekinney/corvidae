# PageHeader

Page-level heading with named title, description, breadcrumb, and action regions, as a default header, a large title that collapses on scroll, or a full-bleed hero band.

## Usage

```svelte
<script lang="ts">
  import { PageHeader } from '@lostgradient/cinder';
</script>

<PageHeader title="Approvals" />
```

## Create action, status and errors

A list page's create action is a `createAction`: a labelled primary button with a leading "+", such as "New agent", never an icon alone, drawn last in the actions region so it sits in the same place in every state, whether the list is empty or not. The empty state under it (`EmptyState layout="page"`) repeats it with the same verb. It goes inert under a stale `<StaleRegion>` (`mutating` defaults to `true`). In a narrow header (32rem of its own width or less, a phone) the title takes the full row: the create button stays at the right of the title, and every other action drops to a row of its own under the title and the status. A status there wraps under the title with each item kept whole, unless one item is wider than the line, which breaks inside it rather than widen the page, and a vertical divider between status items is not drawn.

```svelte
<script lang="ts">
  import { PageHeader } from '@lostgradient/cinder';
</script>

<PageHeader
  title="Agents"
  description="Agents run your chats, goals and schedules."
  createAction={{ label: 'New agent', href: '/agents/new' }}
/>
```

While a full-page `ErrorState` shows under the header, pass `error` so the header's primary buttons draw as secondary and Try again is the only primary.

`status` takes the page's status as a snippet and `statusPlacement` puts it beside the title (`inline`, on its first line) or under it (`below`, the default). An inline status and the actions are each one line box of the title's own size with their content centred in it, so they share the centre of the title's first line however the title wraps and whatever a control's height. The title wraps in full by default; `titleLines={2}` clamps it to two lines that end in an ellipsis, and its tooltip then carries the full text, from `title` or, when `title` is a snippet, from `titleText`. In a narrow pane, such as a chat's conversation, pass `titleLines={1}`: the title keeps one line and takes the free space first, and an inline status that no longer fits beside it moves under it.

Default and large headers compact their actions to the extra-small control size. Set `compactActions={false}` when the header has room for each action’s own control size.

In a narrow header (a phone) the actions drop to a row of their own under the title and the status. Pass `narrowActions="beside-status"` to put them at the inline end of the status's row instead, which gives that row's height back to the page; it suits a few compact actions above content that needs the room, such as a chat's context ring and More menu. With no status they sit beside the title instead, so they never take a row alone. A wide header is the same either way.

Pass `narrowActions="hidden"` to show `actions` on wide pages only, for actions a phone already offers elsewhere, such as in its app bar. In a narrow header (32rem of header width or less, whatever the viewport) they take no row and no gap, are not focusable and are not read out. It is the stylesheet that hides them, so it holds in server-rendered markup without JavaScript. `decisions`, the overflow menu and the create action stay, and `actionsNote` goes only when `actions` were all it sat under.

```svelte
<PageHeader title="Six gardens are open downtown" narrowActions="hidden">
  {#snippet actions()}
    <Button variant="secondary" iconOnly label="Share this page"
      ><Share2 aria-hidden="true" /></Button
    >
  {/snippet}
</PageHeader>
```

## Flush by default, inset on request

The header draws no rule by default; pass `divider` for one. It is flush with the content beneath it, with no padding around it, so its title lines up with that content. Pass `inset` to pad it in from the edge of its container.

```svelte
<script lang="ts">
  import { PageHeader } from '@lostgradient/cinder';
</script>

<PageHeader inset title="Allowed models" description="Which models agents may use." />
```

## Decisions are never hidden

A page that waits on a decision puts it in `decisions`: approve, deny or edit for an approval, or Cancel for running or paused work. The group is drawn first among the actions and stays visible at every width; it is never put in the overflow menu. `overflow` holds the secondary actions behind one "More actions" button (`overflowLabel` renames it). An overflow action marked `decision: true` is drawn as a visible button beside the group instead of in the menu, so a list of actions that comes from data cannot hide one either.

```svelte
<script lang="ts">
  import { Button, PageHeader } from '@lostgradient/cinder';
</script>

<PageHeader
  title="Refund order 4471"
  overflow={[
    { label: 'Copy link', onclick: () => {} },
    { label: 'Cancel run', decision: true, onclick: () => {} },
  ]}
>
  {#snippet decisions()}
    <Button variant="primary">Approve</Button>
    <Button>Deny</Button>
  {/snippet}
</PageHeader>
```

## Large title

`variant="large"` sets the title at the large page-title step (28px). Once the title scrolls away, a sticky bar shows it at the default page-title size over the content, on a translucent surface that is opaque when the platform cannot blur or the person asks for less transparency. The bar is drawn just before the header, in the page's flow, so it stays stuck for the whole page; the heading itself stays where it is, and the bar is hidden from assistive technology.

`collapsed` is bindable and says whether the title has scrolled away. To show the title in an [`AppBar`](../../../../app-bar/src/components/app-bar/README.md) instead, bind it to the bar's `titleVisible` and turn off the header's own bar with `collapsedBar={false}`.

```svelte
<script lang="ts">
  import { AppBar, PageHeader } from '@lostgradient/cinder';

  let collapsed = $state(false);
</script>

<AppBar title="Runs" titleVisible={collapsed} />
<PageHeader variant="large" title="Runs" bind:collapsed collapsedBar={false} />
```

## Hero

`variant="hero"` is a full-bleed band at page level, never a card inside the page: place it outside the page's padded column, and its content is capped at the page's content width. It has an `eyebrow` (neutral, never the accent colour), a display title, `facts` such as a `KeyFacts` row, the actions beneath the title at their own size, and at the inline end either a `focal` value or `media`. It looks finished with no media at all, and none of the examples here use a photo.

`tone` sets the band: `plain` draws none, `tint` is a light or dark indigo wash, `accent` is a saturated indigo gradient with light text, and `night` is near-black with an indigo glow. Every tone keeps its text at 4.5:1 or better, and indigo is the only accent. On `accent` and `night` the hero provides its controls' defaults: a primary Button is a white fill with an indigo label, a secondary Button is translucent, a SegmentedControl sits on a translucent track, and a link in `facts` is white and underlined. The page sets nothing for this.

A dotted pattern fades in from the inline end of every hero, and `art` adds one large icon glyph at low opacity in the bottom inline-end corner. Both are hidden from assistive technology and are not drawn when the person asks for more contrast or forces colours. `art` is not drawn when `focal` is set: one focal element per screen.

`focal` holds one large tabular value first, then its label in a `<small>`, then an optional `Meter`. The layout answers to the hero's own width through a container query, not the viewport: below 720px it is one column with the focal value first, and the title and the focal value are sized in container units.

`titleSoft` adds a lighter phrase straight after the title, in the same heading at the same size, so a brand name can carry it: the title is weight 760 and the phrase 380, and the heading keeps one accessible name. Include any leading space or punctuation in it.

### Each tone, without a focal value

```svelte
<script lang="ts">
  import { Button, KeyFacts, PageHeader } from '@lostgradient/cinder';
  import { Martini } from '@lucide/svelte';
</script>

{#each ['plain', 'tint', 'accent', 'night'] as const as tone (tone)}
  <PageHeader
    variant="hero"
    {tone}
    eyebrow="Denver"
    title="Poor Decisions"
    titleSoft=", made easier"
    description="Happy hours near you, open right now."
  >
    {#snippet facts()}
      <KeyFacts items={[{ value: 'LoDo' }, { value: '14 open now' }, { value: 'Until 7 PM' }]} />
    {/snippet}
    {#snippet actions()}
      <Button variant="primary">Find a spot</Button>
      <Button>See the map</Button>
    {/snippet}
    {#snippet art()}<Martini aria-hidden="true" />{/snippet}
  </PageHeader>
{/each}
```

### Each tone, with a focal value

```svelte
<script lang="ts">
  import { Button, Meter, PageHeader } from '@lostgradient/cinder';
</script>

{#each ['plain', 'tint', 'accent', 'night'] as const as tone (tone)}
  <PageHeader
    variant="hero"
    {tone}
    eyebrow="Run 4471"
    title="Refund order 4471"
    description="Waiting on your approval to issue the refund."
  >
    {#snippet decisions()}
      <Button variant="primary">Approve</Button>
      <Button>Deny</Button>
    {/snippet}
    {#snippet focal()}
      <span>$84.20</span>
      <small>Refund amount</small>
      <Meter value={62} ariaLabel="Share of the order refunded" />
    {/snippet}
  </PageHeader>
{/each}
```

### At phone width

Below 720px of the hero's own width the focal value comes first and the copy follows in one column. A hero in a 375px frame:

```svelte
<script lang="ts">
  import { Button, PageHeader } from '@lostgradient/cinder';
</script>

<div style="inline-size: 375px;">
  <PageHeader
    variant="hero"
    tone="accent"
    eyebrow="Neighborhood"
    title="Capitol Hill"
    description="Eleven bars with a happy hour today."
  >
    {#snippet actions()}
      <Button variant="primary">Show them</Button>
    {/snippet}
    {#snippet focal()}
      <span>11</span>
      <small>Open now</small>
    {/snippet}
  </PageHeader>
</div>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `actionsNote` | `string` | no | — | A short caption under the actions' row; the runtime API also accepts a template-only snippet. |
| `actionsNoteId` | `string` | no | — | The id of the `actionsNote` element, for a button that points its `aria-describedby` at it. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-page-header`. |
| `collapsed` | `boolean` | no | `false` | Whether a `large` title has scrolled away. Bind it to pair the header with an AppBar's `titleVisible`. |
| `collapsedBar` | `boolean` | no | `true` | Whether a `large` header draws its own sticky bar with the title once the title scrolls away. Turn it off when an AppBar shows the title instead. |
| `compactActions` | `boolean` | no | `true` | Set to false to draw default and large header actions at each control’s own size. |
| `description` | `string` | no | — | Optional supporting text rendered below the title; the runtime API also accepts a template-only snippet. |
| `divider` | `boolean` | no | `false` | Draws a rule under the header. Off by default: space separates the header from the page, and the rule is opt-in. |
| `error` | `boolean` | no | `false` | A full-page error state shows under this header, so its primary buttons draw as secondary. |
| `eyebrow` | `string` | no | — | A short neutral line above a `hero` title, such as the section or the place. |
| `headingLevel` | `1` \| `2` \| `3` \| `4` \| `5` \| `6` | no | `1` | Heading level for the title element. Defaults to `1`. |
| `inset` | `boolean` | no | `false` | Insets the header with padding around it. Off by default: the header is flush with the content beneath it, so its title lines up with that content. Pass it where the header should sit in from the edge of its container. |
| `narrowActions` | `"own-row"` \| `"beside-status"` \| `"hidden"` | no | `"own-row"` | Where the actions go in a narrow header (a phone): `own-row` on a row of their own under the title and the status, `beside-status` at the inline end of the status's row, or `hidden` to draw `actions` on a wide header only. |
| `narrowTitle` | `"visible"` \| `"visually-hidden"` | no | `"visible"` | How the title is drawn in a compact header (21rem wide or less): `visible`, or `visually-hidden` to give its row to the status and the actions while keeping the heading for assistive technology. |
| `overflowLabel` | `string` | no | `"More actions"` | The accessible name of the overflow menu button. |
| `statusPlacement` | `"inline"` \| `"below"` | no | `"below"` | Where `status` sits: `inline` beside the title on its first line, or `below` the title. |
| `title` | `string` | yes | — | Page-level heading text rendered inside the `headingLevel` heading; the runtime API also accepts a template-only snippet. |
| `titleLines` | `1` \| `2` | no | — | How many lines the title may take before it ends in an ellipsis; left unset the title wraps in full. With `1` an inline status that no longer fits beside the title moves under it. |
| `titleSoft` | `string` | no | — | A lighter phrase drawn straight after the title, in the same heading at the same size, such as ", made easier" after a brand name. Include any leading space or punctuation. |
| `titleText` | `string` | no | — | The title's plain text, for the full-title tooltip when `title` is a snippet. |
| `tone` | `"plain"` \| `"tint"` \| `"accent"` \| `"night"` | no | `"plain"` | The band a `hero` header draws: `plain`, `tint`, `accent` or `night`. The other variants ignore it. |
| `variant` | `"default"` \| `"large"` \| `"hero"` | no | `"default"` | The header's layout: `default`, `large` (a large title that collapses into a sticky bar on scroll) or `hero` (a full-bleed band). |
| `actions` | `(opaque)` | no | — | Optional trailing actions (buttons, menus, controls). Not expressible in JSON Schema; see the component types for the signature. |
| `art` | `(opaque)` | no | — | One large icon glyph drawn at low opacity at the bottom inline-end corner of a `hero` band. It is decorative and hidden from assistive technology, and it is not drawn when `focal` is set. Not expressible in JSON Schema; see the component types for the signature. |
| `breadcrumbs` | `(opaque)` | no | — | Optional breadcrumb navigation rendered above the heading row. Not expressible in JSON Schema; see the component types for the signature. |
| `decisions` | `(opaque)` | no | — | The decision action group: approve, deny or edit for an approval, or Cancel for running or paused work. It is drawn first among the actions, is never put in the overflow menu, and stays visible at every width. Not expressible in JSON Schema; see the component types for the signature. |
| `facts` | `(opaque)` | no | — | A `hero` header's facts beneath the title, such as a KeyFacts row. Not expressible in JSON Schema; see the component types for the signature. |
| `focal` | `(opaque)` | no | — | A `hero` header's focal value at the inline end: one large tabular value first, then its label in a `<small>`, then an optional Meter. Below 720px of header width it sits above the title. Not expressible in JSON Schema; see the component types for the signature. |
| `media` | `(opaque)` | no | — | Optional media at the inline end of a `hero` header. A hero needs none to look finished. Not expressible in JSON Schema; see the component types for the signature. |
| `status` | `(opaque)` | no | — | The page's status, such as a dot and "Waiting on you". It is a snippet so the page owns the words and the tone; see `statusPlacement` for where it sits. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
