<script lang="ts" module>
  export const title = 'Large diff';
  export const description = 'A larger document exercises hunk navigation and size gating.';
</script>

<script lang="ts">
  import { DiffViewer } from '@lostgradient/editor';
  const original = Array.from(
    { length: 140 },
    (_, index) => `- Item ${index + 1}: keep existing behavior stable.`,
  ).join('\n');

  const current = Array.from({ length: 140 }, (_, index) => {
    if (index % 17 === 0) return `- Item ${index + 1}: add focused regression coverage.`;
    if (index % 29 === 0) return `- Item ${index + 1}: document the public contract.`;
    return `- Item ${index + 1}: keep existing behavior stable.`;
  }).join('\n');
</script>

<!-- The viewer fills the height it is given and scrolls inside it, so a long diff gets a bounded
     pane rather than growing to thousands of pixels. -->
<div style="block-size: 28rem;">
  <DiffViewer {original} {current} readonly />
</div>
