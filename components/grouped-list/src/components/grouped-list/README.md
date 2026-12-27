# GroupedList

<!-- generated:a11y-record:required -->

`GroupedList` is an inset group: one rounded surface that holds its rows, a header and footer outside the surface, and an optional quick-add first row (a leading accent "+", a borderless input, and Return to submit). Rows are `GroupedListItem` elements, whose separators start at the text.

`divided={false}` draws no line between rows, of any kind, and gives each row 12px of block padding instead of 10px so the rows still read as separate. A placeholder matches it with `<Skeleton variant="grouped" divided={false} />`.

`edged={false}` draws the group with no line around it, in either theme. Its surface takes the `--cinder-surface-inset` tint in both, because in the light theme the default surface is the same white as the page; forced colors still draws a border. Give a `<Skeleton variant="grouped">` placeholder `edged={false}` too, so the surface does not change when the rows load.

```svelte
<GroupedList header="Open now" edged={false}>
  <!-- GroupedListItem rows -->
</GroupedList>
```

The header, the footer and the `more` link sit outside the surface, so their text starts on the surface's own edge, which is the page edge in a normal column, not on the rows' 16px inset. Text that is not inside a surface shares the page edge; only text inside a surface takes its inset.

The headings follow Cinder’s [group label pattern](../../../../core/documentation/interface-guide.md#group-labels).

## The time column

In a time-led list, `timeColumn="widest"` makes one time column as wide as the widest window or caption in the list, so a long window such as "10:30 pm–12:30 am" never runs into the name, and short windows leave no empty gap. Every row uses that width and the names line up. No row is ever wider than the list. Where the box is too narrow for that, the column gives way to the name: a window wraps after its dash, never inside "10:30 pm", and captions wrap between words. The name wraps between words too, beside the age and value, which move under it only when its longest word does not fit beside them. A name keeps at least `5rem` (or the whole column, where that is narrower), so a name of short words is not squeezed to one of them, and the age and value move under it when `5rem` does not fit beside them. A photo that does not fit beside the name moves under the row's text, and an `action` button stays beside the name, before the photo; with enlarged text in a narrow box it moves under the name, so the name is not squeezed to a letter or two. With enlarged text, or in a box under `17rem`, every time goes above its name. A list in which any row has an `action` button does so under `19rem`, one with a `leading` snippet under `22rem`, and one with both a picture (`leadingKind="media"`) and an `action` under `23rem`, since those take room of their own; give the placeholder the same props to match: `action` for a list with a button, `leading` for one with a slot, and all of `leading`, `leadingKind="media"` and `action` for one with a picture and a button. It is plain CSS (a subgrid), so it works in server HTML that is never hydrated. Set `--cinder-grouped-list-item-time-column-min-width` for a column that stays at least that wide wherever the name still has its room, such as to keep two lists aligned, and give a `<Skeleton variant="grouped" timed timeColumn="widest">` placeholder the same minimum, or the column jumps when the rows load. The leading slot is a column of the list too, so one row with a `leading` snippet indents every row's time.

```svelte
<div style="--cinder-grouped-list-item-time-column-min-width: 7rem">
  <GroupedList header="Open now" timeColumn="widest">
    <!-- time-led GroupedListItem rows -->
  </GroupedList>
</div>
```

With `widest` the list's own width, not each row's, decides when a time-led row takes its narrow form. At any width, a stale age and a trailing value that don't fit beside the name move under it together.

## Usage

```svelte
<script lang="ts">
  import { GroupedList, GroupedListItem } from '@lostgradient/cinder';
</script>

<GroupedList header="Wi-Fi" footer="Known networks join automatically.">
  <GroupedListItem href="/settings/home">
    {#snippet title()}Home{/snippet}
    {#snippet subtitle()}Connected{/snippet}
  </GroupedListItem>
  <GroupedListItem href="/settings/office">
    {#snippet title()}Office{/snippet}
  </GroupedListItem>
</GroupedList>
```

### A link to the full set

When the group shows only part of a set (the latest events of a run, the first few results), end it with `more` rather than a link placed after the `GroupedList`. The link is drawn as a `Link` in its `more` form, 8px under the group, or under its footer, on the group's edge like the header and footer. Its hit area reaches 44px under a coarse pointer without moving it.

```svelte
<GroupedList header="Recent events" more={{ label: 'View the whole History', href: '/history' }}>
  <!-- the latest three rows -->
</GroupedList>
```

### Quick add

`onItemAdd` adds the quick-add row and receives its trimmed text. To post the row without a callback, give `action` and the `name` the text goes under; `hiddenFields` adds named values, and the method is `post` unless you ask for `get`. The input and its button are in the server HTML, so the row works in a page that is never hydrated. With both `action` and `onItemAdd`, a hydrated page calls `onItemAdd` instead of sending the form.

```svelte
<GroupedList header="Tasks" action="/tasks" name="task" hiddenFields={{ list: 'errands' }} />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `action` | `string` | no | — | The URL the quick-add row posts to natively. It shows the row, and with no `onItemAdd` the browser sends it, hydrated or not. With both, a hydrated page calls `onItemAdd` and sends nothing itself, and an unhydrated page posts here. Requires `name`. |
| `addLabel` | `string` | no | `"Add an item"` | Accessible name of the quick-add input. |
| `addPlaceholder` | `string` | no | — | Placeholder text of the quick-add input. Left unset, it shows the label. |
| `addSubmitLabel` | `string` | no | `"Add"` | Label of the button that commits the quick-add text. It is always in the row, so a person on a phone, with no visible Enter key, can see how to add the entry. |
| `class` | `string` | no | — | Custom class merged with `.cinder-grouped-list`. |
| `divided` | `boolean` | no | `true` | Draws a line between rows. Set `false` for a list with none, where each row gets a little more room instead. |
| `edged` | `boolean` | no | `true` | Draws an edge around the group in the light theme, where its surface is the same white as the page. Set `false` for a group with no line in either theme: it takes the `--cinder-surface-inset` tint instead, and forced colors still draws a border. |
| `footer` | `string` | no | — | A note drawn under the group, outside its surface and on its edge, in small muted text. |
| `header` | `string` | no | — | A header drawn above the group, outside its surface and on its edge, in small muted text. It also names the list. |
| `hiddenFields` | `object` | no | — | Extra values the quick-add form submits, by name, each rendered as a hidden input. |
| `method` | `"get"` \| `"post"` | no | `"post"` | The quick-add form's method. `get` puts the field values in the URL. |
| `name` | `string` | no | — | The name the quick-add text is submitted under. Required with `action`. |
| `timeColumn` | `"fixed"` \| `"widest"` | no | `"fixed"` | How time-led rows size their time column. `fixed` gives every list the same width, set with `--cinder-grouped-list-item-time-column-width`. `widest` makes one column as wide as the list's widest window or caption, so no window runs past it and short ones leave no gap; in a narrow box a long window wraps after its dash so the name keeps its room. A page sets the column's minimum with `--cinder-grouped-list-item-time-column-min-width`. |
| `children` | `(opaque)` | no | — | The rows: GroupedListItem elements. Not expressible in JSON Schema; see the component types for the signature. |
| `more` | `(opaque)` | no | — | A link to the full set when the group shows only part of it ("View the whole History"), drawn under the group as a Cinder `Link` in its `more` form, on the group's edge, as the header and footer are. It renders after `footer` when both are set. Use it instead of a link placed after the GroupedList, which nothing spaces or insets. It always navigates, so it takes an `href` and no callback. Not expressible in JSON Schema; see the component types for the signature. |
| `onItemAdd` | `(opaque)` | no | — | Adds a quick-add first row: a leading accent "+", a borderless input and a submit button. Submitting calls this with the trimmed text and clears the input; an empty entry is ignored. `action` adds the row too. Not expressible in JSON Schema; see the component types for the signature. |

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
