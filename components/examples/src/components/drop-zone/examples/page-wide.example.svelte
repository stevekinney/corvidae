<script lang="ts" module>
  export const title = 'Page-wide drop and paste';
  export const description =
    'Drag image files over the window to see the overlay, drop them anywhere, or paste a copied image. Dragging needs a pointer, so a Browse button beside the zone picks files by keyboard. Only the images the accept filter allows reach onFilesAccepted, and onReject names the rest.';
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

<FileUpload
  id={`${uid}-images`}
  variant="button"
  accept="image/*"
  multiple
  browseLabel="Browse images"
  summary="Or drop or paste an image anywhere on this page."
  onFilesAccepted={addFiles}
/>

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
