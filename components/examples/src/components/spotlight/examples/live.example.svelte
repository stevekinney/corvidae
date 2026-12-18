<script lang="ts" module>
  export const title = 'Liveness as a status dot';
  export const description =
    'Liveness is a status dot and word above the value, so the value itself stays neutral. Like every Spotlight, it still ends with a caption under the value that says what it counts and how fresh it is.';
</script>

<script lang="ts">
  import { Spotlight } from '@lostgradient/cinder';
</script>

<Spotlight value="2 need you" status="online" statusLabel="Live" caveatTone="neutral">
  {#snippet caveat()}Reviews waiting on you, updated just now{/snippet}
</Spotlight>
