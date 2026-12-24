# ArticleHeader

<!-- generated:a11y-record:required -->

`ArticleHeader` is the top of a long-form page: a title with an optional eyebrow and standfirst, a byline with a date and reading time, tags, and a cover picture with a caption.

## Usage

```svelte
<script lang="ts">
  import { ArticleHeader } from '@lostgradient/cinder';
</script>

<ArticleHeader
  eyebrow="Engineering"
  title="Shipping a design system in a week"
  description="What we cut, what we kept, and the three decisions that made the rest easy."
  date="2026-03-14"
  readingTime="8 min read"
  author={{ name: 'Priya Raman', role: 'Staff engineer' }}
  tags={[
    { id: 'design-systems', label: 'Design systems', href: '/tags/design-systems' },
    { id: 'case-study', label: 'Case study' },
  ]}
  image={{
    src: '/covers/design-system.jpg',
    alt: 'A violet circle',
    caption: 'The first two components.',
  }}
/>
```

Only `title` is required, and every other region is drawn only when you pass it. The title is an h1 by default; set `headingLevel={2}` for an article inside a page that already has its own h1, and any other value falls back to 1. The eyebrow, the title and the description share one `hgroup`, so the standfirst reads as the heading's subtitle; a header with neither eyebrow nor description is a bare heading.

The header is a native `header` element with no landmark role of its own inside an `article` or `main`. Placed directly under `body` it becomes the page's banner, so put it inside the article or main region.

`align` is `center` by default; `start` sets the text at the inline start, which suits a long article. The header sets no width of its own. Put it in a `Container` of the width you want: its text keeps a reading measure, and the cover picture runs the full width of the container, so a wide container gives a wide picture over a narrow title.

`date` is an ISO date or date-time string, written with `Intl.DateTimeFormat` in the `locale` prop, the surrounding locale context or `en-US`, in that order. A date-only string is read in UTC so the day never shifts; pass `timeZone` to choose another zone. A value that does not parse draws nothing. `readingTime` is a string you write, such as "8 min read", and is never computed. The author is plain text, never a link.

`tags` is a list labelled "Tags". A tag with an `href` is a link whose name is its label; a tag without one is a plain badge. Each tag's `id` is its key.

The cover picture is a `figure` drawn eagerly with high fetch priority, because it sits at the top of the page. Its `alt` is required, and the `caption` adds to it and never replaces it.

For a whole article, put the header and a `Markdown` body in one prose-width `Container`.

## Title settings

Set these CSS custom properties on the header, or on an ancestor, to change the title. Unset, the header looks as it always has.

- `--cinder-article-header-title-font-family`: the font, `inherit` by default, so the header's sans font. Only the title reads it.
- `--cinder-article-header-title-font-size`: the size, `clamp(var(--cinder-text-3xl), 6cqi, var(--cinder-text-5xl))` by default. A `cqi` in your value resolves against the header's width.
- `--cinder-article-header-title-font-weight`: the weight, `var(--cinder-font-bold)` by default.
- `--cinder-article-header-title-letter-spacing`: the letter spacing, `var(--cinder-tracking-display)` by default.
- `--cinder-article-header-title-line-height`: the line height, `var(--cinder-leading-tight)` by default.
- `--cinder-article-header-title-max-inline-size`: the widest the title block (eyebrow, title and description) may be, `var(--cinder-content-width-prose)` by default, never wider than the header. The description keeps a reading width of its own, centered when the header is, and the byline and tags keep theirs.

A large size needs the width property too: at the default width a long word at display size breaks across lines.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"start"` \| `"center"` | no | `"center"` | Where the header's text sits. |
| `class` | `string` | no | — | Custom class merged with `.cinder-article-header`. |
| `date` | `string` | no | — | When the article was published, as an ISO date or date-time string. A value that does not parse draws nothing. |
| `description` | `string` | no | — | The standfirst: one or two sentences under the title that say what the article is about. |
| `eyebrow` | `string` | no | — | A category line above the title. |
| `headingLevel` | `1` \| `2` | no | `1` | The level of the title heading. A value other than 2 falls back to 1. |
| `locale` | `string` | no | — | The BCP 47 locale the date is written in. Defaults to the surrounding locale context, then `en-US`. |
| `readingTime` | `string` | no | — | How long the article takes to read, written by the caller, such as "8 min read". It is never computed. |
| `timeZone` | `string` | no | — | The IANA time zone the date is read in. Defaults to UTC for a date-only string, so the day never shifts, and to the viewer's zone otherwise. |
| `title` | `string` | yes | — | The article's title. |
| `author` | `(opaque)` | no | — | Who wrote the article. The author is plain text, never a link. Not expressible in JSON Schema; see the component types for the signature. |
| `image` | `(opaque)` | no | — | The cover picture, drawn at the full width of the header as a figure with an optional caption. Not expressible in JSON Schema; see the component types for the signature. |
| `tags` | `(opaque)` | no | — | The topics the article is filed under. A tag with an `href` is a link; the rest are plain badges. Not expressible in JSON Schema; see the component types for the signature. |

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
