<script lang="ts" module>
  export const title = 'A block that starts a checkout';
  export const description = 'A panel where a paid feature would be, with a form that posts.';
</script>

<script lang="ts">
  import { UpgradePrompt } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 24rem;">
  <UpgradePrompt
    title="Exports are a Pro feature"
    reason="Download every record as a spreadsheet, on a schedule or whenever you like."
    planName="Pro"
    price="$29 / month"
    formAction={{ action: '/checkout', fields: { plan: 'pro' } }}
  />
</div>
