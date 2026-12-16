<script lang="ts" module>
  export const title = 'Task rows with wrapping labels';
  export const description =
    'Use the round task variant for a task list. Its control stays beside the first line when a label wraps, and adjacent rows retain separate touch targets.';
</script>

<script lang="ts">
  import { Checkbox, CheckboxGroup } from '@lostgradient/cinder';

  let archive = $state(false);
  let review = $state(true);
</script>

<CheckboxGroup label="Release checklist">
  <Checkbox
    id="archive-release"
    variant="task"
    label="Archive the release evidence after the deployment and support handoff are complete."
    bind:checked={archive}
  />
  <Checkbox
    id="review-release"
    variant="task"
    label="Review the customer-facing release notes before publishing."
    bind:checked={review}
  />
</CheckboxGroup>
