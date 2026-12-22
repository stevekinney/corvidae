<script lang="ts">
  /** Test-only fixture: MarkdownField inside a FormField that supplies the label, description and error. */
  import { FormField } from '@lostgradient/cinder';
  import MarkdownField from './markdown-field.svelte';

  let ownError: string | undefined = $state();

  export function setOwnError(next: string | undefined): void {
    ownError = next;
  }
</script>

<FormField id="body" label="Body" description="Markdown is supported." error="A body is required.">
  <MarkdownField id="body" value="Hello" error={ownError} />
</FormField>
