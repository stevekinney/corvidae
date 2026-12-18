# ContactMethods

<!-- generated:a11y-record:required -->

`ContactMethods` lists the ways to reach a team, each with an icon tile, a title, a line of detail and an address or number.

## Usage

```svelte
<script lang="ts">
  import Mail from '@lucide/svelte/icons/mail';
  import Phone from '@lucide/svelte/icons/phone';
  import { ContactMethods } from '@lostgradient/cinder';

  const items = [
    {
      id: 'email',
      icon: Mail,
      title: 'Email',
      value: 'hello@example.com',
      href: 'mailto:hello@example.com',
    },
    {
      id: 'phone',
      icon: Phone,
      title: 'Phone',
      value: '+1 (555) 555-0100',
      href: 'tel:+15555550100',
    },
  ];
</script>

<ContactMethods layout="grid" {items} />
```

Each method is an item of a list with its title as a heading at `headingLevel` (default 3, typed 2 to 6). An item's `icon` is a component, such as one from `@lucide/svelte`, passed directly the way Footer takes its social icons; it is decorative and hidden from assistive technology. With an `href`, such as `mailto:` or `tel:`, the `value` is a link; without one it is plain text, such as an office address or the hours of a chat.

The default `list` layout stacks the methods in one column, for a sidebar or beside a form. The `grid` layout sets them in as many columns as the container has room for, from its own width, and a row of one to three methods stretches to the container's inline end. A repeated id keeps only the first item, and with no items nothing is drawn.

The section's title belongs to `Section`: wrap the methods in a display `Section` with an eyebrow, and set `headingLevel` one deeper than the Section's.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-contact-methods`. |
| `layout` | `"list"` \| `"grid"` | no | `"list"` | `list` stacks the methods in one column. `grid` sets them in as many columns as the container has room for, and a short row stretches to fill it. |
| `headingLevel` | `(opaque)` | no | — | The heading level of each method's title. Pick the level under the section's own title. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | The ways to get in touch, in reading order. With none, nothing is drawn. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
