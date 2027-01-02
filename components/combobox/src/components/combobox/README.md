# Combobox

Filterable dropdown that combines a text input with a selectable option list.

Option group headings follow Cinder’s [group label pattern](../../../../core/documentation/interface-guide.md#group-labels).

## Usage

```svelte
<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';
  const options = [
    { value: 'free', label: 'Free' },
    { value: 'pro', label: 'Pro' },
    { value: 'enterprise', label: 'Enterprise', disabled: true },
  ];
</script>

<div style="max-inline-size: 24rem;">
  <Combobox
    id="combobox-disabled"
    label="Plan"
    placeholder="Locked plan selection"
    {options}
    value="pro"
    disabled
  />
</div>
```

For a narrow picker, use `widthMode="menu"` to let the anchored panel fit its choices. The default `match-anchor` keeps the panel the trigger's width; `content` and `none` use Popover's other width strategies. A picker docks as a sheet on small screens unless `sheetBelow={false}` is set. To compose a name from existing text, pass space-separated IDs in `aria-labelledby`; their order determines the accessible name for either presentation.

```svelte
<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';
  const countries = [{ value: 'us', label: 'United States of America', meta: '+1' }];
</script>

<span id="phone-label">Phone</span>
<span id="country-status">United States</span>
<div style="inline-size: 6rem;">
  <Combobox
    id="country"
    presentation="picker"
    aria-labelledby="phone-label country-status"
    widthMode="menu"
    options={countries}
  />
</div>
```

## Grouped options

Give options a `group` name to render them under headings. Ungrouped options come first without a heading, and groups follow in order of first appearance, even when the groups interleave in `options`. Each heading shows the group name and how many of its options are listed. Typing filters across every group, keeps the headings of groups that still match, and hides the rest; arrow keys move through the options in the order they are displayed.

```svelte
<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';

  const workflows = [
    { value: 'chat', label: 'Chat with an agent', group: 'Built in' },
    { value: 'digest', label: 'Daily digest', group: 'Recent' },
    { value: 'triage', label: 'Triage issues' },
  ];
</script>

<Combobox id="workflow" label="Workflow" options={workflows} />
```

The default filter matches an option's label and description, not its group name. `maxVisibleOptions` counts options in display order.

## Rows with more to say

Set `monospace` when every option label is an identifier, such as `WorkflowType`. The option labels, field value, and placeholder use the code face. Use an option's `code` to show a separate identifier beside its label.

Option rows are at least 44px tall when a coarse pointer is available.

An option can carry more than a label. `description` is a second line (add `descriptionTone: 'danger'` when it is the reason the row is wrong, such as "Can’t load, order-refund.json line 12"; a `disabled` option stays listed so the reason can be read). `code` is a raw identifier drawn small and monospaced beside the label, `suffix` is muted words on the label's own line, a space after it ("Chat with an agent", then "built in"; no comma is drawn, and the option's accessible name keeps the pause), and `meta` is short text at the trailing edge ("4 steps", "any workflow"). The `optionMeta` snippet replaces `meta` when the trailing content needs more than text. The chosen option is tinted and carries a check, after the text by default or before it with `selectedIndicator="start"`; `groupCountVisible={false}` drops the counts from group headings. `triggerLabel` is what the closed picker shows once the option is chosen when that should be shorter than the row ("Central time" for the row "Central time, Chicago"); the open list always shows `label`.

```svelte
<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';

  const events = [
    {
      value: 'run.error',
      label: 'A run fails',
      code: 'run.error',
      meta: 'any workflow',
      group: 'Runs',
    },
    {
      value: 'goal.failed',
      label: 'A goal fails',
      code: 'goal.failed',
      meta: 'any agent',
      group: 'Goals',
    },
  ];
</script>

<Combobox id="event" label="Event" options={events} selectedIndicator="start" />
```

## Picker presentation

`presentation="picker"` draws the closed field as a button that shows the chosen option's name (and its `code`), with its `description` on a second line, and opens a panel with its own search field (`searchPlaceholder`) above the options. Use it when rows need room to read; use the default `input` presentation when typing into the field itself is the point. A picker has no text of its own, so `customValueAllowed` has no effect on it. `matchCountVisible` shows "2 of 16" beside the search field while something is typed.

## Footer

The `footer` snippet draws content under the options, outside the `role="listbox"` element, so it stays visible while the list scrolls and when nothing matches. It receives `{ query, matchCount, totalCount }`. A link or button in it is a keyboard stop of its own: Tab from the field lands on it with the list still open. There is one exception to its place: where a list above its field has room for no more than one option, the footer is drawn above the options, so that the option stays next to the field and the footer passes the edge of the screen instead. A `presentation="picker"` footer stays below.

