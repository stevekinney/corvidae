# Tooltip

Hover-and-focus triggered hint for terse controls, anchored to a focusable child element.

## Usage

```svelte
<script lang="ts">
  import { Tooltip } from '@lostgradient/cinder';
</script>

<Tooltip text="Refresh data" describe={false}>
  <button type="button" aria-label="Refresh data" onclick={refresh}>R</button>
</Tooltip>
```

A tooltip whose `text` is empty renders no panel, adds no `aria-describedby` to its trigger, and never shows.

## Closing on press

Pressing the trigger closes the tooltip, by mouse, touch, Enter or Space, so it does not stay over whatever the press did. It opens again once the pointer or focus leaves and returns.

A press counts only on a control that is the trigger or inside it: a button, link, select, checkbox or an element with one of those roles. A tooltip on anything else, such as cut text or an icon that is only a picture, stays open, even inside a link or a tab, because a tap is how a touch screen opens it. So does one on an `aria-disabled` control, whose tooltip often says why it is disabled.

Pass `closeOnPress={false}` in two cases: the tooltip announces what the press did, or showing it is the only thing the button does.

```svelte
<Tooltip text={saved ? 'Saved' : 'Save this garden'} closeOnPress={false}>
  <button type="button" aria-label="Save this garden" onclick={save}>…</button>
</Tooltip>
```

`CopyButton` and `PolicyLock` already do this for their own tooltips.

## The axe `region` finding

While a tooltip shows, axe's `region` rule reports it as content outside every landmark. The finding is wrong for a tooltip, and the markup stays as it is:

- The rule is a best practice, not a WCAG success criterion. It exists so that someone moving from landmark to landmark does not miss content.
- A tooltip is not content to go looking for. It describes its trigger, which is inside your landmark: the trigger's `aria-describedby` reads it out from there, and with `describe={false}` it only repeats the trigger's name.
- The panel is drawn in `body` (or in the open modal dialog) on purpose. Inside the landmark, an ancestor that clips, transforms or stacks would cut it off or cover it. A landmark of its own would add an entry to the landmark list every time a tooltip opened.

Tell axe to count a tooltip as a region, as it already counts a dialog. `regionMatcher` replaces the default, so keep the default's selectors in it:

```js
const regionMatcher = 'dialog, [role=dialog], [role=alertdialog], svg, [role=tooltip]';

// axe-core
axe.configure({ checks: [{ id: 'region', options: { regionMatcher } }] });

// @axe-core/playwright, which has no `configure`
await new AxeBuilder({ page })
  .options({ checks: { region: { options: { regionMatcher } } } })
  .analyze();
```

This changes only the `region` check. Don't disable the rule, and don't exclude the tooltip from the run, which would also skip its contrast check.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with the component's root class. |
| `closeOnPress` | `boolean` | no | `true` | Whether pressing the trigger closes the tooltip until the pointer or focus leaves and returns. Only a press of a button, link or other control counts, and not one that is `aria-disabled`. Pass `false` when the tooltip announces what the press did, such as "Copied", or when showing it is the only thing the button does. |
| `describe` | `boolean` | no | `true` | Whether to wire tooltip text to the trigger via aria-describedby. |
| `placement` | `"top"` \| `"right"` \| `"bottom"` \| `"left"` | no | — | Preferred side of the trigger on which the tooltip appears. Default `top`. |
| `text` | `string` | yes | — | Text content rendered inside the tooltip. |
| `children` | `(opaque)` | no | — | The trigger element the tooltip wraps and anchors to. Required unless `triggerRef` supplies the anchor instead. Not expressible in JSON Schema; see the component types for the signature. |
| `triggerRef` | `(opaque)` | no | — | Explicit anchor element, for when the tooltip cannot wrap its trigger. The default form renders a wrapper around `children` and resolves the anchor from it, which puts the `role="tooltip"` panel inside whatever structure the trigger sits in. That is wrong wherever the surrounding markup constrains its children — `AvatarGroup` wraps each avatar in a `role="listitem"`, so an in-tree panel lands inside a list item. With `triggerRef`, the Tooltip renders ONLY the panel and anchors it to the supplied element, so the consumer places the panel wherever it belongs. `children` is then unnecessary — the trigger is already in the consumer's own markup. Mirrors `PopoverProps.triggerRef`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
