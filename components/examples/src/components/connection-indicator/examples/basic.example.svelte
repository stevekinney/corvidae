<script lang="ts" module>
  export const title = 'Basic connection indicator';
  export const description =
    'A live connection: a pulsing green dot and its word, with no pill around them.';
</script>

<script lang="ts">
  import { ConnectionIndicator } from '@lostgradient/cinder';
</script>

<ConnectionIndicator status="live" />
