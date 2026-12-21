<script lang="ts">
  /** Test-only fixture: MarkdownField inside a FormField that supplies the label, description and error. */
  import { FormField } from '@lostgradient/cinder';
  import MarkdownField from './markdown-field.svelte';
</script>

<FormField id="body" label="Body" description="Markdown is supported." error="A body is required.">
  <MarkdownField id="body" value="Hello" />
</FormField>
