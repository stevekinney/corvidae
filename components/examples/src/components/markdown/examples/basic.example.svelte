<script lang="ts" module>
  export const title = 'Formatted Markdown';
  export const description =
    'Rendered synchronously on first mount, so `data-state` is `rendered` at once and dollar amounts stay literal.';
</script>

<script lang="ts">
  import { Markdown } from '@lostgradient/cinder';

  const content = `## Release notes\n\nThe **nightly digest** now runs at _6 a.m._\n\n- Faster delivery\n- Fewer retries`;
</script>

<Markdown {content} />
