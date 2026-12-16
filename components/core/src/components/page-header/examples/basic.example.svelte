<script lang="ts" module>
  export const title = 'Basic page header';
  export const description =
    'Page-level heading with named title, description, breadcrumb, and action regions.';
</script>

<script lang="ts">
  import { Breadcrumbs, PageHeader } from '@lostgradient/cinder';
</script>

<div>
  <PageHeader headingLevel={2} title="Approvals" description="3 pending, 12 resolved" />
</div>

<div style="margin-top: var(--cinder-space-4);">
  <PageHeader headingLevel={2} createAction={{ label: 'New schedule', onclick: () => {} }}>
    {#snippet breadcrumbs()}
      <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Schedules' }]} />
    {/snippet}
    {#snippet title()}Schedules{/snippet}
    {#snippet description()}Create and manage recurring automation schedules.{/snippet}
  </PageHeader>
</div>
