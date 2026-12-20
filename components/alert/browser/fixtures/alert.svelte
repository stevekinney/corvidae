<script lang="ts">
  import { default as Alert } from '@lostgradient/alert/components/alert/index.ts';
  let dismissed = $state(false);
</script>

{#if !dismissed}
  <Alert variant="info" dismissible onDismiss={() => (dismissed = true)}>
    You have 3 unread notifications.
  </Alert>
{:else}
  <p class="note text-muted">Alert dismissed.</p>
{/if}

<style>
  .note {
    font-style: italic;
  }
</style>
