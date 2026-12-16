<script lang="ts" module>
  export const title = 'Prose reading column';
  export const description =
    'The prose width caps line length at a readable measure and centers the column.';
</script>

<script lang="ts">
  import { Container } from '@lostgradient/cinder';
</script>

<Container maxWidth="prose">
  <div style="display: grid; gap: var(--cinder-space-2);">
    <h2
      style="margin: 0; font-size: var(--cinder-text-lg); font-weight: var(--cinder-font-semibold); color: var(--cinder-text-default);"
    >
      Reading column
    </h2>
    <p style="margin: 0; font-size: var(--cinder-text-base); color: var(--cinder-text-muted);">
      Container keeps long-form content at a comfortable measure and adds an inline gutter so text
      never touches the viewport edge.
    </p>
  </div>
</Container>
