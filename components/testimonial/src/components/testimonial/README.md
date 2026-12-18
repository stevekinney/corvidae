# Testimonial

<!-- generated:a11y-record:required -->

`Testimonial` shows one customer quote with who said it, and optionally the customer's logo and a star rating.

## Usage

```svelte
<script lang="ts">
  import { Testimonial } from '@lostgradient/cinder';
</script>

<Testimonial
  quote="We moved forty services onto it in a quarter and never paged the platform team."
  author={{ name: 'Priya Raman', role: 'Head of Platform, Northwind' }}
/>
```

The quote is a `figure` holding a `blockquote` and a `figcaption` with the author. Pass the quote without quotation marks: the component draws curly marks in CSS (`quotes`, `::before` and `::after`), so the text stays clean for copying, search and translation. The author's photo comes from `author.avatarSrc`; without one the avatar shows the name's initials. The avatar is decorative, because the name is printed beside it.

`size="featured"` sets a larger quote for a single centred testimonial or the lead card in a grid, sized by the testimonial's own width. `align="center"` centres the logo, rating, quote and author. `surface="card"` draws a bordered, raised surface so several testimonials read as a set.

```svelte
<Testimonial
  size="featured"
  align="center"
  rating={5}
  quote="It is the calmest our release process has ever been."
  author={{ name: 'Priya Raman', role: 'Head of Platform, Northwind' }}
>
  {#snippet logo()}
    <img src="/northwind.svg" alt="Northwind" />
  {/snippet}
</Testimonial>
```

`rating` shows a read-only star rating from 0 to 5 whose accessible name says how many stars out of five. A value outside that range is clamped. The logo snippet goes above the quote; give any image in it an `alt`.

A section's title belongs to `Section`: wrap a grid of testimonials in a display `Section` with an eyebrow such as "Testimonials". To make one card the lead of a grid, give its grid cell `grid-column: 1 / -1`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"start"` \| `"center"` | no | `"start"` | Where the content sits. |
| `class` | `string` | no | — | Custom class merged with `.cinder-testimonial`. |
| `quote` | `string` | yes | — | The customer's words, without quotation marks: the component draws them. |
| `rating` | `number` | no | — | A star rating from 0 to 5, shown read-only above the quote with a text equivalent for assistive technology. |
| `size` | `"default"` \| `"featured"` | no | `"default"` | How large the quote is set. `featured` suits one centred testimonial or the lead card in a grid. |
| `surface` | `"none"` \| `"card"` | no | `"none"` | The surface the testimonial draws. `card` is a bordered, raised surface for a grid of them. |
| `author` | `(opaque)` | yes | — | The person who said it. Not expressible in JSON Schema; see the component types for the signature. |
| `logo` | `(opaque)` | no | — | The customer company's mark, shown above the quote. Give any image inside it an `alt`. Not expressible in JSON Schema; see the component types for the signature. |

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
