<script lang="ts" module>
  export const title = 'Blocked message bar on a waiting run';
  export const description =
    'A run waiting on a person, with no provider connected: the shared blocked row (a warning glyph, “Connect a model provider to send messages”, a Connect a provider link and a Cancel run button) sits under the question card. Both ways out stay inside the one row, so they never drift away from the words they belong to. There is no message text box.';
</script>

<script lang="ts">
  import { ChatInput } from '@lostgradient/chat';

  let cancelled = $state(false);
</script>

<div class="bar">
  <ChatInput
    id="composer-blocked-run"
    status={{
      kind: 'blocked',
      reason: 'Connect a model provider to send messages',
      action: { label: 'Cancel run', onclick: () => (cancelled = true) },
      link: { label: 'Connect a provider', href: '#connect' },
    }}
  />
  {#if cancelled}
    <p role="status">The run was cancelled.</p>
  {/if}
</div>

<style>
  .bar {
    max-inline-size: 48rem;
  }
</style>
