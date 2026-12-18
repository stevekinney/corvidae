<script lang="ts">
  import type { GuidanceApi } from '@lostgradient/foundation/_internal/guidance-context.ts';
  import GuidanceRegion from '@lostgradient/guidance-region/components/guidance-region/guidance-region.svelte';
  import GuidanceRegionProbe from '@lostgradient/guidance-region/components/guidance-region/guidance-region-probe.test.svelte';
  import ModalRegion from '@lostgradient/modal-region/components/modal-region/modal-region.svelte';

  let {
    onReady,
    storage,
  }: {
    onReady: (api: GuidanceApi) => void;
    storage?: import('@lostgradient/foundation/_internal/guidance-context.ts').GuidanceStorage;
  } = $props();
</script>

<ModalRegion>
  <GuidanceRegion
    claims={[{ id: 'upgrade', kind: 'modal', content: 'Upgrade now' }]}
    {...storage ? { storage } : {}}
  >
    <GuidanceRegionProbe {onReady} />
  </GuidanceRegion>
</ModalRegion>
