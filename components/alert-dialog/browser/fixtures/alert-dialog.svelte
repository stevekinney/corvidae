<script lang="ts">
  import { default as AlertDialog } from '@lostgradient/alert-dialog/components/alert-dialog/index.ts';
  import { default as Button } from '@lostgradient/button/components/button/index.ts';

  let open = $state(false);
  let destructiveOpen = $state(false);
  let lastAction = $state('');
  // Opt-in by query, so the default fixture and its baselines stay as they are (COR-3353).
  const showDestructive = new URLSearchParams(globalThis.location.search).has('destructive');
</script>

<Button onclick={() => (open = true)}>Open alert dialog</Button>

<AlertDialog
  bind:open
  title="Session requires attention"
  description="Review this message before continuing. Escape and backdrop clicks intentionally keep the dialog open."
  acknowledgeLabel="I understand"
  onAcknowledge={() => {}}
/>

{#if showDestructive}
  <Button variant="danger" onclick={() => (destructiveOpen = true)}>Delete project</Button>
  <p data-testid="alert-last-action">{lastAction}</p>
{/if}

<AlertDialog
  bind:open={destructiveOpen}
  title="Delete project?"
  description="This permanently removes the project."
  destructive
  acknowledgeLabel="Delete"
  cancelLabel="Keep"
  onAcknowledge={() => (lastAction = 'deleted')}
  onCancel={() => (lastAction = 'kept')}
/>
