<script lang="ts" module>
  export const title = 'Two-press irreversible action';
  export const description =
    'Require an explicit second press without adding a competing Cancel action.';
</script>

<script lang="ts">
  import { InlineConfirm } from '@lostgradient/cinder';
</script>

<InlineConfirm
  presentation="two-press"
  confirmLabel="Refund $42.00"
  armedLabel="Press again to refund $42.00"
  armedHint="Reverts in 3 seconds."
  requestKey="refund-42"
/>
