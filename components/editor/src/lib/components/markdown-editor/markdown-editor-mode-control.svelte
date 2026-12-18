<script lang="ts">
  /**
   * MarkdownEditor's single built-in mode control. It reports the user's
   * choice and never writes the mode itself, so an invalid parent `mode` is
   * never written back.
   */
  import { FileCode, FileText, Pencil, Segment, SegmentedControl } from '@lostgradient/cinder';
  import type { EditorMode } from './markdown-editor.types.ts';

  let {
    id,
    label,
    mode,
    onSelect,
  }: {
    id: string;
    label: string;
    mode: EditorMode;
    onSelect: (mode: EditorMode) => void;
  } = $props();
</script>

<!-- Each segment carries its word: three look-alike glyphs do not say which is Rich, Raw or
     Preview. In a narrow editor only the chosen segment keeps its word, so the strip still says
     where the reader is without crowding the formatting toolbar. -->
<SegmentedControl
  {id}
  selectionMode="single"
  size="sm"
  value={mode}
  {label}
  labelVisible={false}
  onValueChange={(next) => onSelect(next as EditorMode)}
>
  <Segment value="wysiwyg" aria-label="Rich editor"
    ><Pencil class="cinder-icon-xs" aria-hidden="true" /><span class="mode-label">Rich</span
    ></Segment
  >
  <Segment value="source" aria-label="Raw Markdown"
    ><FileCode class="cinder-icon-xs" aria-hidden="true" /><span class="mode-label">Raw</span
    ></Segment
  >
  <Segment value="preview" aria-label="Preview"
    ><FileText class="cinder-icon-xs" aria-hidden="true" /><span class="mode-label">Preview</span
    ></Segment
  >
</SegmentedControl>

<style>
  .mode-label {
    white-space: nowrap;
  }

  @container cinder-markdown-editor (max-width: 42rem) {
    .mode-label {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      border: 0;
    }

    :global([data-cinder-selected]) .mode-label {
      position: static;
      inline-size: auto;
      block-size: auto;
      margin: 0;
      overflow: visible;
      clip: auto;
    }
  }
</style>
