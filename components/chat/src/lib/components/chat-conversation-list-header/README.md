# ChatConversationListHeader

Header of the conversation list beside an open Chat: the title with the host's action, a search field and status segments with counts.

## Usage

```svelte
<script lang="ts">
  import { ChatConversationListHeader } from '@lostgradient/chat';

  let search = $state('');
</script>

<ChatConversationListHeader title="Chats" headingLevel={1} bind:search />
```

The host owns what the search and the segments narrow. Pair it with `ChatConversationList` in its `stacked` presentation for the rows.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class name merged with `.cinder-chat-conversation-list-header`. |
| `headingLevel` | `1` \| `2` \| `3` | no | — | The heading level of the title. Default `2`. |
| `search` | `string` | no | — | What is typed in the search field. Bindable. |
| `searchLabel` | `string` | no | — | The search field's accessible name. Default `Search conversations`. |
| `searchPlaceholder` | `string` | no | — | The search field's placeholder. Default `Search`. |
| `searchVisible` | `boolean` | no | — | Whether the search field (and the segments under it) are drawn. Default `true`. |
| `segment` | `string` | no | — | The chosen segment's value. Default the first segment. |
| `segmentsLabel` | `string` | no | — | The segments' accessible name. Default `Status`. |
| `segmentsVisible` | `boolean` | no | — | Whether the segments are drawn, when `segments` is given. Default `true`. |
| `title` | `string` | yes | — | The list's title, such as `Chats`. |
| `titleWidth` | `number` | no | — | The measured inline size of the title row, for a host that decides what fits. Bindable. |
| `actions` | `(opaque)` | no | — | The host's action at the inline end of the title, such as a labelled New chat button. Not expressible in JSON Schema; see the component types for the signature. |
| `before` | `(opaque)` | no | — | Drawn above the title, such as the way back out of a view. Not expressible in JSON Schema; see the component types for the signature. |
| `onSegmentChange` | `(opaque)` | no | — | Called with the value of the segment the person chose. Not expressible in JSON Schema; see the component types for the signature. |
| `segments` | `(opaque)` | no | — | The status segments, each with an optional count (`pending` draws a placeholder while it is read). Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
