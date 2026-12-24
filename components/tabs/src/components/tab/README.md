# Tab

Individual tab trigger within a tab list for switching between labelled content panels.

## Usage

`Tab` is a compose-only leaf of [`Tabs`](../tabs/README.md). The idiomatic API is `Tabs.Trigger`, reached through the parent namespace — see the [tabs README](../tabs/README.md#usage) for the composed snippet. The leaf is also a named export of `@lostgradient/cinder`.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class names merged with `.cinder-tab`. |
| `controls` | `string` | no | — | Optional non-empty `aria-controls` target for caller-owned panels. Empty or whitespace-only strings are treated as omitted. By default, Cinder points at the matching TabPanel id (`${baseId}-panel-${value}`). |
| `count` | `number` | no | — | A count of things in this tab that want attention, drawn as a small pill after the label. Zero, a negative number and `undefined` show nothing, so a healthy tab carries no chip. The count is part of the tab's accessible name, so it never depends on colour. |
| `countLabel` | `string` | no | — | The words that follow the count in the pill's accessible name: "needs attention" gives "1 needs attention", so the tab reads "Workers 1 needs attention". Without it the pill reads as the bare number. |
| `countTone` | `"neutral"` \| `"success"` \| `"warning"` \| `"danger"` \| `"info"` \| `"accent"` | no | — | Tone of the count pill. Defaults to `'warning'`, the amber of a count that needs attention. |
| `disabled` | `boolean` | no | `false` | Disables this single tab and removes it from keyboard activation. |
| `href` | `string` | no | — | Where this tab goes, for a `Tabs` with `links`. Without `links` the tab links to its own panel and takes no `href`. |
| `id` | `string` | no | — | Optional explicit id override; auto-generated otherwise for ARIA wiring. |
| `label` | `string` | no | — | The plain-text name this tab has in the narrow form's select. By default it is read from the tab's own text once it is on the page, without the count and trailing content; pass it when the label changes after the first render. |
| `value` | `string` | yes | — | Stable identifier used for tab selection; matches TabPanel in the default pattern. |
| `children` | `(opaque)` | yes | — | Tab label content. Not expressible in JSON Schema; see the component types for the signature. |
| `trailing` | `(opaque)` | no | — | Decorative content rendered inside an `aria-hidden` span (badges, kbd hints, counters). Do NOT use for interactive controls like close buttons — `aria-hidden` removes the content from the accessibility tree, making any interactive child unreachable by keyboard and invisible to screen readers. For a closeable tab, render a separate `<button>` immediately after the `<Tab>` in the DOM (as a sibling within the tab strip) and associate it with the tab via `aria-label="Close [tab name]"`. The close button must live outside the `<Tab>` element entirely. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
