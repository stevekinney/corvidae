<script lang="ts">
  import { Button, Combobox, Modal, ModalRegion, useModal } from '@lostgradient/cinder';

  const showCombobox = new URLSearchParams(globalThis.location.search).has('comboboxInside');
  let open = $state(false);
  const attributes = [
    { value: 'duration', label: 'Duration' },
    { value: 'namespace', label: 'Namespace' },
    { value: 'status', label: 'Status' },
  ];
</script>

<ModalRegion>
  {#snippet children()}
    {@const modal = useModal()}
    <Button onclick={() => modal.confirm({ title: 'Confirm action' })}>Open confirmation</Button>
  {/snippet}
</ModalRegion>

{#if showCombobox}
  <Button label="Open filter modal" onclick={() => (open = true)} />
  <Modal bind:open title="Filter executions">
    <Combobox id="modal-attribute" label="Attribute" options={attributes} sheetBelow={false} />
  </Modal>
{/if}
