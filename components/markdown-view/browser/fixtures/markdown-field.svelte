<script lang="ts">
  import { default as MarkdownField } from '@lostgradient/markdown-view/components/markdown-field/index.ts';

  let value = $state(
    'Ship the **weekly report** to the team.\n\n- Attach the PDF\n- Link the [dashboard](#dashboard)',
  );
  let narrowValue = $state('');
</script>

<MarkdownField
  id="release-notes"
  label="Release notes"
  description="Markdown is supported."
  rows={6}
  bind:value
/>

<!-- A container narrower than the Write and Preview control plus the toolbar, so the bar wraps. -->
<div id="example-mount-narrow" class="fixture-markdown-field-narrow">
  <MarkdownField id="narrow-notes" label="Narrow notes" rows={4} bind:value={narrowValue} />
</div>

<style>
  .fixture-markdown-field-narrow {
    inline-size: calc(var(--cinder-space-4) * 15);
  }
</style>
