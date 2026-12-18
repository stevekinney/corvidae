# CallToAction

<!-- generated:a11y-record:required -->

`CallToAction` closes a marketing page, or a section of one, with a headline, a description and the action you want the reader to take.

## Usage

```svelte
<script lang="ts">
  import { Button, CallToAction, Link } from '@lostgradient/cinder';
</script>

<CallToAction
  title="Ready to ship on Friday?"
  description="Start a project in a minute. Every release ships behind a switch."
>
  {#snippet actions()}
    <Button variant="primary">Start a project</Button>
    <Link href="/sales">Talk to sales</Link>
  {/snippet}
  No credit card required.
</CallToAction>
```

The title is an `h2` by default and names the section; set `headingLevel` to `3` or `4` when the section sits deeper in the outline. Give it one primary `Button` and make the rest quieter: a secondary `Button` or a `Link`. Small print goes in the default snippet, under the actions.

`layout` decides where things go. `centered` (the default) centres the copy and the actions. `stacked` keeps everything at the inline start in one column. `justified` puts the title and description at the inline start and the actions at the inline end on one row once the section is 40rem wide, and stacks them below that. `split` puts the copy beside the `media` once the section is 48rem wide, and stacks them, copy first, below that.

`tone` sets the surface: `plain` draws none, `tint` a faint accent wash across the full width, and `panel` a rounded, bordered card on a faint accent tint, inset from the edges, with a soft accent glow. The glow is hidden from assistive technology and is not drawn when the person asks for more contrast or forces colours. The section's height comes from its content, never the viewport, and its layout answers to its own width through a container query.

The `actions` snippet takes anything that asks for something, so a short form such as `NewsletterSignup` fits there as well as buttons. A centred intro header for a whole page section belongs to `Section`; compose `Section` around a `CallToAction` rather than repeating one.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-call-to-action`. |
| `description` | `string` | no | — | One or two sentences under the title. |
| `headingLevel` | `2` \| `3` \| `4` | no | `2` | The title's heading level. |
| `layout` | `"stacked"` \| `"centered"` \| `"justified"` \| `"split"` | no | `"centered"` | How the copy, actions and media are arranged: `stacked`, `centered`, `justified` or `split`. |
| `title` | `string` | yes | — | The headline, a short ask. It names the section for assistive technology. |
| `tone` | `"plain"` \| `"tint"` \| `"panel"` | no | `"plain"` | The surface the section draws: `plain`, `tint` or `panel`. |
| `actions` | `(opaque)` | no | — | The calls to action: one primary Button, then quieter ones, or a short form. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | no | — | Small print under the actions, such as a line about pricing or privacy. Not expressible in JSON Schema; see the component types for the signature. |
| `media` | `(opaque)` | no | — | A screenshot or illustration, drawn beside the copy in the `split` layout and under it otherwise. Not expressible in JSON Schema; see the component types for the signature. |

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
