<script lang="ts" module>
  export const title = 'Basic inline confirmation';
  export const description =
    'Confirm a destructive action without leaving the current flow. A quiet X, named by cancelLabel (default "Cancel") rather than visible text, dismisses the strip; the confirm action keeps the trailing edge.';
</script>

<script lang="ts">
  import { InlineConfirm } from '@lostgradient/cinder';
</script>

<InlineConfirm prompt="Remove this workspace?" confirmLabel="Remove workspace" open destructive />
