<script lang="ts" module>
  export const title = 'Warning tone';
  export const description =
    'The warning tone for a problem the person can resolve, such as a conflicting change: amber instead of red, announced as a status. Add announce when the state replaces the content they came for and should interrupt like an alert.';
</script>

<script lang="ts">
  import { ErrorState } from '@lostgradient/cinder';
</script>

<ErrorState
  tone="warning"
  announce
  title="Someone else changed this workflow"
  description="Your edit was not saved because the workflow changed while you were editing."
  remediation="Read the workflow again, then make your change on the new revision."
  retryLabel="Reload workflow"
  onRetry={() => {}}
/>
