# Select

Dropdown select for choosing a single option from a predefined list: the platform `<select>` by default, or a drawn listbox (`presentation="listbox"`) when the options need descriptions, group headings, a check on the current one or a footer.

Option group headings follow Cinder’s [group label pattern](../../../../core/documentation/interface-guide.md#group-labels).

## Usage

```svelte
<script lang="ts">
  import { Select } from '@lostgradient/cinder';
  const options = [
    { value: 'free', label: 'Free' },
    { value: 'pro', label: 'Pro' },
    { value: 'enterprise', label: 'Enterprise (contact sales)', disabled: true },
  ];

  let plan = $state(options[0]?.value ?? 'free');
</script>

<Select id="plan" bind:value={plan} {options} label="Plan" />
```

### Native presentation

Import `NativeSelect` from `@lostgradient/cinder/native-select` when the field always uses the platform picker. It shares Select’s native field, validation and value binding, and lets bundlers omit the custom listbox, its overlays and their styles.

### Ghost variant

Inside a bordered container (a composer, an inline toolbar) use `variant="ghost"`: no border or fill at rest, a neutral tint on hover and while open, the focus ring around the whole control, the chevron kept. Bordered selects remain for forms and filter bars. `valuePrefix` draws a muted word before the value.

```svelte
<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  let model = $state('sonnet');
</script>

<Select
  id="model"
  label="Model"
  labelVisible={false}
  valuePrefix="Model"
  variant="ghost"
  presentation="listbox"
  bind:value={model}
  options={[
    { value: 'opus', label: 'Claude Opus 5.5', description: 'Most capable, tools, images' },
    { value: 'sonnet', label: 'Claude Sonnet 5.5', description: 'Balanced, tools, images' },
  ]}
/>
```

### Listbox presentation

`presentation="listbox"` draws a button that opens a listbox. Options can carry a `description`, a `note` and a `group`; `groups` names the headings, divides them and can add a non-selectable `message`; `leading` draws a mark before each option; `footer` renders outside the listbox with its own keyboard stop; `placeholder` shows while no option is selected; `readonly` keeps the value focusable but not changeable. See `select.a11y.md` for the keyboard model. An option's `suffix` adds muted words on the label's own line, a space after it ("Nightly archiver", then "no description"; no comma is drawn, and the option's accessible name keeps the pause), and `triggerSuffix` adds muted words after the value in the trigger only ("Claude Sonnet 5.5", then "Anthropic"). An option marked `code` is an identifier, such as a secret's key: its label is drawn in monospace, in the list and in the trigger once chosen, and, when it does not fit, cut in its middle (`Text truncate="middle"`) with the whole label in a tooltip. Its accessible name is the whole label followed by its note, so the cut never splits it; the field's label, help and placeholder keep the field's own face. `onValueChangeRequest` can refuse or replace a pick before it is written, and the control shows what it returned, never the refused pick.

With a `name`, the list is in the server HTML as native radio buttons, so on a page whose script never arrives a person can open it, choose and submit. The list stays open after a choice and shows it, because the trigger can't change its words until the script arrives. At mount the choice is kept and shown in the trigger, and `onValueChangeRequest` and then `onValueChange` hear of it once. The form sends the same `name` and value before and after mount. Without a `name` the list needs the script.

Name a listbox with the `label` prop rather than a `<label>` around it. The list of one with a `name` is inside the field, so a `<label>` around both would add the open list's words to the trigger's name.

The footer of a listbox with a `name` is part of the form around the field: its named fields are submitted while the list is closed, an empty `required` one makes the form invalid, and Enter in one submits it. Don't put a `<form>` in it. Clicks on the options reach the elements around the field.

Until mount, two listboxes with one `name` in one form are one group of radio buttons: an untouched form sends only the last one's value, choosing in one clears the other, and a choice in the second is lost at mount. Once mounted, both are sent. Give each its own `name`.

Before the script arrives, a long list opens at its top rather than at the chosen option, and it stays open when Tab leaves it; Escape closes it. A long list that is open at mount scrolls to the chosen option, even when the person had already scrolled. In Firefox, before the script, the first Tab into a list that scrolls stops on the list, and the next one reaches the options.

## Width

A `default` select stretches to fill its container. Set `width="auto"` to size it to its content instead, no wider than the container, keeping the bordered look and the height `size` names, so a bordered select can sit in a toolbar without a width of its own. The `ghost` and `inline` variants already size to their content and draw the same with either value. The root carries `data-cinder-width` with either value. With `presentation="listbox"` the list is no longer held to the trigger's width, as for `ghost` and `inline`: it is as wide as its content, and never narrower than 16rem.

```svelte
<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  let sort = $state('newest');
</script>

<Select
  id="sort"
  label="Sort"
  labelVisible={false}
  width="auto"
  options={[
    { value: 'newest', label: 'Newest' },
    { value: 'oldest', label: 'Oldest' },
  ]}
  bind:value={sort}
/>
```

## Appearance and the inline variant

The native select never shows the browser's caret: it uses `appearance: none` and Cinder's clipped chevron (18px, 12px from the end, with 40px of end padding), in every appearance. `appearance="filled"` draws an inset fill inside the 1px `--cinder-control-border` edge with a 12px radius, and under `data-density="comfortable"` a select with no `appearance` is filled and 48px tall; `appearance="outlined"` opts out. The ghost variant has no fill and ignores `appearance`; the inline variant is outlined unless `appearance="filled"`.

`variant="inline"` is for a select inside a sentence. It takes the surrounding text size and weight, the `sm` height and an auto width, whatever `size` says. The field is an inline-level box, but it holds block-level children, so put it in a `div` or a flex row rather than a `p`:

```svelte
<script lang="ts">
  import { Select } from '@lostgradient/cinder';

  let sender = $state('anyone');
</script>

<div>
  Archive messages from
  <Select
    id="sender"
    label="Sender"
    labelVisible={false}
    variant="inline"
    options={[
      { value: 'anyone', label: 'anyone' },
      { value: 'contacts', label: 'my contacts' },
    ]}
    bind:value={sender}
  />
  after a week.
</div>
```

Inside an open modal dialog, including a bottom sheet, the drawn listbox stays anchored to the field at every viewport width.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `appearance` | `"outlined"` \| `"filled"` | no | — | How the bordered select is drawn. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary the fill alone would lose, with a 12px radius, a 48px height in the comfortable density and the 2px focus ring. Left unset, the select follows its density: `filled` under `data-density="comfortable"`, `outlined` otherwise. The `ghost` variant has no fill and ignores it; `inline` is outlined unless `"filled"` is set. The native caret never shows: the Cinder chevron is the only one. |
| `class` | `string` | no | — | Extra class names merged with `.cinder-select-field`. |
| `description` | `string` | no | — | Helper text rendered below the control; wired via `aria-describedby`. |
| `disabled` | `boolean` | no | — | Disables the control. |
| `error` | `string` | no | — | Validation error message; sets `aria-invalid="true"` and is wired via `aria-describedby`. |
| `id` | `string` | yes | — | Unique identifier — required for label association and ARIA wiring. |
| `label` | `string` | no | — | Visible label rendered in a `<label>` associated via `for`. |
| `labelVisible` | `boolean` | no | `true` | Whether the label is visibly rendered. Set `false` to visually hide it while keeping it available to assistive technology. |
| `loading` | `boolean` | no | `false` | The options are still arriving. The control is disabled, carries `aria-busy`, and swaps its chevron for a spinner, so a person who taps it knows why nothing opens. Pair it with a `placeholder` such as "Loading models". |
| `mutating` | `boolean` | no | `false` | Marks a select that changes something. Inside a stale `<StaleRegion>` it goes inert: it can be focused but not opened or changed, carries `aria-disabled`, and the region's reason describes it. It returns by itself when the region stops being stale. |
| `placeholder` | `string` | no | — | Text shown while no option is selected, such as `Loading models` or `Choose a target`. The listbox draws it in the trigger; the native select draws it as a first option that cannot be chosen and is not listed. |
| `presentation` | `"native"` \| `"listbox"` | no | `"native"` | Native `<select>` or a drawn listbox; see `SelectPresentation`. The listbox-only props below (`valuePrefix`, `leading`, `footer`, `groups`, and the rich option fields) do nothing in the native presentation. `placeholder` works in both. |
| `quietBorder` | `boolean` | no | `false` | Uses Cinder's opt-in quiet resting boundary for an outlined control in a dense settings surface. Hover, focus, invalid, disabled, and high-contrast states keep their standard treatments. |
| `readonly` | `boolean` | no | — | The control shows its value and can be focused, but does not open and does not change. Exposed as `aria-readonly` on the listbox presentation; the native presentation also blocks the picker. |
| `required` | `boolean` | no | — | Marks the control required and sets the native `required` attribute. |
| `sheetBelow` | `string` \| `false` | no | `"640px"` | Listbox only: viewport width below which the options dock to the bottom edge as a sheet. A simple CSS length such as `'640px'`, or `false` to always anchor. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px, `lg` 40px. Replaces the native list-box `size` attribute, which Cinder does not forward. |
| `tone` | `"default"` \| `"accent"` | no | `"default"` | Colour of the value. `accent` draws it in the accent colour and weight, for the one select that names what the container it sits in is about to do (the agent a new chat is with), beside `default` controls that only set options. |
| `valuePrefix` | `string` | no | — | Listbox only: muted text drawn before the value in the trigger ("Model" before "Claude Sonnet 5.5"). It is decorative and hidden from assistive technology; the name comes from `label`. |
| `variant` | `"default"` \| `"ghost"` \| `"inline"` | no | `"default"` | Visual style. `ghost` has no border or fill at rest, a neutral tint on hover and while open, the focus ring wrapping the whole control, and keeps its chevron: use it for a select inside a bordered container (a composer, an inline toolbar) so the row of controls reads as one surface. `inline` sits inside a sentence ("Archive messages from [sender]"): it takes the surrounding text size and weight, the `sm` height and an auto width, whatever `size` says. `default` is the bordered select for forms and filter bars. |
| `width` | `"fill"` \| `"auto"` | no | `"fill"` | How wide the `default` variant is. `fill` stretches to the container, as every select does unless told otherwise. `auto` sizes to the content (`inline-size: fit-content`, no wider than the container) and keeps the `size` height and the bordered look, so a bordered select can sit in a toolbar without a width of its own. The `ghost` and `inline` variants already size to their content and draw the same with either value. |
| `footer` | `(opaque)` | no | — | Listbox only: content drawn below the options, outside the `role="listbox"` element, so the arrow keys never reach it. A link or button in it is a keyboard stop of its own, after the last option, reached with Tab from the trigger. Not expressible in JSON Schema; see the component types for the signature. |
| `groups` | `(opaque)` | no | — | Listbox only: headings, dividers and messages for the option groups. Not expressible in JSON Schema; see the component types for the signature. |
| `leading` | `(opaque)` | no | — | Listbox only: a mark drawn before each option's label and before the selected value in the trigger, such as an avatar. Decorative. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChange` | `(opaque)` | no | — | Called with the new value when the person picks an option. Not expressible in JSON Schema; see the component types for the signature. |
| `onValueChangeRequest` | `(opaque)` | no | — | Intercepts the option the person picked before the bindable value is written. Return a replacement value to use instead, including the current value to refuse the pick; return nothing to accept it. The control shows what the hook returned, never the refused pick. Not expressible in JSON Schema; see the component types for the signature. |
| `options` | `(opaque)` | yes | — | Options to render as `<option>` children. The sole inference source for T. Not expressible in JSON Schema; see the component types for the signature. |
| `value` | `(opaque)` | no | — | Bound selected value. `undefined` when nothing is selected. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
