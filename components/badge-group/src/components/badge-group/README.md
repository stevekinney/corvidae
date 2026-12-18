# BadgeGroup

<!-- generated:a11y-record:required -->

`BadgeGroup` is a pill holding a short badge and a message, usually one link, as used above a hero title.

## Usage

```svelte
<script lang="ts">
  import { BadgeGroup } from '@lostgradient/cinder';
</script>

<BadgeGroup badge="New" message="We just shipped audit logs" href="/changelog" />
```

With an `href` the whole pill is one link whose name reads the badge, then the message, and it ends in a decorative arrow. Without one the pill is plain text and takes no focus. `tone` tints the badge only; the pill stays a light surface. `badgePlacement="end"` draws the badge after the message without changing the order a screen reader reads them. The pill wraps inside a narrow parent instead of overflowing it. Inside `Hero`, pass it as the `announcement`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `badge` | `string` | yes | — | A short label drawn as a badge, such as "New". |
| `badgePlacement` | `"start"` \| `"end"` | no | `"start"` | Which end of the pill holds the badge. The accessible name reads the badge first either way. |
| `class` | `string` | no | — | Custom class merged with `.cinder-badge-group`. |
| `href` | `string` | no | — | Where the whole pill links to. |
| `message` | `string` | yes | — | The message beside the badge. |
| `size` | `"sm"` \| `"md"` | no | `"md"` | The size of the pill and its badge. |
| `tone` | `"accent"` \| `"neutral"` \| `"success"` \| `"warning"` \| `"danger"` | no | `"accent"` | The colour of the badge. The pill itself stays a light neutral surface. |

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