```svelte
<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';

  const workflows = [
    { value: 'chat', label: 'Chat with an agent', description: 'Send a message each run.' },
  ];
</script>

<Combobox
  id="workflow"
  label="Workflow"
  presentation="picker"
  placeholder="Pick a workflow"
  searchPlaceholder="Search workflows"
  options={workflows}
  noMatchLabel={(query) => `No workflows match “${query}”.`}
>
  {#snippet footer()}
    No match? <a href="/workflows/new">Create one</a>
  {/snippet}
</Combobox>
```

## Loading and load errors

`loading` keeps the field a combobox, with its label, required marker and chevron, and shows `loadingLabel` where the value goes; it does not open. Set `stillLoadingAfter` (10000 for the Cinder loading rule) and `onCancel` and Skeleton’s own "Still loading" status, with a ghost Cancel, appears under the field. It is not a banner.

`loadError` (`{ title, description?, retryLabel? }`) shows the failure above the options in the open panel, with a "Try again" button that calls `onRetry`. The options you do have stay listed and selectable beneath it. A divider appears below the error when visible options or empty-state text follow it. A footer draws its own divider.

The options list stays anchored to the field at every viewport width inside an open modal dialog, including a bottom sheet.

## Native forms

With `name`, a submitted form carries these entries. "Unhydrated" is server HTML that no script has hydrated.

| Entry       | Unhydrated            | Mounted                                                    |
| ----------- | --------------------- | ---------------------------------------------------------- |
| `name.text` | The text in the field | The text in the field                                      |
| `name`      | Not sent              | The chosen option's value, or empty when nothing is chosen |

A disabled field sends nothing. Unhydrated, the options are offered by a `datalist` and the server reads `name.text`, which is an option's label rather than its value. Text typed before hydration is kept: text that names an enabled option (or any text, with `customValueAllowed`) is chosen at mount, and other text stays on screen, marked invalid, with `name` empty, until it is answered: an option is picked or a custom value committed, the text changes, the form is reset, the parent sets `value`, or options arrive that name it, which chooses that option. Filtering, the option list and its descriptions, `maxVisibleOptions` and the footer need the script.

A `presentation="picker"` sends one entry, `name`, with the chosen option's value, unhydrated and mounted alike, and never sends `name.text`. Its list is in the server HTML as native radio buttons, so a person can open it, choose and submit with no script. The list stays open after a choice and shows it, because the closed field can't change its words until the script arrives. At mount the choice is kept, shown in the field and reported once through `onValueChange`. These parts of a picker need the script:

- The search field, which is drawn at mount. Until then the list shows every option, up to `maxVisibleOptions`. A list that is open at mount gains the search field then, so its options move down.
- Options past `maxVisibleOptions`. A served value among them is still sent.
- Options loaded from a server after the page, and `onRetry`, whose button is hidden until mount.
- A picker with no `name`: its list isn't in the server HTML.

`customValueAllowed` belongs to the typed field and needs the script as well: without it the server reads the custom text from `name.text`.

Name a picker with the `label` prop rather than a `<label>` around it. The list of a picker with a `name` is inside the field, so a `<label>` around both would add the open list's words to the field's name.

The footer of a picker with a `name` is part of the form around it: its named fields are submitted while the list is closed, an empty `required` one makes the form invalid, and Enter in one submits it. Don't put a `<form>` in it. Keys typed in the search reach the elements around the field, but Enter there submits nothing.

Until mount, two pickers with one `name` in one form are one group of radio buttons: an untouched form sends only the last one's value, choosing in one clears the other, and a choice in the second is lost at mount. Once mounted, both are sent. Give each its own `name`.

