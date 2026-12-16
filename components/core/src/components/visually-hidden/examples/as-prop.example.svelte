<script lang="ts" module>
  export const title = 'as prop — description list';
  export const description =
    'The two dates keep visible terms, because nothing else says which is which. The author needs no visible term: the byline names itself, so its term is a visually hidden <dt> that assistive technology still reads.';
</script>

<script lang="ts">
  import { VisuallyHidden } from '@lostgradient/cinder';
</script>

<dl
  style="display: grid; grid-template-columns: max-content 1fr; gap: var(--cinder-space-1) var(--cinder-space-4); margin: 0;"
>
  <dt>Created</dt>
  <dd style="margin: 0;">January 1, 2025</dd>

  <dt>Updated</dt>
  <dd style="margin: 0;">March 15, 2025</dd>

  <VisuallyHidden as="dt">Author</VisuallyHidden>
  <!-- The hidden term takes no grid cell, so its value is placed in the value column by hand. -->
  <dd style="grid-column: 2; margin: 0;">By Alice Smith</dd>
</dl>
