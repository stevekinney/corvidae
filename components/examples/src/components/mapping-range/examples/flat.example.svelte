<script lang="ts" module>
  export const title = 'Flat mapping';
  export const description = 'Ordered source endpoints and their linear transfer.';
</script>

<script lang="ts">
  import { MappingRange } from '@lostgradient/cinder';
  let range = $state({ start: 0.5, end: 0.5 });
</script>

<MappingRange {...range} onValueChange={(next) => (range = next)} />
