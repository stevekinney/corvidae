<!--
  Pagination's two link modes (COR-3466). It reads no browser global, so
  `unhydrated-pagination.playwright.ts` renders this file on the server and serves the HTML without
  scripts, and the fixture host mounts it for the hydrated case. The page modes sit on the first,
  a middle and the last page, so each unavailable step is drawn.
-->
<script lang="ts">
  import { default as Pagination } from '@lostgradient/pagination/components/pagination/index.ts';

  const buildHref = (page: number): string => `/server-rendered/link-pagination/page/${page}`;
</script>

{#each [{ id: 'first', currentPage: 1 }, { id: 'middle', currentPage: 5 }, { id: 'last', currentPage: 10 }] as { id, currentPage } (id)}
  <Pagination data-testid={id} {currentPage} totalPages={10} {buildHref} />
{/each}

<Pagination
  data-testid="cursor"
  previousHref={undefined}
  nextHref="/server-rendered/link-pagination/after/b"
/>
