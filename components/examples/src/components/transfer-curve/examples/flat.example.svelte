<script lang="ts" module>
  export const title = 'Flat mapping';
  export const description = 'Ordered source endpoints and their linear transfer.';
</script>

<script lang="ts">
  import { TransferCurve } from '@lostgradient/cinder';
</script>

<TransferCurve start={0.5} end={0.5} minimum={0} maximum={1} />
