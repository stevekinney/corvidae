# DescriptionList

Semantic dl/dt/dd list for term–description pairs such as metadata or attributes.

## Usage

```svelte
<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  const items: DescriptionListItem[] = [
    { term: 'Component', definition: 'DescriptionList' },
    { term: 'Status', definition: 'Stable' },
    { term: 'Version', definition: '1.0.0' },
    { term: 'License', definition: 'MIT' },
    { term: 'Maintainer', definition: 'Cinder team' },
  ];
</script>

<DescriptionList {items} />
```

The default variant draws only a hairline between rows, with no fill or frame, so its rows start on the content's leading edge, the same edge as the heading above the list. A row with an `href` still draws its hover tint and focus ring from 12px before the term, so the tint never starts at the first glyph. The `striped`, `narrow`, `grid`, `facts` and `fields` variants keep their own insets.

The `two-column` variant sets a muted term on the left and the value on the right, with no row dividers and no inset at the start of a row, so the term sits on the text edge of what surrounds the list. The term column is 8.75rem wide, the same as the `fields` variant's, so sibling lists share one value column; below 28rem of the list's own width each term stacks above its value, close to it.

### One snippet for many rows

A `definition` snippet receives its item, so rows built from data can share one. A snippet that takes no argument still works.

```svelte
<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  const owners = [
    { name: 'Ada Lovelace', href: '/people/ada' },
    { name: 'Grace Hopper', href: '/people/grace' },
  ];
  const items = $derived<DescriptionListItem[]>(
    owners.map((owner) => ({ id: owner.href, term: owner.name, definition: profile })),
  );
</script>

{#snippet profile(item: DescriptionListItem)}
  <a href={item.id}>Profile of {item.term}</a>
{/snippet}

<DescriptionList {items} />
```

### Without lines

`divided={false}` draws no line between or around the rows in any variant: none between `default` rows, none under `fields` rows, none above and below `facts`, and no edge on a narrow `framed` group, which keeps the tint a wide one has so it still reads as a group. The rows stay apart by the space they already have. Forced colors draws no row line either, but it drops the tint, so there a `framed` group, narrow or wide, keeps a border around it.

In the `default` variant that also gives a term list of bold terms in the default text color above muted definitions, such as the definitions on an About page:

```svelte
<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  const items: DescriptionListItem[] = [
    { term: 'Verified', definition: 'A person confirmed it against the source that day.' },
    { term: 'Checked', definition: 'Software read the source again and nothing had changed.' },
  ];
</script>

<DescriptionList {items} divided={false} />
```

### Metadata for a record

`DescriptionList` is how a record shows its label and value metadata: an owner, a created date, a price. Do not draw those pairs as a row of `Badge` or `Chip` pills; pills are for a status or a short tag. The `two-column`, `fields` and `facts` variants set the label and the value side by side, so labels line up down the page and the values read as text. For a few typed facts that each take an icon and a value, such as a kind, a neighbourhood and a price band, use [`KeyFacts`](../../../../key-facts/src/components/key-facts/README.md).

### Editable properties

A detail page's property group (context, time, energy, due, start, reminder) is a `fields` list whose definitions are `{ type: 'editable', value, emptyLabel?, editor, onClose? }`. The value is a quiet button in the second column, so set and unset values start on the same edge; a value that is not set reads "Not set" (or your `emptyLabel`, such as "Add"). Activating it swaps the button for your `editor` snippet in the same column, and the snippet receives `close()` to call once a value is committed. Escape also closes it, and focus returns to the button. Put a compact Cinder control in the snippet: a `Select` for a context or energy, a `DatePicker` for a date or reminder, a `DurationField` for a time. Keyboard and screen reader behavior is in [`description-list.a11y.md`](./description-list.a11y.md).

See the "Description list editable properties" example for a whole property group with mixed set and unset values.

### Pairs that fit their space

The `grid` variant lays the pairs out in as many equal columns as the list's own width fits, about 6.5rem each (`--cinder-space-24` plus `--cinder-space-2`), with each muted term above its value at the column's start edge. The columns come from the list's inline size, never the viewport, so the same list reads three short pairs on one row in a wide card, two on a phone card and one in a narrow column. It draws no rules and no fill. An item with `wide: true` takes the whole row: give it to a value that would wrap past about two lines in a column, runs over several lines, or is code. `wide` works in the `facts` variant too. Reading order is the order of `items`.

```svelte
<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  const items: DescriptionListItem[] = [
    { term: 'Order ID', definition: '4471' },
    { term: 'Cents', definition: '4200' },
    { term: 'Reason', definition: 'Arrived damaged' },
    {
      term: 'Items',
      definition: { type: 'code', value: '[{"sku":"A-1","quantity":2}]' },
      wide: true,
    },
  ];
</script>

<DescriptionList {items} variant="grid" />
```

### A note under a value

Give an item a `note` for a muted second line under its definition: what the value is called elsewhere, such as a check read in words with its name and version beneath (`Contains phrase`, then `contains-phrase, version 1`). The note is plain text, read with the definition, and is left out when empty. Use it instead of a second row that states the same fact twice. An identifier at the note's start goes in `noteCode`, drawn in the mono family at the note's size: `{ term: 'Workflow', definition: 'Chat with an agent', noteCode: 'agentRun', note: '(built in)' }` reads `agentRun` (built in) under the name.

A long tag in a `tags` definition is shortened with an ellipsis and keeps its whole text as its title, so it never runs out of its row.

