<script lang="ts">
  import { MarkdownField } from '@lostgradient/cinder';

  let value = $state(
    'Ship the **weekly report** to the team.\n\n- Attach the PDF\n- Link the [dashboard](#dashboard)',
  );
</script>

<MarkdownField
  id="release-notes"
  label="Release notes"
  description="Markdown is supported."
  rows={6}
  bind:value
/>
