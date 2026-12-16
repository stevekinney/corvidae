<script lang="ts" module>
  export const title = 'One focal value with a caveat';
  export const description =
    'The value is display-size text in the accent colour. A plain note such as how fresh it is sits directly under it in muted text; a real caution would keep the default warning tone.';
</script>

<script lang="ts">
  import { Spotlight } from '@lostgradient/cinder';
</script>

<Spotlight value="Ends in 45 min" caveatTone="neutral">
  {#snippet caveat()}Updated 12 min ago{/snippet}
</Spotlight>
