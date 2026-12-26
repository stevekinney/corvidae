<script lang="ts">
  import { Button, PageHeader } from '@lostgradient/cinder';
  import Share2 from '@lucide/svelte/icons/share-2';

  // COR-3634: `narrowActions="hidden"` beside a header with the same words and no actions.
  const title = 'Six gardens are open downtown';
</script>

{#snippet share()}
  <Button variant="secondary" iconOnly label="Share this page">
    <Share2 aria-hidden="true" />
  </Button>
{/snippet}

{#snippet visit()}<Button variant="primary">Book a visit</Button>{/snippet}

<div class="headers">
  <div data-testid="no-actions">
    <PageHeader {title} />
  </div>
  <div data-testid="hidden">
    <PageHeader {title} actions={share} narrowActions="hidden" />
  </div>
  <div data-testid="default">
    <PageHeader {title} actions={share} />
  </div>
  <div data-testid="with-decisions">
    <PageHeader {title} actions={share} decisions={visit} narrowActions="hidden" />
  </div>
  <div data-testid="note">
    <PageHeader
      {title}
      actions={share}
      actionsNote="Sharing sends today's list."
      narrowActions="hidden"
    />
  </div>
  <div data-testid="no-actions-create">
    <PageHeader {title} createAction={{ label: 'Add a garden' }} />
  </div>
  <div data-testid="note-create">
    <PageHeader
      {title}
      actions={share}
      actionsNote="Sharing sends today's list."
      createAction={{ label: 'Add a garden' }}
      narrowActions="hidden"
    />
  </div>
  <div data-testid="no-actions-hero">
    <PageHeader headingLevel={2} variant="hero" {title} />
  </div>
  <div data-testid="hidden-hero">
    <PageHeader headingLevel={2} variant="hero" {title} actions={share} narrowActions="hidden" />
  </div>
</div>

<style>
  .headers {
    display: grid;
    gap: var(--cinder-space-8);
  }
</style>
