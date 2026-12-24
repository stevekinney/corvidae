<!--
  DropZone and FileUpload taking folders (COR-3477). Each lists the paths it was given.
  `folder-drop.playwright.ts` drags and chooses a real folder onto them.
-->
<script lang="ts">
  import DropZone from '@lostgradient/drop-zone/components/drop-zone/drop-zone.svelte';
  import FileUpload from '@lostgradient/file-upload/components/file-upload/file-upload.svelte';

  let zonePaths = $state<string[]>([]);
  let uploadPaths = $state<string[]>([]);
</script>

<!-- One visible root: the DropZone overlay comes first in the DOM and is hidden until a drag. -->
<div>
  <DropZone
    foldersAllowed
    onFilesAccepted={() => {}}
    onFilesWithPaths={(files) => {
      zonePaths = files.map((item) => item.path);
    }}
  />
  <p data-testid="page-target">Drop on the page</p>
  <ul data-testid="zone-paths">
    {#each zonePaths as path (path)}
      <li>{path}</li>
    {/each}
  </ul>

  <FileUpload
    id="folder-upload"
    label="Skill files"
    foldersAllowed
    onFilesWithPaths={(files) => {
      uploadPaths = files.map((item) => item.path);
    }}
  />
  <ul data-testid="upload-paths">
    {#each uploadPaths as path (path)}
      <li>{path}</li>
    {/each}
  </ul>
</div>
