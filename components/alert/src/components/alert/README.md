# Alert

A status message that communicates contextual feedback and can optionally be dismissed.

## Usage

```svelte
<script lang="ts">
  import { Alert } from '@lostgradient/cinder';
</script>

<Alert variant="success">Saved successfully.</Alert>
```

## Keep controls out of an alert

An alert states a result or a condition and carries at most the buttons that act on it (`actions`). Do not wrap a form control or an inline choice, such as a [`SegmentedControl`](../../../../segmented-control/src/components/segmented-control/README.md), in a tinted alert: the tint reads as a warning about the control, the control stretches to fill a box it was not drawn for, and its own colours clash with the status colour. Put the control in the page flow with a plain label, such as a [`FormField`](../../../../form-field/src/components/form-field/README.md) or a heading and the control beneath it, and keep the alert for a message about it.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-alert`. |
| `dismissible` | `boolean` | no | `false` | Allow the alert to be dismissed. |
| `heading` | `string` | no | — | A bold first line in the status colour. With a heading, the alert draws its variant's glyph when no `icon` is given, and its body reads in the default text colour. |
| `variant` | `"info"` \| `"success"` \| `"neutral"` \| `"warning"` \| `"danger"` \| `"error"` | no | `"info"` | Visual severity variant. `danger` is the canonical failure-severity spelling, consistent with banner and callout. `error` remains accepted as a deprecated alias. |
| `actions` | `(opaque)` | no | — | Buttons or links that act on the message, such as "Export again" after a failed export. They sit at the alert's trailing edge beside the message, and drop under it where the alert is too narrow for both. Give them the secondary or ghost variant: an alert states a problem, and the page's one primary action stays elsewhere. Not expressible in JSON Schema; see the component types for the signature. |
| `children` | `(opaque)` | yes | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `icon` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `onDismiss` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-alert-info`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

<!-- generated:subcomponents:end -->
