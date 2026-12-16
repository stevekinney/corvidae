<script lang="ts" module>
  export const title = 'Explicit items';
  export const description =
    'Uses a controlled nested items array for custom table-of-contents ordering.';
</script>

<script lang="ts">
  import { TableOfContents } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let apiOverviewId = $derived(`${mountIdPrefix ?? uid}-api-overview`);
  let apiAuthId = $derived(`${mountIdPrefix ?? uid}-api-auth`);
  let apiPaginationId = $derived(`${mountIdPrefix ?? uid}-api-pagination`);
  let apiErrorsId = $derived(`${mountIdPrefix ?? uid}-api-errors`);

  const items = $derived([
    {
      id: apiOverviewId,
      label: 'API Overview',
      children: [
        { id: apiAuthId, label: 'Authentication' },
        { id: apiPaginationId, label: 'Pagination' },
      ],
    },
    {
      id: apiErrorsId,
      label: 'Error handling',
    },
  ]);
</script>

<!-- Two columns where the container is wide enough for both, one stacked column where it is not: the
     article never drops below 18rem, so a phone gets the outline above its text. -->
<div style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-6); align-items: flex-start;">
  <aside
    style="position: sticky; top: var(--cinder-space-4); flex: 0 0 16rem; max-inline-size: 100%;"
  >
    <TableOfContents {items} />
  </aside>

  <article
    style="display: flex; flex-direction: column; gap: var(--cinder-space-8); flex: 1 1 18rem; min-inline-size: 0;"
  >
    <section>
      <h2 id={apiOverviewId}>API Overview</h2>
      <p style="margin: 0.5rem 0 0;">Endpoints and request/response shape at a glance.</p>
      <h3 id={apiAuthId} style="margin-block-start: var(--cinder-space-4);">Authentication</h3>
      <p style="margin: 0.5rem 0 0;">How to pass and rotate API credentials.</p>
      <h3 id={apiPaginationId} style="margin-block-start: var(--cinder-space-4);">Pagination</h3>
      <p style="margin: 0.5rem 0 0;">Cursor and offset pagination tradeoffs.</p>
    </section>
    <section>
      <h2 id={apiErrorsId}>Error handling</h2>
      <p style="margin: 0.5rem 0 0;">How to interpret structured API error payloads.</p>
    </section>
  </article>
</div>
