# ImageCompare

<!-- generated:a11y-record:required -->

`ImageCompare` compares screenshots in synchronized panes, with a draggable wipe, or as a visual difference.

## Usage

```svelte
<script lang="ts">
  import { ImageCompare } from '@lostgradient/cinder';

  const before = {
    src: '/captures/checkout-round-2.png',
    alt: 'Checkout form, round 2',
    label: 'Round 2',
    caption: 'previous version',
  };
  const after = {
    src: '/captures/checkout-round-3.png',
    alt: 'Checkout form, round 3',
    label: 'Round 3',
    caption: 'this round',
  };
</script>

<ImageCompare {before} {after} />
```

Side by side, each image is a figure captioned by its `label` and `caption`. The panes scroll together by pixel offset, so two screenshots of the same width stay row for row, and they stack once the container is too narrow for two columns. Images show at their natural size.

In the `wipe` mode the two overlap: `before` shows up to a divider and `after` beyond it. The reader drags the round handle with a pointer, or uses the "Wipe position" slider under the frame, whose ends and value text name the two images by `label`. `position` is bindable, from 0 (all `after`) to 1 (all `before`). `offset` shifts `before` by whole pixels to line the two up, and applies only in the wipe; build the nudge buttons from `Button`.

```svelte
<script lang="ts">
  import { Button, ImageCompare } from '@lostgradient/cinder';

  let position = $state(0.5);
  let offset = $state({ x: 0, y: 0 });
</script>

<ImageCompare
  mode="wipe"
  bind:position
  bind:offset
  before={{ src: '/captures/round-2.png', alt: 'Round 2 capture', label: 'Round 2' }}
  after={{ src: '/captures/round-3.png', alt: 'Round 3 capture', label: 'Round 3' }}
/>
<Button onclick={() => (offset = { ...offset, x: offset.x - 1 })}>Nudge round 2 left</Button>
```

The `difference` mode uses the same framing and offset as the wipe. Identical opaque pixels appear black; changed pixels show their difference. The page owns the mode switch (a `SegmentedControl`) and passes `mode`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-image-compare`. |
| `mode` | `"side-by-side"` \| `"wipe"` \| `"difference"` | no | `"side-by-side"` | `side-by-side` shows the two in panes that scroll together, stacked when the container is narrow. `wipe` overlays them, with `before` shown up to a divider the reader drags. `difference` overlays them with difference blending so unchanged opaque pixels are black. |
| `position` | `number` | no | `0.5` | The wipe's position, from 0 (all `after`) to 1 (all `before`): the share of the frame's width that shows `before`. Bindable. Values outside 0 to 1 are clamped. |
| `after` | `(opaque)` | yes | — | The later image: the end pane side by side, the full layer under the wipe. Not expressible in JSON Schema; see the component types for the signature. |
| `before` | `(opaque)` | yes | — | The earlier image: the start pane side by side, the clipped layer in the wipe. Not expressible in JSON Schema; see the component types for the signature. |
| `offset` | `(opaque)` | no | — | How far `before` is shifted, in pixels, to line it up with `after` in the wipe or difference. Side-by-side panes are never shifted. Bindable. Not expressible in JSON Schema; see the component types for the signature. |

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
