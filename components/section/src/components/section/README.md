# Section

<!-- generated:a11y-record:required -->

`Section` groups content under a heading with no box. It takes a heading, an optional description, an optional action aligned with the heading, and the content. Space, not a surface or a border, separates one section from the next. The content is a block, so its children never shrink inside a flex or scroll parent.

Levels 2 and 3 both use `--cinder-text-lg`, so a level 3 title sits above the base-size terms it heads. Levels 4 to 6 use the small size in muted text. Pick the heading level that follows the page outline without skipping a level.

A Section ends at its header when you omit the content or the children snippet renders nothing. With content, `--cinder-space-3` separates it from the header.

## Usage

```svelte
<script lang="ts">
  import { Button, Section } from '@lostgradient/cinder';
</script>

{#snippet actions()}
  <Button size="sm" variant="secondary">See all</Button>
{/snippet}

<Section title="Upcoming" description="Next seven days" {actions}>
  <p>Nothing scheduled.</p>
</Section>
```

### A section of a wide page

`size="large"` sets a 24px title, and 20px when the section is narrower than 30rem, as on a phone. It changes only that section's title: the description, the actions' own size, the space around the header and any section inside it stay as they are. Like `display`, it is sized by its own width and takes its parent's full width, so put sections that sit side by side each in a wrapper of its own.

```svelte
<script lang="ts">
  import { Section } from '@lostgradient/cinder';
</script>

<Section size="large" title="This week">
  <p>Nothing scheduled.</p>
</Section>
```

### A marketing section intro

On a marketing page, `size="display"` gives the header a large title sized by the section's own width and a larger description, and `align="center"` centres the header and stacks any actions under the description. `eyebrow` adds a short neutral line above the title, grouped with it in an `<hgroup>`. The content below is unchanged, so a centred intro can sit over a grid of `PricingCard`s or a list of questions.

```svelte
<script lang="ts">
  import { Section } from '@lostgradient/cinder';
</script>

<Section
  size="display"
  align="center"
  eyebrow="Pricing"
  title="A plan for every team"
  description="Start free and pay only when your team grows."
>
  <p>Plans go here.</p>
</Section>
```

### Sections side by side or in a gap

In a `Stack rhythm="page"`, a Section takes its step from the stack. The stack uses `--cinder-space-8` before a Section or a wrapper whose first child is a Section.

A section that directly follows another section takes a `--cinder-space-8` top margin, the space between sections in a page's flow. A flex or grid parent that spaces its sections with `gap` therefore gives each section a wrapper of its own: two adjacent sections in a gap container add that margin to the gap, so stacked sections sit twice as far apart and, side by side, the second one starts lower than the first.

```svelte
<script lang="ts">
  import { Section } from '@lostgradient/cinder';
</script>

<div class="bands">
  <div><Section title="Workflow activity"><p>No workflow activity yet.</p></Section></div>
  <div><Section title="Agent activity"><p>No agent activity yet.</p></Section></div>
</div>

<style>
  .bands {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--cinder-space-8);
  }
</style>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `align` | `"start"` \| `"center"` | no | `"start"` | Where the header sits. `center` centres the eyebrow, title, description and actions, and stacks the actions under the description. |
| `class` | `string` | no | — | Custom class merged with `.cinder-section`. |
| `description` | `string` | no | — | Supporting line under the heading, in muted text. |
| `eyebrow` | `string` | no | — | A short neutral line above the title, such as "Pricing" or "FAQ". It is grouped with the title in an `<hgroup>`. |
| `level` | `2` \| `3` \| `4` \| `5` \| `6` | no | `2` | Heading level of the title. Pick the level that fits the page outline. |
| `size` | `"default"` \| `"large"` \| `"display"` | no | `"default"` | The header's size. `large` sets a 24px title, 20px in a column narrower than 30rem. `display` sets a larger title sized by the section's width, for a marketing page's section intro. |
| `title` | `string` | yes | — | The section's heading text. |
| `actions` | `(opaque)` | no | — | Controls aligned with the heading, such as an "Add" or "See all" button. They never make the header taller than its title. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | no | — | The section's content. Children never shrink inside a flex or scroll parent. Not expressible in JSON Schema; see the component types for the signature. |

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
