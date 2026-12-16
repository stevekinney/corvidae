<script lang="ts" module>
  export const title = 'An address with its copy control';
  export const description =
    'The address breaks after its slashes and colons when the place is narrow, and the copy control stays on its last line, never alone on a row.';
</script>

<script lang="ts">
  import { CopyableValue } from '@lostgradient/cinder';
</script>

<p style="max-inline-size: 16rem; margin: 0;">
  Deliveries go to
  <CopyableValue
    value="https://example.com/triggers/nightly-digest"
    label="Copy the address"
    copiedLabel="Address copied"
  />
</p>
