<script lang="ts">
  import { default as Markdown } from '@lostgradient/markdown-view/components/markdown/index.ts';

  const content =
    '# Release notes\n\nThis build is *faster* and **safer**.\n\n- Run `bun install`\n- Read the [changelog](#changelog)\n';
</script>

<Markdown {content} />
