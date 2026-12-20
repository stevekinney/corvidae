<script lang="ts" module>
  export const title = 'Reversed mapping';
  export const description = 'Ordered source endpoints and their linear transfer.';
</script>

<script lang="ts">
  import { MappingRange } from '@lostgradient/cinder';
  let range = $state({ start: 1, end: 0 });
</script>

<MappingRange {...range} onValueChange={(next) => (range = next)} />
