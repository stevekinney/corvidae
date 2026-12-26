<script lang="ts">
  import { Card } from '@lostgradient/cinder';

  const edges = [
    { testId: 'edged', edged: true },
    { testId: 'unedged', edged: false },
  ];
  const variants = ['card', 'well', 'plain'] as const;
</script>

{#snippet footer()}<span>Updated today</span>{/snippet}

<!-- COR-3620: every variant, with its line and with `edged={false}`, linked and not. -->
<div class="card-edged-fixture">
  {#each edges as { testId, edged } (testId)}
    <div data-testid={testId} class="column">
      {#each variants as variant (variant)}
        <div data-testid="{testId}-{variant}">
          <Card {variant} {edged} title="Studio hours" description="Open all week" {footer}>
            Morning and evening classes.
          </Card>
        </div>
        <div data-testid="{testId}-{variant}-linked">
          <Card {variant} {edged} href="#hours" title="Studio hours" {footer}>
            Morning and evening classes.
          </Card>
        </div>
      {/each}
      <div data-testid="{testId}-button">
        <Card {edged} onclick={() => {}} title="Book a class">Two places left.</Card>
      </div>
      <!-- COR-3627: a plain card as a button, a disabled one, and a linked one over a fill. -->
      <div data-testid="{testId}-plain-button">
        <Card variant="plain" {edged} onclick={() => {}} title="Book a class">Two places left.</Card
        >
      </div>
      <div data-testid="{testId}-plain-disabled">
        <Card variant="plain" {edged} onclick={() => {}} disabled title="Class is full">
          No places left.
        </Card>
      </div>
      <div data-testid="{testId}-plain-filled" class="filled">
        <Card variant="plain" {edged} href="#hours" title="Studio hours">Open all week.</Card>
      </div>
      <!-- Muted regions, each beside the same card without them. -->
      {#each ['card', 'well'] as const as variant (variant)}
        <div data-testid="{testId}-toneless-{variant}">
          <Card {variant} {edged} title="Muted body" {footer}>Quiet content.</Card>
        </div>
        <div data-testid="{testId}-muted-{variant}">
          <Card {variant} {edged} title="Muted body" bodyTone="muted" footerTone="muted" {footer}>
            Quiet content.
          </Card>
        </div>
        <div data-testid="{testId}-muted-header-{variant}">
          <Card {variant} {edged} title="Muted body" headerTone="muted" {footer}>
            Quiet content.
          </Card>
        </div>
      {/each}
      <div data-testid="{testId}-muted-linked">
        <Card {edged} href="#hours" title="Muted body" bodyTone="muted" footerTone="muted" {footer}>
          Quiet content.
        </Card>
      </div>
      <div data-testid="{testId}-danger">
        <Card {edged} tone="danger" title="Close the studio">This cannot be undone.</Card>
      </div>
      <div data-testid="{testId}-bordered">
        <Card {edged} edge="border" title="Bordered">A panel.</Card>
      </div>
      <div data-testid="{testId}-shadowed">
        <Card {edged} edge="shadow" href="#hours" title="Floating">A raised card.</Card>
      </div>
    </div>
  {/each}
</div>

<style>
  .card-edged-fixture {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--cinder-space-6);
  }

  .column {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }

  .filled {
    padding: var(--cinder-space-4);
    background: var(--cinder-surface-inset);
  }
</style>
