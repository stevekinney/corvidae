<script lang="ts">
  import { default as DropZone } from '@lostgradient/drop-zone/components/drop-zone/index.ts';
  import { onMount, tick } from 'svelte';

  // The overlay only shows while a file is dragged over the window, so the fixture starts a real
  // drag: a `dragenter` that carries a `File`, dispatched on the window once the component's
  // listeners are attached. No test-only prop opens the overlay.
  onMount(async () => {
    await tick();
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
    window.dispatchEvent(
      new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer }),
    );
  });
</script>

<DropZone id="drop-zone-overlay" accept="image/*" onFilesAccepted={() => {}} onReject={() => {}} />

<!-- FileUpload's own drag-active dropzone, for the overlay's label to match. -->
<div class="cinder-file-upload__dropzone" data-drag-active data-testid="file-upload-reference">
  Drag-active FileUpload
</div>
