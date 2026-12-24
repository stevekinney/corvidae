# ArticleCard

<!-- generated:a11y-record:required -->

`ArticleCard` shows one blog post as a card: an optional image, category, title, excerpt, author, date and reading time.

## Usage

```svelte
<script lang="ts">
  import { ArticleCard } from '@lostgradient/cinder';
</script>

<ArticleCard
  href="/blog/shipping-a-design-system"
  title="Shipping a design system in a week"
  excerpt="What we cut, what we kept, and the three decisions that made the rest easy."
  category="Engineering"
  date="2026-03-14"
  readingTime="6 min read"
  author={{ name: 'Priya Raman', role: 'Staff engineer' }}
  image={{ src: '/covers/design-system.jpg', alt: 'A violet circle' }}
/>
```

Only `title` is required, and every other region is drawn only when you pass it, so a card without an image, an excerpt or an author has no empty space where they would be.

With `href`, the title is the card's only link and its hit area covers the whole card, so the card is one tab stop named by the title. Without `href` nothing in the card is interactive. The category badge, the author and the date are plain text, and the author is never a link.

The title is a heading at level 3 by default. Set `headingLevel` to 2 or 4 to fit the page's outline; any other value falls back to 3.

`layout` sets how the card is arranged, by the card's own width and not the viewport's. `stacked` puts the image above the text. `horizontal` puts the image beside the text once the card is 32rem wide and stacks below that. `featured` is a larger card for a lead post, with bigger type that splits into two columns at 48rem. The excerpt is clamped to three lines, or five when featured, so cards in a grid row stay level.

`plain` draws no box: no border, radius, background or shadow, and no padding. It is for a list of posts. Once the card is 32rem wide the date sits in an 8rem column with the title and summary beside it, its baseline on the first line of the body, so the titles in a column of cards start at one position whatever their dates; narrower, the date sits above the title. The date comes first in the reading order. `plain` ignores `image`, and draws the footer only for `readingTime` or `author`. With `href`, hovering underlines the title. The space between cards belongs to the list around them.

## Title settings

Set these CSS custom properties on the card, or on an ancestor, to change the title in every layout. Unset, the title looks as it always has, except that a word too long for the card wraps instead of running out of it.

- `--cinder-article-card-title-font-family`: the font, `inherit` by default, so the card's sans font. Only the title reads it.
- `--cinder-article-card-title-font-size`: the size, `var(--cinder-text-xl)` by default, or `clamp(var(--cinder-text-2xl), 4.5cqi, var(--cinder-text-4xl))` when featured. A `cqi` in your value resolves against the card's width.
- `--cinder-article-card-title-font-weight`: the weight, `var(--cinder-font-semibold)` by default.
- `--cinder-article-card-title-letter-spacing`: the letter spacing, `revert-layer` by default: the base styles' heading spacing when they are loaded, and otherwise inherited.
- `--cinder-article-card-title-line-height`: the line height, `var(--cinder-leading-tight)` by default.

`date` is an ISO date or date-time string. It is written with `Intl.DateTimeFormat` in the `locale` prop, the surrounding locale context or `en-US`, in that order. A date-only string is read in UTC so the day never shifts; pass `timeZone` to choose another zone. A value that does not parse draws nothing. `readingTime` is a string you write, such as "6 min read", and is never computed.

The image is a Cinder `Image`, cropped to 16 by 9, or 3 by 2 when featured. Pass `alt: ''` when the picture only decorates the title.

Wrap a grid of cards in a display `Section` with an eyebrow such as "Blog". Use `Grid` with `columns="repeat(auto-fit, minmax(min(18rem, 100%), 1fr))"` so a short row still fills its width.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `category` | `string` | no | — | The post's category, drawn as a badge above the title. |
| `class` | `string` | no | — | Custom class merged with `.cinder-article-card`. |
| `date` | `string` | no | — | When the post was published, as an ISO date or date-time string. A value that does not parse draws nothing. |
| `excerpt` | `string` | no | — | A short summary of the post, clamped to a few lines so cards in a row stay level. |
| `headingLevel` | `2` \| `3` \| `4` | no | `3` | The level of the title heading. A value outside 2 to 4 falls back to 3. |
| `href` | `string` | no | — | Where the post lives. With it the title is the card's only link and its hit area covers the whole card; without it nothing in the card is interactive. |
| `layout` | `"stacked"` \| `"horizontal"` \| `"featured"` \| `"plain"` | no | `"stacked"` | How the card is arranged. |
| `locale` | `string` | no | — | The BCP 47 locale the date is written in. Defaults to the surrounding locale context, then `en-US`. |
| `readingTime` | `string` | no | — | How long the post takes to read, written by the caller, such as "6 min read". It is never computed. |
| `timeZone` | `string` | no | — | The IANA time zone the date is read in. Defaults to UTC for a date-only string, so the day never shifts, and to the viewer's zone otherwise. |
| `title` | `string` | yes | — | The post's title. It is the card's heading and its accessible name. |
| `author` | `(opaque)` | no | — | Who wrote the post. The author is plain text, never a link. Not expressible in JSON Schema; see the component types for the signature. |
| `image` | `(opaque)` | no | — | The post's picture, drawn at a fixed aspect ratio and cropped to fill it. Not expressible in JSON Schema; see the component types for the signature. |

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
