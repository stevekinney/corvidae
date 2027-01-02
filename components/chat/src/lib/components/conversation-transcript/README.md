# ConversationTranscript

Render a bounded child conversation inside its parent turn without adding another composer or full Chat layout. Set `live` while the child is running; omit it for historical content.

## Usage

```svelte
<script lang="ts">
  import { ConversationTranscript } from '@lostgradient/chat';
</script>

<ConversationTranscript conversation={childConversation} live={childSessionRunning} />
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `heading` | `string` | no | — | A short visible title above the transcript that names it as a sub-session, such as the name of the agent or task it belongs to. Omit it and only the left rule marks the nesting. |
| `label` | `string` | no | — | Optional label for the nested transcript landmark. |
| `live` | `boolean` | no | — | Keeps the child transcript visually active while its owner is running. |
| `conversation` | `(opaque)` | yes | — | A prop whose shape is not captured by the JSON schema; see the component types for the exact signature. |
| `row` | `(opaque)` | no | — | Render a custom row while retaining the child transcript shell. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-chat-font-size`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
