<script lang="ts" module>
  export const title = 'Pending while something is read';
  export const description =
    'A switch whose press has to wait, such as one whose consequence is still being looked up. It is busy and inert, shows a spinner in its thumb, and keeps focus; set pending back to false and it takes a press again.';
</script>

<script lang="ts">
  import { Toggle } from '@lostgradient/cinder';

  let checking = $state(true);
</script>

<Toggle
  id="plugin-enabled"
  label="Enabled"
  checked
  pending={checking}
  description={checking ? 'Checking what turning this off affects…' : 'Nothing else depends on it.'}
/>
