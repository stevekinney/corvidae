<script lang="ts" module>
  export const title = 'Reversed mapping';
  export const description = 'Ordered source endpoints and their linear transfer.';
</script>

<script lang="ts">
  import { TransferCurve } from '@lostgradient/cinder';
</script>

<TransferCurve start={1} end={0} minimum={0} maximum={1} />
