<script lang="ts" module>
  export const title = 'A single row';
  export const description = 'One line with a link, for inside a list or a settings panel.';
</script>

<script lang="ts">
  import { UpgradePrompt } from '@lostgradient/cinder';
</script>

<UpgradePrompt
  layout="row"
  title="Audit log"
  reason="See who changed what."
  planName="Team"
  price="$49 / month"
  href="/pricing"
/>
