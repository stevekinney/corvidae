# GroupedListItem

<!-- generated:a11y-record:required -->

`GroupedListItem` is one row of a `GroupedList`. It has a leading slot (an icon, a 40 to 72px thumbnail, an avatar or a checkbox), a fixed `lead` column for a time or number, a title, a subtitle, a trailing photo, a trailing value, a chevron, an action and text actions. With `href` the whole row is the link, and rows have hover and selected fills. The action sits in a fixed-width column, so a badge or value never moves the click target. A status is a small dot plus a word in the subtitle.

Pass the `trailing` snippet unconditionally. When it renders no text or elements, it takes no room. An empty element such as `<span></span>` still occupies the slot.

## Usage

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList header="Runs">
  <GroupedListItem href="/runs/1">
    {#snippet lead()}45 min left{/snippet}
    {#snippet title()}Nightly backup{/snippet}
    {#snippet subtitle()}Running{/snippet}
  </GroupedListItem>
</GroupedList>
```

## Text actions

Pass `actions` for a row whose button is its point, such as Review on an approval waiting on you. Each action is a secondary small button, or a link drawn as one when it has `href`, at the end of the row and above the row's own link. The row measures its own width: narrower than 26rem, as on a phone, the actions leave the end of the row for a line of their own under the text, each at its own width from the text's leading edge, each a 44px target under a coarse pointer; they never fold into a menu. A disabled action stays focusable with `aria-disabled`, says its `disabledReason` as its description, and does nothing when chosen. `changes` marks one that changes something (`data-changes`), so an application that holds such controls while its server does not answer holds it too. A status goes at the start of the subtitle as a `StatusDot` with its word, never in a column of its own.

An action that removes or destroys something takes `variant: 'ghost-danger'` and an `icon`, so it reads as destructive by its picture and words as well as its color, forced colors included. It draws no fill at rest, so a list of them does not outweigh its rows' names, and on a narrow row one that starts a line has its icon on the text's leading edge. The `icon` is a snippet drawn before the label and hidden from assistive technology, so the action's name is its words alone. The row asks for no confirmation: the host confirms.

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
  import UserMinus from '@lucide/svelte/icons/user-minus';

  let { onRemove }: { onRemove: () => void } = $props();
</script>

{#snippet removeIcon()}<UserMinus />{/snippet}

<GroupedList aria-label="Paired computers">
  <GroupedListItem
    actions={[
      { label: 'Remove access', variant: 'ghost-danger', icon: removeIcon, onclick: onRemove },
    ]}
  >
    {#snippet title()}Studio desktop{/snippet}
  </GroupedListItem>
</GroupedList>
```

Give an action a `key`, unique within its row, when the list of actions can change while the row is on screen. A keyed button keeps its element and focus while its key stays, even when it moves within its row, and is removed when its key goes, so a focused button never becomes another action: focus moves to the row. Without a key the button is tied to its position, so it keeps focus only while nothing before it comes or goes. That suits a button that changes its label in place (Pause, then Resume); give keys to any list that changes. One row may mix both. A key holds focus within its row only: moving a row in the document drops focus, whether or not its actions change, so a list that reorders its rows restores focus itself.

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList aria-label="Reviews waiting on you">
  <GroupedListItem actions={[{ label: 'Review', href: '/reviews/7', changes: true }]}>
    {#snippet title()}Refund order 4471 for $42.00?{/snippet}
    {#snippet subtitle()}Approval, Tool runner, waiting 2 h{/snippet}
  </GroupedListItem>
</GroupedList>
```

## Time-led rows

Pass `timeWindow` instead of a `lead` snippet for a row led by time, such as a happy hour or a run that is about to start. The lead is the window itself, such as `3–6 pm`, `10 pm–1 am` or `All day`: one line, right-aligned, bold and tabular, in a fixed column that holds `11 pm–2 am` without wrapping. The window leads the row. At widths of 26rem and up, it uses a 112px column and sits two type sizes above the name. On narrower rows, it uses a 100px column and sits one type size above the name. `timeCaption` is a small muted line under it and free text: `45 min left`, `1 h 45 min left`, `starts in 1 h`, `Sun to Tue`, or nothing, when the page heading already names the day, and then the lead draws no empty line. `urgency="urgent"` colours only the caption in the warning text colour, and the window stays the default text colour; `urgency="soon"` draws the window muted. Use `urgent` only for a window that ends within 15 minutes; a row with 45 minutes left is plain. The title and subtitle are the basic row's: the title wraps, and the subtitle is muted, one line per item. A trailing value carries a distance or other meta. `staleAge` draws a gray clock and a short age, and only when the row is stale. `staleLabel` is the marker's full text, such as `Last checked 11 weeks ago. Hours may have changed.`: set as the marker's `title`, and what a screen reader hears in place of the age. Without it the `title` is `Stale for 11 wk`, and a screen reader hears a hidden `Stale,` followed by the age. The whole of a linked row is its link, the marker included, so on a linked row a pointer sees no tooltip on the marker. A trailing `photo` is a 56px column at the end of the row, after the trailing value, and reserves no space when absent: nothing else in the row moves when a photo is there.

The name leads. In a row at least 26rem wide the name keeps at least 10rem, and a trailing value that would leave it less moves to a line of its own under it, at the end. In a row narrower than 26rem, as on a phone, the stale marker and the trailing value sit at the end of the title's line instead of in columns of their own, and the subtitle takes the width under all of them, so a long subtitle uses the whole text column; the value is capped at 6rem and wraps inside it. The name is never broken inside a word to make room: when its longest word would not fit beside them, the marker and the value move together to a line of their own under it. A photo gives up some of its width in a very narrow row for the same reason, and in a row under 20rem the stale marker and value sit under the name and the subtitle takes the photo's width too, below it. A `suggested` time-led row puts its word on a line of its own at every width, over the name, so the window and the value start on the name's line.

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList header="Open now">
  <GroupedListItem
    href="/places/rooftop"
    timeWindow="3–6 pm"
    timeCaption="12 min left"
    urgency="urgent"
  >
    {#snippet title()}The Rooftop{/snippet}
    {#snippet subtitle()}Half-price wells{/snippet}
    {#snippet trailing()}0.4 mi{/snippet}
  </GroupedListItem>
</GroupedList>
```

### Time column settings

Set these CSS custom properties on a row, or on an ancestor, to change a time-led row. Unset, the row looks as it always has. Set them on an ancestor the list shares with its `<Skeleton variant="grouped" timed />` placeholder, so the two line up.

- `--cinder-grouped-list-item-time-column-width`: the width of the window column, `7rem` by default and `6.25rem` in a row narrower than 26rem. One value sets both, so size it for the longest window your list can show, such as `11 pm–2 am`, which never wraps and runs out of a column too narrow for it. Measure again if you change the window's font size or the font. A `lead` snippet's column does not read it.
- `--cinder-grouped-list-item-time-column-min-width`: the least width of the window column in a `GroupedList` with `timeColumn="widest"`, where the column is otherwise as wide as the list's widest window or caption and the fixed width above is not read. In a narrow box the minimum gives way so the name keeps its room. Unset, there is no minimum.
- `--cinder-grouped-list-item-time-caption-font-size`: the size of the line under the window, `var(--cinder-text-sm)` by default and `var(--cinder-text-xs)` in a narrow row. One value sets both. The subtitle and the trailing value do not read it.

The window's size is `--cinder-text-xl`, and `--cinder-text-lg` in a narrow row.

`--cinder-grouped-list-item-lead-font-variant-numeric` sets the figures of every row's lead, a `lead` snippet's as well as the time window and its caption. It is `tabular-nums` by default, so digits line up from row to row. Some typefaces widen the colon with their tabular figures, and "4–6:30 pm" then reads "4–6 : 30 pm"; set `proportional-nums` for those, usually on the page's root, since it belongs to the typeface rather than to one list. The trailing value and the stale age stay tabular.

```css
/* 6.75rem holds "11 pm–2 am" at the default window size, and at one set to 19px. It depends on
   the font: a wider face needs a wider column, so measure with the page's own. */
.open-now {
  --cinder-grouped-list-item-time-column-width: 6.75rem;
  --cinder-grouped-list-item-time-caption-font-size: 0.8125rem;
}
```

## Clamped text and recent activity

`titleLines` and `subtitleLines` (`1` or `2`) hold the title and the subtitle to at most that many lines at every width, each ending in an ellipsis; left unset, the text wraps unclamped. The clamp is visual only, so the whole text stays in the document and in the row's accessible text. Pass the full text as `tooltip` and `subtitleTooltip`: the row draws them as one native tooltip on the row itself (the title, a line break, then line two), never one per line, because a linked row's link covers every line and a tooltip on line two could never be reached. The tooltip is on the `li`, not the link, so it adds nothing to the link's description and no focus stop.

A leading icon sits on the title's first line at every width, so a row whose text runs to several lines never centres its glyph. A trailing value sits on the title's first line at every width too, so every list on a page places its times alike. The exception is a row with text `actions` at least 26rem wide: its buttons centre on the row, and the value centres with them as one cluster, so a status never sits on a different centre line from the button beside it. The disclosure chevron is different from both: it says the whole row opens, so it centres on the row at every width and in every row form (COR-2688). It is placed against the row, its column is reserved as the content's end padding, so the title, the trailing value and the subtitle measure against what is left and never run under it, and it takes no pointer, so a press on it opens the row. `chevronColumn` keeps that column on a row with no link, at every width, so the times of a list that mixes linked and unlinked rows end on one edge. `arriving` fades a row in over the fast duration when it arrives in a live list; reduced motion shows it at once.

A recent-activity summary on an overview page is a `GroupedList` of these rows: a glyph for the kind of event, the title, a `StatusDot` word for a warning or critical event at the start of line two, and the time as the trailing value. A full history or audit page stays a `Timeline`.

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem, StatusDot } from '@lostgradient/cinder';
  import { Activity } from '@lucide/svelte';
</script>

<GroupedList aria-label="Recent workflow activity">
  <GroupedListItem
    href="/runs/7"
    titleLines={2}
    subtitleLines={2}
    tooltip="Run failed"
    subtitleTooltip="Critical, Release notes digest stopped at step 3"
  >
    {#snippet leading()}<Activity aria-hidden="true" size={16} />{/snippet}
    {#snippet title()}Run failed{/snippet}
    {#snippet subtitle()}<StatusDot word="Critical" />, Release notes digest stopped at step 3{/snippet}
    {#snippet trailing()}<time datetime="2026-11-02T16:42:00.000Z">10:42 AM</time>{/snippet}
  </GroupedListItem>
  <GroupedListItem chevronColumn titleLines={2} tooltip="Worker connected">
    {#snippet leading()}<Activity aria-hidden="true" size={16} />{/snippet}
    {#snippet title()}Worker connected{/snippet}
    {#snippet trailing()}<time datetime="2026-11-02T16:40:00.000Z">10:40 AM</time>{/snippet}
  </GroupedListItem>
</GroupedList>
```

## Suggested rows

`suggested` marks a row the product drafted that is not saved until the person confirms it. The row says so in words: a quiet "Suggested" label in the accent text colour on a line above the title, which `suggestedLabel` can change, for example to "Suggested wording". The row keeps its own surface: no tint, no dashed or accent border and no pill.

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList header="Next actions">
  <GroupedListItem suggested>
    {#snippet title()}Call the landlord about the lease{/snippet}
    {#snippet subtitle()}Drafted from your note{/snippet}
  </GroupedListItem>
</GroupedList>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `actionsTogether` | `boolean` | no | — | Keep related actions on one line in a narrow row, allowing their labels to wrap. |
| `arriving` | `boolean` | no | `false` | Fades the row in over the fast duration when it is drawn, for a row that has just arrived in a live list. With reduced motion it appears at once. |
| `chevron` | `boolean` | no | — | Draws a trailing chevron. Left unset, a row with `href` draws one. |
| `chevronColumn` | `boolean` | no | `false` | Keeps the chevron's column on a row that draws no chevron, as reserved space at the end of its content at every width, so the trailing values that share their title's first line end on one edge in a list that mixes linked and unlinked rows. |
| `class` | `string` | no | — | Custom class merged with `.cinder-grouped-list-item`. |
| `href` | `string` | no | — | Makes the whole row a link to this address. |
| `leadingKind` | `"icon"` \| `"avatar"` \| `"media"` \| `"control"` | no | `"icon"` | What the leading slot holds. |
| `rel` | `string` | no | — | The link's relationship; `noopener noreferrer` is added for `_blank`. |
| `selected` | `boolean` | no | `false` | Marks the row as the current one with a tint. |
| `staleAge` | `string` | no | — | A short age, such as `3d`, drawn with a gray clock before the trailing value. Give it only when the row's information is stale; a fresh row draws no marker. |
| `staleLabel` | `string` | no | — | The stale marker's full text, such as `Last checked 11 weeks ago. Hours may have changed.`, set as the marker's `title` and, in place of `staleAge`, heard by a screen reader. Left unset, the `title` is `Stale for 11 wk` and a screen reader hears a hidden `Stale,` followed by the age. A linked row's link covers the marker, so no tooltip shows there. Used with `staleAge`. |
| `subtitleLines` | `1` \| `2` | no | — | The most lines the subtitle takes, at every width, before it ends in an ellipsis. Left unset, the subtitle wraps unclamped. |
| `subtitleTooltip` | `string` | no | — | The subtitle's full text, the second line of the row's one native tooltip (see `tooltip`). |
| `suggested` | `boolean` | no | `false` | Marks the row as a suggestion that is not saved until the person confirms it: a quiet accent text label on a line above the title, with no tint, border or pill. |
| `suggestedLabel` | `string` | no | `"Suggested"` | The words of the suggested label, such as "Suggested wording". Used with `suggested`. |
| `target` | `string` | no | — | Where to open the link. |
| `timeCaption` | `string` | no | — | Free text in a small line under the time window, such as `45 min left`, `starts in 1 h` or `Sun to Tue`. Leave it out and the lead draws no empty line. Used with `timeWindow`. |
| `timeWindow` | `string` | no | — | The time window a time-led row leads with, such as `3–6 pm`, `10 pm–1 am` or `All day`, drawn right-aligned, bold and tabular on one line on the title's first line. Ignored when a `lead` snippet is given. |
| `titleLines` | `1` \| `2` | no | — | The most lines the title takes, at every width, before it ends in an ellipsis. Left unset, the title wraps unclamped. The whole title stays in the document and in the row's accessible text; pass `tooltip` so a pointer can read what the clamp cut. |
| `tooltip` | `string` | no | — | The full title as text. With `subtitleTooltip` it is the row's one native tooltip, on the row itself rather than on a line, so a pointer reads it anywhere on a linked row: the title, a line break, then the subtitle's text. |
| `urgency` | `"urgent"` \| `"soon"` | no | — | How pressing the row is. `urgent` draws only the caption in the warning text colour and `soon` mutes the window; left unset, both use their default colours. Used with `timeWindow`. |
| `action` | `(opaque)` | no | — | A trailing action such as a menu button. It sits in a fixed-width column, so a changing value never moves its click target. Not expressible in JSON Schema; see the component types for the signature. |
| `actions` | `(opaque)` | no | — | Text actions at the end of the row, each a secondary small button (a link drawn as one when it has `href`), for a row whose action is the point of the row, such as a review waiting on you. They sit above the row's own link. In a row narrower than 26rem, as on a phone, they leave the end of the row for a line of their own under its text, each at its own width from the text's leading edge, never collapsing into a menu, each a 44px target under a coarse pointer. Not expressible in JSON Schema; see the component types for the signature. |
| `lead` | `(opaque)` | no | — | A fixed-width column for a time or number, such as "45 min left", drawn before the title. Rows in one list line up. Not expressible in JSON Schema; see the component types for the signature. |
| `leading` | `(opaque)` | no | — | A leading icon, thumbnail, avatar or control, drawn before the text. Not expressible in JSON Schema; see the component types for the signature. |
| `photo` | `(opaque)` | no | — | A trailing 56px photo. It reserves no space when absent. Not expressible in JSON Schema; see the component types for the signature. |
| `subtitle` | `(opaque)` | no | — | A secondary line under the title, in muted text. A status is a small dot plus a word here, never a badge. Not expressible in JSON Schema; see the component types for the signature. |
| `title` | `(opaque)` | yes | — | The row's main text. With `href`, it becomes the link and the whole row is its target. Not expressible in JSON Schema; see the component types for the signature. |
| `trailing` | `(opaque)` | no | — | A trailing value, such as a count or a short status. It is right-aligned and never moves the action column. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
