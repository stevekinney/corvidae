# PersonCard

<!-- generated:a11y-record:required -->

`PersonCard` presents one team member: a large avatar or a portrait photo, their name as a heading, a role, a short bio and icon-only profile links.

## Usage

```svelte
<script lang="ts">
  import { PersonCard } from '@lostgradient/cinder';
</script>

<PersonCard name="Ada Quill" role="Founder" bio="Writes the compiler and the release notes." />
```

The name is the card's heading, at `headingLevel` (default 3, typed 2 to 6). `media="avatar"` draws a large circular Avatar, and `media="portrait"` draws a rectangular photo at a fixed 4 / 5 ratio. With no `avatarSrc` both show the person's initials, and a photo that fails to load falls back to them. The picture is decorative, because the heading already names the person.

`layout="stacked"` puts the picture above the text; `layout="horizontal"` puts it beside the text and stacks again once the card is narrower than about 20rem. `align` sets a stacked card's alignment. Omitted, a stacked avatar card centres and every other card starts; a horizontal card always starts.

`links` takes the same shape as a Footer's social links: an `id`, a `label` that names the link, an `href` and an `icon` component such as one from `@lucide/svelte`. The card is one `article`, so wrap cards in a list or a `Grid` yourself, and put them under a `Section`, setting `headingLevel` one deeper than the Section's.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"center"` \| `"start"` | no | — | How a stacked card aligns its picture and text. Omitted, a stacked avatar card centres and every other card starts. A horizontal card always starts. |
| `avatarSrc` | `string` | no | — | A photo URL, used by both `media` modes. Without it, the person's initials stand in. |
| `bio` | `string` | no | — | A short biography. |
| `class` | `string` | no | — | Custom class merged with `.cinder-person-card`. |
| `layout` | `"stacked"` \| `"horizontal"` | no | `"stacked"` | `stacked` puts the picture above the text; `horizontal` puts it beside the text, and stacks again when the card is narrower than about 20rem. |
| `media` | `"avatar"` \| `"portrait"` | no | `"avatar"` | `avatar` draws a large circular avatar; `portrait` draws a rectangular photo at a fixed 4 / 5 ratio. |
| `name` | `string` | yes | — | The person's name. It is the card's heading and the source of the initials. |
| `role` | `string` | no | — | Their role, such as "Staff engineer". |
| `headingLevel` | `(opaque)` | no | — | The heading level of the name. Pick the level under the section's own title. Not expressible in JSON Schema; see the component types for the signature. |
| `links` | `(opaque)` | no | — | Icon-only links to the person's profiles, each named by its `label`. A repeated id is dropped. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
