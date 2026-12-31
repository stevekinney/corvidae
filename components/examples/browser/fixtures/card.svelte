<script lang="ts">
  import { ApprovalCard, Card } from '@lostgradient/cinder';

  const tool = { name: 'Shell', risk: 'low' as const };
  const sandbox = { provider: 'Local', name: 'Default', workingDir: '/workspace' };
  const operation = { kind: 'command' as const, command: 'bun test' };
</script>

<div class="card-fixture gap-8">
  <section id="example-mount-flush-body">
    <Card title="Flush body" padding="none">
      Body content
      {#snippet footer()}Footer content{/snippet}
    </Card>
  </section>
  <section id="example-mount-approval-card">
    <ApprovalCard
      {tool}
      {sandbox}
      {operation}
      state="pending"
      idempotencyKey="fixture-key"
      policyVersion="v1"
    />
  </section>
  <section id="example-mount-column-cards" class="column-cards">
    <Card><div class="tall-content">First card</div></Card>
    <Card><div class="tall-content">Second card</div></Card>
  </section>
  <section id="example-mount-grid-cards" class="grid-cards">
    <Card>Short card</Card>
    <Card><div class="tall-content">Tall card</div></Card>
  </section>
  <section id="example-mount-wrapped-grid-cards" class="grid-cards wrapped-grid-cards">
    <div><Card>Short card</Card></div>
    <div><Card><div class="tall-content">Tall card</div></Card></div>
  </section>
</div>

<style>
  .card-fixture {
    display: grid;
    max-inline-size: 42rem;
  }

  .column-cards {
    display: flex;
    flex-direction: column;
    block-size: calc(3 * var(--cinder-space-24));
  }

  .grid-cards {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }

  .wrapped-grid-cards > div {
    display: grid;
  }

  .tall-content {
    min-block-size: calc(2 * var(--cinder-space-24));
  }
</style>
