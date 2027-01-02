<script lang="ts" module>
  import type { ConversationTranscriptProps } from './conversation-transcript.types.ts';
  export type { ConversationTranscriptProps };
</script>

<script lang="ts">
  import { getMessages, pairToolCallsWithResults } from '../chat/utilities/index.ts';
  import ChatMessage from '../chat/message/chat-message.svelte';
  import './conversation-transcript.css';

  let {
    conversation,
    live = false,
    label = 'Nested session transcript',
    heading,
    row,
  }: ConversationTranscriptProps = $props();
  const messages = $derived(getMessages(conversation));
  const instanceId = $props.id();
  const toolCallPairs = $derived(pairToolCallsWithResults(messages));
  const toolCallPairsByCall = $derived(
    new Map(toolCallPairs.map((pair) => [pair.call, pair] as const)),
  );
  const pairedToolResults = $derived(
    new Set(toolCallPairs.flatMap((pair) => (pair.result ? [pair.result] : []))),
  );
</script>

<section class={['conversation-transcript', { 'conversation-transcript-live': live }]}>
  {#if heading}
    <p class="conversation-transcript-heading">{heading}</p>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (the labelled transcript log must be keyboard-scrollable) -->
  <div
    class="conversation-transcript-viewport"
    role="log"
    tabindex="0"
    aria-label={label}
    aria-live={live ? 'polite' : 'off'}
  >
    {#each messages as message (`${instanceId}:${message.id}`)}
      {#if row}
        {@render row(message)}
      {:else if message.role !== 'tool-result' || !message.toolResult || !pairedToolResults.has(message.toolResult)}
        {const toolCallPair = $derived(
          message.toolCall ? toolCallPairsByCall.get(message.toolCall) : undefined,
        )}
        <ChatMessage
          {message}
          id={`${instanceId}-${message.id}`}
          idPrefix={`${instanceId}-${message.id}`}
          toolCallPairs={toolCallPair ? [toolCallPair] : []}
          showDefaultActions={false}
        />
      {/if}
    {/each}
  </div>
</section>