Before the script arrives, a long list opens at its top rather than at the chosen option, and it stays open when Tab leaves it; Escape closes it. A long list that is open at mount scrolls to the chosen option, even when the person had already scrolled. In Firefox, before the script, the first Tab into a list that scrolls stops on the list, and the next one reaches the options.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"outlined"` \| `"filled"` | no | — | `filled` draws the control on the inset surface with a 12px radius. Under comfortable density, an unset appearance uses the same filled treatment and a 48px medium control; `outlined` opts out of that density default. |
| `aria-describedby` | `string` | no | — | External element id(s) to compose into `aria-describedby`. Composed after the component-generated description and error ids, matching the field-control contract in Select. Useful for tooltip ids, counter ids, or any external hint. |
| `aria-label` | `string` | no | — | Accessible name for the input when no visible label is rendered. |
| `aria-labelledby` | `string` | no | — | Space-separated IDs naming the control, in the order they should be announced. |
| `capNoteVisible` | `boolean` | no | `true` | Whether to draw the default result-cap note. Set to false when a custom footer reports the cap. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-combobox`. |
| `customValueAllowed` | `boolean` | no | — | Allow committing typed text that is not present in `options`. |
| `description` | `string` | no | — | Helper text displayed below the input; wired via aria-describedby. |
| `disabled` | `boolean` | no | — | Disables the combobox. Inherited from a wrapping FormField when unset. |
| `error` | `string` | no | — | Validation error message; sets aria-invalid="true". |
| `groupCountVisible` | `boolean` | no | `true` | Whether a group heading shows how many of the group's options are listed. |
| `id` | `string` | yes | — | Unique identifier — required for label association and ARIA wiring. |
| `label` | `string` | no | — | Visible label rendered in a `<label>` associated via `for`. |
| `loading` | `boolean` | no | `false` | Draw the loading state: the field keeps its label, required marker and chevron, shows `loadingLabel` where the value goes, and does not open. |
| `loadingLabel` | `string` | no | `"Loading…"` | Text shown in the field while `loading` ("Loading workflows…"). |
| `matchCountVisible` | `boolean` | no | `false` | Picker only: show "N of M" beside the search field while something is typed in it. |
| `maxVisibleOptions` | `number` | no | — | Hard cap on visible filtered options. Default 200. |
| `monospace` | `boolean` | no | `false` | Use when every option label is an identifier. Sets labels, field values, and placeholders in the monospace face. An option's `code` adds a separate identifier beside its label. Option rows have a 44px minimum height under a coarse pointer. |
| `name` | `string` | no | — | Native form field name. Submits the chosen value once mounted, and the field's text as `name.text`. |
| `placeholder` | `string` | no | — | Placeholder when no value is selected. |
| `presentation` | `"input"` \| `"picker"` | no | `"input"` | `input` types into the closed field; `picker` is a button that opens a panel with its own search field. See `ComboboxPresentation`. `customValueAllowed` has no effect on a picker, which has no text of its own to commit. |
| `required` | `boolean` | no | — | Marks the field required: renders the required marker on the label and sets `aria-required` on the input. Inherited from a wrapping FormField when unset. |
| `searchPlaceholder` | `string` | no | `"Search"` | Picker only: persistent label and accessible name of the search field in the open panel ("Search workflows"). |
| `selectedIndicator` | `"start"` \| `"end"` | no | `"end"` | Where the check on the chosen option sits: after the text (`end`) or before it (`start`). |
| `sheetBelow` | `string` \| `false` | no | — | Viewport width below which the options panel docks to the bottom edge as a sheet (Popover's `sheetBelow`, with focus kept in the input), instead of anchoring to the input. A simple CSS length such as `'640px'`, or `false` to always anchor. Default `'640px'` for `presentation="picker"` and `false` for a typed `input`, whose list stays anchored under the field at every width. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px, `lg` 40px, the same heights as a Button of that size. |
| `stillLoadingAfter` | `number` | no | — | While `loading`, milliseconds after which Skeleton's own "Still loading" status appears under the field. Use `10000` for the Cinder loading rule. Omit to never show it. |
| `textInputValue` | `string` | no | — | Free-text input value (the text the user has typed). Bindable. |
| `widthMode` | `"content"` \| `"match-anchor"` \| `"menu"` \| `"none"` | no | `"match-anchor"` | Panel width strategy. Use `menu` for a narrow trigger with longer choices. |
| `filter` | `(opaque)` | no | — | Custom synchronous filter. Receives an option and the current input value; returns true to keep. Defaults to case-insensitive substring match on label. Not expressible in JSON Schema; see the component types for the signature. |
| `footer` | `(opaque)` | no | — | Content drawn below the options, outside the `role="listbox"` element, so the arrow keys never reach it, and it stays visible while the options scroll and when none match. A link or button in it is a keyboard stop of its own, after the last option, reached with Tab from the field. Not expressible in JSON Schema; see the component types for the signature. |
| `loadError` | `(opaque)` | no | — | The option list failed to load; see `ComboboxLoadError`. The panel shows it above the options. Not expressible in JSON Schema; see the component types for the signature. |
| `noMatchLabel` | `(opaque)` | no | — | The text of the empty panel when nothing matches, or a function of what was typed. Not expressible in JSON Schema; see the component types for the signature. |
| `onCancel` | `(opaque)` | no | — | While `loading`, called when Cancel in the "Still loading" status is pressed. The button renders only when this is set. Not expressible in JSON Schema; see the component types for the signature. |
| `onRetry` | `(opaque)` | no | — | Called when the retry button in `loadError` is pressed. The button renders only when this is set. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Called when an option, or an arbitrary value when enabled, is committed. Not expressible in JSON Schema; see the component types for the signature. |
| `optionMeta` | `(opaque)` | no | — | Content drawn at the trailing edge of each row, replacing the option's `meta` text. It sits inside the option, so it is part of the option's accessible name. Not expressible in JSON Schema; see the component types for the signature. |
| `options` | `(opaque)` | yes | — | Full set of options to filter. The sole inference source for T. Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | no | — | Currently selected value. Bindable. `''` when nothing is selected. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
