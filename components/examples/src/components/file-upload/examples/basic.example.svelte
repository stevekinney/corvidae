<script lang="ts" module>
  export const title = 'Basic file upload';
  export const description =
    'A file picker with validation and a managed file list. Use DropZone for a page-wide drop and paste surface without a file-list workflow.';
</script>

<script lang="ts">
  import { FileUpload, type FileUploadEntry, FormField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-attachment`);

  let acceptedNames = $state<string[]>([]);
  let rejectedMessages = $state<string[]>([]);

  function handleFilesChange(entries: FileUploadEntry[]) {
    acceptedNames = entries.flatMap((entry) =>
      entry.rejectionReason === undefined && entry.file ? [entry.file.name] : [],
    );
    rejectedMessages = entries.flatMap((entry) =>
      entry.rejectionReason !== undefined && entry.error ? [entry.error] : [],
    );
  }
</script>

<!-- Compose with FormField so the file input has an associated <label>. -->
<!-- The constraint is said once, in the dropzone's own line, so no second hint repeats it. -->
<div style="max-inline-size: 36rem;">
  <FormField id={fieldId} label="Attachment">
    <FileUpload
      id={fieldId}
      accept="image/*,.pdf"
      multiple
      maxSize={5 * 1024 * 1024}
      description="Images or PDF, up to 5 MB each"
      onFilesChange={handleFilesChange}
    />
  </FormField>
</div>

{#if acceptedNames.length > 0}
  <p style="margin-top: 0.5rem; color: var(--cinder-status-success-text);">
    Accepted: {acceptedNames.join(', ')}
  </p>
{/if}

{#if rejectedMessages.length > 0}
  <p style="margin-top: 0.5rem; color: var(--cinder-status-danger-text);">
    {rejectedMessages.join('; ')}
  </p>
{/if}
