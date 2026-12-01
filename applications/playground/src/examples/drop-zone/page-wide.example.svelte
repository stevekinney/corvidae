<script lang="ts" module>
  export const title = 'Page-wide drop and paste';
  export const description =
    'Drag image files over the window to see the overlay, drop them anywhere, or paste a copied image. Only the images the accept filter allows reach onFiles.';
</script>

<script lang="ts">
  import { DropZone } from '@lostgradient/cinder';

  let names = $state<string[]>([]);

  function addFiles(files: File[]) {
    names = [...names, ...files.map((file) => file.name)];
  }
</script>

<DropZone accept="image/*" paste label="Drop images to attach" onFiles={addFiles} />

{#if names.length === 0}
  <p>Drop or paste an image anywhere on this page.</p>
{:else}
  <ul>
    {#each names as name (name)}
      <li>{name}</li>
    {/each}
  </ul>
{/if}
