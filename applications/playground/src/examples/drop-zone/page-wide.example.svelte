<script lang="ts" module>
  export const title = 'Page-wide drop and paste';
  export const description =
    'Drag image files over the window to see the overlay, drop them anywhere, or paste a copied image. Only the images the accept filter allows reach onFiles, and onReject names the rest.';
</script>

<script lang="ts">
  import { DropZone } from '@lostgradient/cinder';

  type Entry = { id: number; text: string };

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
  onFiles={addFiles}
  onReject={(rejected) => (problems = rejected.map((entry) => createEntry(entry.message)))}
/>

{#each problems as problem (problem.id)}
  <p role="alert">{problem.text}</p>
{/each}

{#if names.length === 0}
  <p>Drop or paste an image anywhere on this page.</p>
{:else}
  <ul>
    {#each names as name (name.id)}
      <li>{name.text}</li>
    {/each}
  </ul>
{/if}
