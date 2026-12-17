# StackedSections

Pin a short run of full-width sections in turn as the reader scrolls: each new section slides up over the last, leaving a strip of every covered section visible, while the covered ones shrink back.

Sections pin against the nearest scroll container, so give the stack a container tall enough for one section at a time (or let it use the page), and keep each section shorter than that container so its end shows before the next one covers it. Keep it to five sections or fewer. By default the stack adds no space after itself, so a stack of short sections in a tall container can reach the end of its scroll before the last section pins. `runway` decides the ending: a length keeps the last section pinned for that much more scroll, and `runway="auto"` measures the scroll container and leaves just enough room for the last section to pin, so the scroll ends with the whole stack in view, at the cost of blank space after it (up to most of a viewport when the page itself scrolls).

Only the top `offset` of a covered section stays visible, so put the section's name there, on its first line. Each covered section's side edges step in by `inset` for every section that will stack above it; on a stack too deep for its width the step shrinks to fit, so every level stays distinct and the deepest section ends at 80% of its width. A section is marked `data-cinder-covered` once the next one pins over it, with or without scaling; style that attribute to dim covered sections.

## Usage

```svelte
<script lang="ts">
  import { StackedSections } from '@lostgradient/cinder';

  const chapters = [
    { title: 'Plan', body: 'Pick the work for the week.' },
    { title: 'Build', body: 'Ship one change at a time.' },
    { title: 'Review', body: 'Read every change before it lands.' },
  ];
</script>

<StackedSections items={chapters} label="How we work">
  {#snippet section(chapter)}
    <section>
      <h2>{chapter.title}</h2>
      <p>{chapter.body}</p>
    </section>
  {/snippet}
</StackedSections>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-stacked-sections`. |
| `gap` | `string` | no | — | Gap between sections before they stack (valid CSS length). |
| `inset` | `string` | no | — | How far each covered section's side edges step in per section stacked above it, as a `px` or `rem` length. |
| `label` | `string` | no | — | Accessible region label for the stack. |
| `offset` | `string` | no | — | How much of each covered section stays visible above the next one (valid CSS length). Put the section's name in that strip. |
| `runway` | `string` | no | `"0px"` | Scroll space after the last section. A CSS length keeps the last section pinned for that much longer. `"auto"` measures the scroll container and leaves just enough room for the last section to pin, so the stack always finishes stacking, at the cost of blank space after it. |
| `scaleCovered` | `boolean` | no | `true` | Shrinks each covered section toward its top edge while the next section rises over it. Turn it off for plain sticky stacking. Reduced motion always turns it off. |
| `top` | `string` | no | `"0px"` | Distance from the top of the scroll container at which sections pin (valid CSS length), such as the height of a fixed bar above them. |
| `getKey` | `(opaque)` | no | — | Returns a stable key for an item. Defaults to its index. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | Ordered items; each becomes one pinned section of the stack. Not expressible in JSON Schema; see the component types for the signature. |
| `section` | `(opaque)` | yes | — | Renders one section's content from its item and its place in the stack. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-stacked-sections-gap`
- `--cinder-stacked-sections-inset`
- `--cinder-stacked-sections-offset`
- `--cinder-stacked-sections-runway`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
