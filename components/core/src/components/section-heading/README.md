# SectionHeading

Styled heading element that visually separates and titles a content section.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { SectionHeading } from '@lostgradient/cinder';
</script>

<SectionHeading
  title="Project overview"
  description="Track the current milestone, recent activity, and next steps."
>
  {#snippet actions()}
    <Button size="sm" variant="secondary" label="Share" />
  {/snippet}
</SectionHeading>
```

## Badge

`badge` shows a short status, such as a seat count, as a neutral small Badge right after the title. It describes the section, so keep it to a few words. It is rendered inside the heading element, which makes it part of the heading's accessible name (the heading above reads "Seats 10/20 seats") and keeps it when someone navigates by headings. An empty or whitespace-only string renders nothing, and without a badge the heading is exactly as it was. A long title wraps the badge onto its own line, and the badge is smaller than the title's line at every level, so it never makes the heading taller.

```svelte
<script lang="ts">
  import { SectionHeading } from '@lostgradient/cinder';
</script>

<SectionHeading level={3} title="Seats" badge="10/20 seats" />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `badge` | `string` | no | — | Short status text shown as a neutral Badge right after the title, such as "10/20 seats". It describes the section, so keep it to a few words. It renders inside the heading element and is read together with the title as part of the heading text ("Seats 10/20 seats"). Empty or whitespace-only text renders nothing. |
| `class` | `string` | no | — | Additional class names merged onto the root `<div>`. |
| `description` | `string` | no | — | Optional supporting description. Supplementary body text, not a heading subtitle — rendered after the heading but outside `<hgroup>`. |
| `level` | `1` \| `2` \| `3` \| `4` | no | — | Heading level for the title element. Defaults to `2`. The correct level relative to the surrounding document outline is the consumer's responsibility. Level `1` is the page's own title and is set at the page-title size, as a PageHeader's is. |
| `title` | `string` | yes | — | Section title text. Rendered inside the dynamic heading element. |
| `actions` | `(opaque)` | no | — | Optional trailing actions (buttons, menus). Rendered on the same row as the title at wide viewports. Not expressible in JSON Schema; see the component types for the signature. |
| `label` | `(opaque)` | no | — | Optional small sentence-case "eyebrow" label. When present, the label is rendered as a `<p>` inside an `<hgroup>` that also contains the heading. The `<hgroup>` content model only permits `<p>` elements plus one heading element, so the snippet **must render phrasing content only** — plain text, `<span>`, `<strong>`, `<em>`, `<a>`, icons, etc. Do not render block elements (`<div>`, `<nav>`, `<button>` wrappers, additional headings) into this snippet; doing so produces invalid HTML inside `<hgroup>`. Not expressible in JSON Schema; see the component types for the signature. |
| `tabs` | `(opaque)` | no | — | Optional tablist. When both `actions` and `tabs` are present, `tabs` sits on a second row inside the shared root container. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
