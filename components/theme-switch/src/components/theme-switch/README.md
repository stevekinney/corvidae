# Theme Switch

A three-position Light, System, Dark switch in the Toggle family. A quiet pale sky sits behind Light, a deep night behind Dark, and the neutral inset surface behind System, with a raised thumb under the selected icon.

Use it to let a person choose a color theme in a header, a user menu, or a settings page. It reports the choice through `value` and `onValueChange` and does not change the document: applying the theme, and remembering it, is the application's job. Choose `Toggle` for a single on or off setting, and `SegmentedControl` for a longer list of labeled choices.

## Usage

```svelte
<script lang="ts">
  import { ThemeSwitch, type ThemeSwitchValue } from '@lostgradient/cinder';

  let theme = $state<ThemeSwitchValue>('system');
</script>

<ThemeSwitch bind:value={theme} label="Color theme" />
```

`System` is the default position. Pass `onValueChange` to react to a selection, for example to set `data-theme` on the root element:

```svelte
<script lang="ts">
  import { ThemeSwitch, type ThemeSwitchValue } from '@lostgradient/cinder';

  function apply(next: ThemeSwitchValue): void {
    document.documentElement.dataset['theme'] = next;
  }
</script>

<ThemeSwitch value="system" onValueChange={apply} />
```

## Behavior

The switch is a `radiogroup` of three buttons with `role="radio"`, so exactly one position is always selected. Clicking a position selects it. With keyboard focus on the group, the arrow keys move to the next or previous position (wrapping at the ends) and select it as they go, and Home and End select Light and Dark. Selecting the position that is already selected reports nothing.

On touch screens each position is 44px wide, so the switch takes taps up to 15px past each end of its track. That room takes no place in the layout: leave at least 16px between the switch and another control beside it.

## Invalid

When a choice can't be saved, mark the switch with `aria-invalid` and tie it to your message with `aria-describedby`. The switch takes the danger edge:

```svelte
<ThemeSwitch bind:value={theme} label="Color theme" aria-invalid aria-describedby="theme-error" />
<p id="theme-error">Your theme wasn't saved. Try again.</p>
```

Inside a `FormField` or `SettingRow`, set the field's `error` instead and the switch takes both from it.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `aria-describedby` | `string` | no | — | Ids of the elements that describe the switch, such as the message that says why saving failed. They join the ones a surrounding `FormField` or `SettingRow` gives. |
| `aria-invalid` | `false` \| `true` \| `"true"` \| `"false"` | no | — | Marks the choice invalid, for example when saving it failed, and draws the danger edge. A surrounding `FormField` or `SettingRow` with an `error` sets it too. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-theme-switch` on the radiogroup. |
| `disabled` | `boolean` | no | — | Prevents interaction when true. Sets `disabled` on each position. |
| `id` | `string` | no | — | Native id placed on the radiogroup element. |
| `label` | `string` | no | `"Theme"` | Accessible name of the radiogroup. The three positions are named Light, System and Dark. |
| `value` | `"light"` \| `"system"` \| `"dark"` | no | `"system"` | The selected position. Bindable. |
| `onValueChange` | `(opaque)` | no | — | Notify after the user selects a position, with the position that was selected. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-theme-switch-night-border`
- `--cinder-theme-switch-night-icon`
- `--cinder-theme-switch-night-icon-hover`
- `--cinder-theme-switch-night-icon-selected`
- `--cinder-theme-switch-night-thumb`
- `--cinder-theme-switch-night-track`
- `--cinder-theme-switch-sky-border`
- `--cinder-theme-switch-sky-icon`
- `--cinder-theme-switch-sky-icon-hover`
- `--cinder-theme-switch-sky-icon-selected`
- `--cinder-theme-switch-sky-thumb`
- `--cinder-theme-switch-sky-track`
- `--cinder-theme-switch-system-thumb`
- `--cinder-theme-switch-thumb-shadow-color`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