### A row that leads somewhere

Give an item an `href` when its value names something with a page of its own, such as the person who owns a record. The row ends in a quiet trailing chevron, the record-details affordance `InspectorRow` draws, and the whole row is the link's target; a control in the row, such as an identifier's copy button, stays clickable on its own. A row without an `href` draws no chevron, so read-only facts never look like links. The link is named for the term and, when the value is plain text, the value.

```svelte
<DescriptionList
  variant="fields"
  items={[
    { term: 'Owner', definition: 'Ada Lovelace', href: '/people/ada' },
    { term: 'Created', definition: 'Nov 10, 2026' },
  ]}
/>
```

### Formatted values

A definition can be a value the list formats, so every list shows timestamps, IDs and tags the same way:

- `{ type: 'timestamp', value }`: a readable date and time, with the exact time (full date, seconds and zone) on hover.
- `{ type: 'identifier', value }`: an ID or hash, shortened and set in small monospace, with an icon-only copy button that copies the whole value.
- `{ type: 'tags', tags, systemTagCount, onAddTag }`: read-only tags, with system tags counted instead of listed and an _Add a tag_ action that calls `onAddTag`.
- `{ type: 'code', value }`: text in the code font, shown whole and broken anywhere, such as a command or a value written as JSON.
- `{ type: 'empty', label }`: a field that holds nothing, written as a quiet word such as "None", so it never reads as a typed value.

```svelte
<script lang="ts">
  import { DescriptionList } from '@lostgradient/cinder';
  import type { DescriptionListItem } from '@lostgradient/cinder';

  const items: DescriptionListItem[] = [
    {
      term: 'Run ID',
      definition: { type: 'identifier', value: '3f2b9c1a-7d4e-4a86-9b0c-1e5d6f7a8b90' },
    },
    { term: 'Started', definition: { type: 'timestamp', value: '2026-10-30T14:15:07Z' } },
    {
      term: 'Tags',
      definition: {
        type: 'tags',
        tags: ['billing', 'nightly'],
        systemTagCount: 3,
        onAddTag: () => console.log('add a tag'),
      },
    },
  ];
</script>

<DescriptionList {items} variant="two-column" />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class merged onto the `.cinder-description-list` root element. |
| `density` | `"comfortable"` \| `"compact"` | no | `"comfortable"` | How close the rows sit. `compact` draws the `two-column` rows a line apart, for a few short facts read together inside a card or a sentence's flow. Has no effect on any other variant. |
| `divided` | `boolean` | no | `true` | Draws the lines a variant has between or around its rows: between the rows of `default`, under each row of `fields`, above and below `facts`, and the edge of a `framed` group narrower than 700px. Set `false` for a list with none, whose rows are set apart by space; a `framed` group then keeps its tint at every width, and under forced colors, which drops the tint, a border around the group. The other variants draw no line either way. |
| `framed` | `boolean` | no | `false` | Keeps the tinted, rounded frame around the `fields` variant. The variant is flat by default, so a record inside a pane or a card never draws a box inside a box; set this where the list stands alone on the page canvas. While the list is narrower than 700px of its own width the frame takes the raised fill of a grouped list, as an Inspector's group does below 700px of its own. Has no effect on any other variant. |
| `sideBySide` | `boolean` | no | `false` | Keeps each term and its value on one line however narrow the list is, for a short list of facts (a cause and a count of tries) whose terms are one or two words. On a phone the term column is as wide as the longest term and the value takes the rest. Only the `two-column` variant stacks at narrow widths, so only it is affected; `stack` wins when both are set. |
| `stack` | `boolean` | no | `false` | Puts every term above its value at any width. The `two-column` variant already stacks once its own container is narrower than 28rem; `stack` stacks it regardless, for a list whose page has already chosen its phone layout. Has no effect on `narrow`, whose terms stay visually hidden. |
| `variant` | `"default"` \| `"striped"` \| `"two-column"` \| `"narrow"` \| `"facts"` \| `"fields"` \| `"grid"` | no | — | Controls the visual layout: - `default`: stacked rows with visible terms. - `striped`: alternating row backgrounds. - `two-column`: a muted term on the left and the value on the right, with no row dividers; collapses to stacked at narrow widths. - `narrow`: `<dt>` is visually hidden via `.cinder-sr-only`. Only appropriate when surrounding context already labels the value. NOT a general compact mode. - `fields`: a record read as a list: a regular-weight muted term in a fixed 140px column, its value beside it, each row at least 44px tall flat, with a quiet rule under each (`framed` adds a tinted group, raised while the list is narrower than 700px); a row with an `href` ends in a trailing chevron; the term stacks above its value while the list is narrower than 23rem (368px). - `facts`: one row of equal columns, each a muted term above its value, between two quiet rules (the queues, tasks, workflow and version of a worker); wraps to more rows as the container narrows. - `grid`: the pairs flow in as many equal columns as the list's own width fits (about 6.5rem each), each a muted term above its value at the column's start edge, with no rules and no fill: a wide card reads three short pairs on one row, a phone two, a narrow column one. A `wide` item takes the whole row. |
| `actions` | `(opaque)` | no | — | Optional snippet rendered once per row. Receives the full `DescriptionListItem` so consumers can build disambiguated `aria-label` strings (e.g. `aria-label="Edit ${item.term}"`). Any interactive element in `actions` MUST set an unambiguous `aria-label`. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
