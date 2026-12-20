<script lang="ts">
  import { Button, Callout, ConfirmDialog, Section, Stack, Text } from '@lostgradient/cinder';

  const showOverlayControls = new URLSearchParams(globalThis.location.search).has(
    'overlayControls',
  );
  let ordinaryDialogOpen = $state(false);
  let pageDialogOpen = $state(false);
</script>

<Stack rhythm="page" data-testid="page-rhythm">
  <Callout variant="info" title="Maintenance scheduled">
    Project settings will be read-only during Sunday's maintenance window.
  </Callout>
  <dialog aria-label="Maintenance details">
    <Text>Maintenance begins at 02:00 UTC.</Text>
  </dialog>
  <Text>Review the current project settings before maintenance begins.</Text>
  <Section title="Access">
    <Text>Project members can view runs and reports.</Text>
  </Section>
  <Section title="Notifications">
    <Text>Run failures are sent to project owners.</Text>
  </Section>
  <div>
    <Section title="Retention">
      <Text>Run history is available for 30 days.</Text>
    </Section>
  </div>
</Stack>

{#if showOverlayControls}
  <Button label="Open ordinary dialog" onclick={() => (ordinaryDialogOpen = true)} />
  <Button label="Open page-rhythm dialog" onclick={() => (pageDialogOpen = true)} />
  <Stack data-testid="ordinary-overlay-control">
    <ConfirmDialog
      bind:open={ordinaryDialogOpen}
      title="Confirm change"
      description="Continue with this change?"
      confirmLabel="Confirm"
      onConfirm={() => (ordinaryDialogOpen = false)}
    />
  </Stack>
  <Stack rhythm="page" data-testid="page-overlay-control">
    <dialog aria-label="Closed overlay">Closed overlay</dialog>
    <Text data-testid="first-flow-block">First page block</Text>
    <ConfirmDialog
      bind:open={pageDialogOpen}
      title="Confirm change"
      description="Continue with this change?"
      confirmLabel="Confirm"
      onConfirm={() => (pageDialogOpen = false)}
    />
    <Text data-testid="second-flow-block">Second page block</Text>
  </Stack>
{/if}
