<script lang="ts" module>
  export const title = 'A long tag';
  export const description =
    'A tag longer than its row wraps inside its chip instead of overflowing the field, and the remove button stays reachable.';
</script>

<script lang="ts">
  import { FormField, TagInput } from '@lostgradient/cinder';

  let topics = $state<string[]>([
    'Roadmap',
    'quarterly-planning-and-prioritisation-review-for-the-platform-and-infrastructure-teams-2027',
  ]);
</script>

<div style="max-inline-size: 28rem;">
  <FormField id="long-tag-input" label="Topics" description="Press Enter to add a topic.">
    <TagInput
      value={topics}
      placeholder="Add a topic…"
      onValueChange={(nextTopics) => {
        topics = nextTopics;
      }}
    />
  </FormField>
</div>
