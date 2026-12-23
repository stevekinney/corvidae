<!--
  An `Image` with three sources, server-rendered by `image-sources.playwright.ts` (COR-3476). The
  first has a type no browser decodes, so the second is the first supported one. The spec answers
  every `/probe/` request itself.
-->
<script lang="ts">
  import { default as Image } from '@lostgradient/image/components/image/index.ts';
</script>

<Image
  src="/probe/fallback.png"
  sources={[
    { srcset: '/probe/unsupported.png', type: 'image/x-unsupported' },
    { srcset: '/probe/first.png', type: 'image/png' },
    { srcset: '/probe/second.png', type: 'image/png' },
  ]}
  alt="A test pattern"
  width={600}
  height={338}
  loading="eager"
/>
