<script lang="ts" module>
  export const title = 'Page-wide drop and paste';
  export const description =
    'DropZone listens for drops and paste across the page. FileUpload adds a picker and can also manage a file list.';
</script>

<script lang="ts">
  import { DropZone, FileUpload } from '@lostgradient/cinder';

  type Entry = { id: number; text: string };

  const uid = $props.id();

  let nextEntryId = 0;
  let names = $state<Entry[]>([]);
  let problems = $state<Entry[]>([]);

  function createEntry(text: string): Entry {
    return { id: nextEntryId++, text };
  }

  function addFiles(files: File[]) {
    names = [...names, ...files.map((file) => createEntry(file.name))];
  }
</script>

<DropZone
  accept="image/*"
  paste
  label="Drop images to attach"
  onFilesAccepted={addFiles}
  onReject={(rejected) => (problems = rejected.map((entry) => createEntry(entry.message)))}
/>

<div class="page-wide-drop-target">
  <p>Drop or paste an image anywhere on this page.</p>
  <FileUpload
    id={`${uid}-images`}
    variant="button"
    accept="image/*"
    multiple
    browseLabel="Browse images"
    onFilesAccepted={addFiles}
  />
</div>

{#each problems as problem (problem.id)}
  <p role="alert">{problem.text}</p>
{/each}

{#if names.length > 0}
  <ul>
    {#each names as name (name.id)}
      <li>{name.text}</li>
    {/each}
  </ul>
{/if}

<style>
  .page-wide-drop-target {
    border: var(--cinder-border-width) dashed var(--cinder-border-control);
    border-radius: var(--cinder-radius-lg);
    padding: var(--cinder-space-4);
  }

  .page-wide-drop-target p {
    margin: 0 0 var(--cinder-space-3);
  }
</style>
