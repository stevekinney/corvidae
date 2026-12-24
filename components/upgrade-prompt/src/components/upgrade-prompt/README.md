# UpgradePrompt

<!-- generated:a11y-record:required -->

Stands where a paid feature would be: what is locked, why, the plan that opens it, its price and a way to upgrade.

## Usage

```svelte
<script lang="ts">
  import { UpgradePrompt } from '@lostgradient/cinder';
</script>

<UpgradePrompt
  title="Exports are a Pro feature"
  reason="Download every record as a file."
  planName="Pro"
  price="$29 / month"
  formAction={{ action: '/checkout', fields: { plan: 'pro' } }}
/>
```

Pass exactly one of `href`, which draws a link, and `formAction`, which draws a button in a form that sends a `POST` of its `fields` to its `action`, hydrated or not. Once hydrated, a second press while the form is being sent does nothing.

`layout="block"` (the default) is a panel for a page. `layout="row"` is a single line with no box of its own, for a list or panel, and wraps when it is narrow. `headingLevel` (2 to 6, default 3) sets the title's heading element. `price` is shown as the application formatted it.

Replace the words with `planLabel`, `callToActionLabel` and `loadingStatus`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `callToActionLabel` | `string` | no | `"Upgrade"` | The text of the link or button. |
| `class` | `string` | no | — | Custom class merged with `.cinder-upgrade-prompt`. |
| `headingLevel` | `2` \| `3` \| `4` \| `5` \| `6` | no | `3` | The level of the title's heading. |
| `href` | `string` | no | — | Where the upgrade link goes. Pass exactly one of `href` and `formAction`. |
| `layout` | `"block"` \| `"row"` | no | `"block"` | `block` is a panel for a page; `row` is a single line that wraps when it is narrow. |
| `loadingStatus` | `string` | no | `"Submitting…"` | Announced while the form is being sent. |
| `planLabel` | `string` | no | `"Included in"` | The words before the plan's name. |
| `planName` | `string` | yes | — | The name of the plan that opens the feature. |
| `price` | `string` | yes | — | That plan's price as text. It is shown as given, with a period after a slash set small and muted. |
| `reason` | `string` | yes | — | Why, in a sentence. |
| `title` | `string` | yes | — | What is locked, such as "Exports are a Pro feature". |
| `formAction` | `(opaque)` | no | — | What the upgrade form posts, and where. Pass exactly one of `href` and `formAction`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
