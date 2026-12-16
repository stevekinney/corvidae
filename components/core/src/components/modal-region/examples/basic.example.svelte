<script lang="ts" module>
  export const title = 'Basic modal region';
  export const description = 'Mount application content inside the modal coordination region.';
</script>

<script lang="ts">
  import { Button, ModalRegion, useModal } from '@lostgradient/cinder';
</script>

<ModalRegion>
  {#snippet children()}
    {@const modal = useModal()}
    <Button
      onclick={() =>
        modal.confirm({
          title: 'Delete project',
          description: 'The project and its runs are removed for everyone on your team.',
          confirmLabel: 'Delete project',
          cancelLabel: 'Keep project',
        })}>Delete project…</Button
    >
  {/snippet}
</ModalRegion>
