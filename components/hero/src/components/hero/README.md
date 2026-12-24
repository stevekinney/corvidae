# Hero

<!-- generated:a11y-record:required -->

`Hero` opens a marketing page: an optional announcement, a display title, a description, calls to action and media.

## Usage

```svelte
<script lang="ts">
  import { BadgeGroup, Button, Hero, Link } from '@lostgradient/cinder';
</script>

<Hero
  tone="glow"
  title="Deploys you can take back"
  description="Every release ships behind a switch, so a bad one is one click from gone."
>
  {#snippet announcement()}
    <BadgeGroup badge="New" message="Rollbacks now take under a second" href="/changelog" />
  {/snippet}
  {#snippet actions()}
    <Button variant="primary">Start a project</Button>
    <Link href="/docs">Read the guide</Link>
  {/snippet}
</Hero>
```

The title is an `h1` by default and names the section; set `headingLevel={2}` when the hero sits under another heading. Give it one primary `Button` and make the rest quieter: a secondary `Button` or a `Link`.

`layout` decides where the media goes. `centered` (the default) centres the copy and puts the media beneath it. `split` puts the copy and the media side by side once the hero is 56rem wide, with the media at the inline end, or the start with `mediaPlacement="start"`, and stacks them, copy first, below that. `backdrop` fills the hero with the media behind a scrim in the page's own colour, so the copy keeps its usual contrast; a backdrop image is usually decorative, so give it `alt=""`.

```svelte
<script lang="ts">
  import { Button, Hero } from '@lostgradient/cinder';
</script>

<Hero
  layout="split"
  mediaFrame="framed"
  title="See every deploy at once"
  description="One screen for what shipped, where it went and who can undo it."
>
  {#snippet actions()}
    <Button variant="primary">Start a project</Button>
  {/snippet}
  {#snippet media()}
    <img src="/screenshots/deploys.png" alt="The deploys screen, listing six recent releases" />
  {/snippet}
</Hero>
```

`mediaFrame="framed"` sets the media in a padded, bordered tray, as for an application screenshot. Anything can go in `media`: an `Image`, a `video`, a `CodeBlock`, or a phone-sized screenshot.

`tone` sets the surface: `plain` draws none, `tint` a faint accent wash, and `glow` two soft accent glows at opposite corners. The glow is hidden from assistive technology and is not drawn when the person asks for more contrast or forces colours; in those modes a backdrop's scrim becomes opaque. The hero's height comes from its content, never the viewport, and its layout answers to its own width through a container query.

Content after the actions, such as small print or a row of customer logos, goes in the default snippet. Page navigation is not part of the hero: put a `NavigationBar` above it.

## Title settings

Set these CSS custom properties on the hero, or on an ancestor, to change the title. Unset, the title looks as it always has, except that a word too long for the hero wraps instead of running out of it.

- `--cinder-hero-title-font-family`: the font, `inherit` by default, so the hero's sans font. Only the title reads it.
- `--cinder-hero-title-font-size`: the size, `clamp(var(--cinder-text-4xl), 7cqi, 3.75rem)` by default. A `cqi` in your value resolves against the hero's width.
- `--cinder-hero-title-font-weight`: the weight, `var(--cinder-font-bold)` by default.
- `--cinder-hero-title-letter-spacing`: the letter spacing, `var(--cinder-tracking-display)` by default.
- `--cinder-hero-title-line-height`: the line height, `var(--cinder-leading-tight)` by default.
- `--cinder-hero-title-max-inline-size`: the widest the copy may be in the `centered` and `backdrop` layouts, `var(--cinder-content-width-prose)` by default. Despite its name it caps the whole centered copy block, because that block is what limits the title. The description keeps its own reading width, and `split` ignores it.

A large size needs the width property too: at the default width a long word at display size breaks across lines.

```svelte
<script lang="ts">
  import { Hero } from '@lostgradient/cinder';
</script>

<Hero
  title="Engineering that ships"
  style="--cinder-hero-title-font-size: clamp(2.125rem, calc(-0.244rem + 9.714cqi), 8.5rem); --cinder-hero-title-max-inline-size: 100%;"
/>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-hero`. |
| `description` | `string` | no | — | One or two sentences under the title. |
| `headingLevel` | `1` \| `2` | no | `1` | The title's heading level. |
| `layout` | `"centered"` \| `"split"` \| `"backdrop"` | no | `"centered"` | Where the media goes: `centered`, `split`, or `backdrop`. |
| `mediaFrame` | `"none"` \| `"framed"` | no | `"none"` | `framed` sets the media in a padded, bordered tray, as for an application screenshot. The `backdrop` layout ignores it. |
| `mediaPlacement` | `"end"` \| `"start"` | no | `"end"` | Which side of a `split` hero holds the media once the two sit side by side. The other layouts ignore it. |
| `title` | `string` | yes | — | The display headline. It names the section for assistive technology. |
| `tone` | `"plain"` \| `"tint"` \| `"glow"` | no | `"plain"` | The surface the hero draws: `plain`, `tint`, or `glow`. |
| `actions` | `(opaque)` | no | — | The calls to action under the description: one primary Button, then quieter ones. Not expressible in JSON Schema; see the component types for the signature. |
| `announcement` | `(opaque)` | no | — | A short line above the title in a rounded pill, such as a release note and its link. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | no | — | Content after the actions, such as a line of small print or a row of customer logos. Not expressible in JSON Schema; see the component types for the signature. |
| `media` | `(opaque)` | no | — | A screenshot, photo, video, or code sample. In the `backdrop` layout it fills the hero. Not expressible in JSON Schema; see the component types for the signature. |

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
