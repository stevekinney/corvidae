<script lang="ts" module>
  export const title = 'Chat composer';
  export const description =
    'The chat composer under a short transcript, so the send, disabled and stop states of its action button can be compared across theme changes.';
</script>

<script lang="ts">
  import {
    Chat,
    appendAssistantMessage,
    appendUserMessage,
    createConversation,
  } from '@lostgradient/chat';
  import { onMount } from 'svelte';

  type FixtureProps = {
    /** Renders the stop state of the action button. */
    streaming?: boolean;
    /** Renders an empty composer and a composer holding a draft, one above the other. */
    drafts?: boolean;
  };

  let { streaming = false, drafts = false }: FixtureProps = $props();

  const conversation = appendAssistantMessage(
    appendUserMessage(
      createConversation({ id: 'composer-fixture' }),
      'Can you summarize this plan?',
    ),
    'The plan is ready to implement.',
  );

  let draftChat = $state<ReturnType<typeof Chat>>();

  // The fixture sweep refuses an interaction fixture while Chat's hidden quote popover and send
  // tooltip are unpositioned, so the draft is put in place here, once, instead of by an interaction
  // step. Chat's own setter holds it until the composer's editor is ready.
  onMount(() => {
    if (drafts) queueMicrotask(() => draftChat?.setComposerValue('Summarize the plan'));
  });
</script>

{#if drafts}
  <div class="chat-composer-fixture" data-testid="composer-empty">
    <Chat id="fixture-composer-empty-chat" {conversation} capabilities={{ attachments: false }} />
  </div>
  <div class="chat-composer-fixture" data-testid="composer-draft">
    <Chat
      bind:this={draftChat}
      id="fixture-composer-draft-chat"
      {conversation}
      capabilities={{ attachments: false }}
    />
  </div>
{:else}
  <div class="chat-composer-fixture">
    <Chat
      id="fixture-composer-chat"
      {conversation}
      {streaming}
      capabilities={{ attachments: false }}
    />
  </div>
{/if}

<style>
  .chat-composer-fixture {
    block-size: 18rem;
  }
</style>
