<script lang="ts" module>
  export const title = 'Pagination with links';
  export const description =
    'Every step and page number is a link, so the control works before any script runs.';
</script>

<script lang="ts">
  import { Pagination } from '@lostgradient/cinder';
</script>

<Pagination currentPage={2} totalPages={5} buildHref={(page) => `?page=${page}`} />
