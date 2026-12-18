# LogoCloud

<!-- generated:a11y-record:required -->

`LogoCloud` shows the logos of customers or partners as one uniform set, under an optional caption.

## Usage

```svelte
<script lang="ts">
  import { LogoCloud } from '@lostgradient/cinder';

  const logos = [
    { id: 'quillmark', src: '/logos/quillmark.svg', alt: 'Quillmark' },
    {
      id: 'harborline',
      src: '/logos/harborline.svg',
      alt: 'Harborline',
      href: '/customers/harborline',
    },
  ];
</script>

<LogoCloud caption="Trusted by teams at" {logos} />
```

Each logo's `alt` is the company's name: it is the image's text alternative, and the accessible name of the link when the logo has an `href`. Pass `width` and `height` when you know them so the page reserves the space. Every logo is drawn at one height, with its own width and no cropping, so a wide wordmark and a square mark read as one set; give each logo's image its natural proportions. The logos are a list, named by the caption. In the `grid` and `split` layouts a linked logo's whole tile is the link, so the hit target and the focus ring match the tile.

The component never recolours a logo, because a brand's own colours are not the component's to change. A single fill cannot reach 4.5:1 on both a light and a dark surface (the best balanced grey is about 3.8:1), so supply a logo whose contrast you have checked against the surface it sits on, and a second image for the other theme when the page has one.

`layout` decides how they are arranged. `row` (the default) is one wrapping row, centred, or at the inline start with `align="start"`. `grid` is equal cells on a faint inset surface with a gap, like a tiled wall; `columns` sets how many it has once it is wide enough (2 to 6, default 4), and it uses fewer in a narrow space. `split` puts the caption and the default snippet, such as a `Section` with a title, a description and a `Button`, at the inline start, and the logos in a two-column grid at the inline end once the component is 48rem wide, and stacks them, caption first, below that. The layout answers to the component's own width.

```svelte
<script lang="ts">
  import { Button, LogoCloud, Section } from '@lostgradient/cinder';

  const logos = [
    { id: 'quillmark', src: '/logos/quillmark.svg', alt: 'Quillmark' },
    { id: 'harborline', src: '/logos/harborline.svg', alt: 'Harborline' },
  ];
</script>

<LogoCloud layout="split" caption="Trusted by teams at" {logos}>
  <Section title="The teams that ship on Friday" size="display">
    <Button variant="primary">Read their stories</Button>
  </Section>
</LogoCloud>
```

LogoCloud never scrolls or loops by itself. For a strip that moves, use `Marquee`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"center"` \| `"start"` | no | `"center"` | Where the `row` layout puts the caption and the logos: `center` or `start`. The other layouts ignore it. |
| `caption` | `string` | no | — | The line above or beside the logos, such as "Trusted by teams at". It names the list. |
| `class` | `string` | no | — | Custom class merged with `.cinder-logo-cloud`. |
| `columns` | `2` \| `3` \| `4` \| `5` \| `6` | no | `4` | How many columns a `grid` has once it is wide enough, from 2 to 6; it uses fewer in a narrow space, and never more columns than logos. The other layouts ignore it. |
| `layout` | `"row"` \| `"grid"` \| `"split"` | no | `"row"` | How the logos are arranged: `row`, `grid` or `split`. |
| `children` | `(opaque)` | no | — | Content after the caption, such as a title, a description and actions. It suits the `split` layout. Not expressible in JSON Schema; see the component types for the signature. |
| `logos` | `(opaque)` | yes | — | The logos, in reading order. They are drawn at one uniform height so they read as one set. Not expressible in JSON Schema; see the component types for the signature. |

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
