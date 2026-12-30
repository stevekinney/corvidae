<!--
  The disclosures of ErrorState, ApprovalCard, StackedListItem and DisclosureTrigger for
  `unhydrated-region-disclosures.playwright.ts` (COR-3656): server HTML that a page opens with no
  script, and that the spec also hydrates in place.
-->
<script lang="ts">
  import {
    ApprovalCard,
    DataList,
    DisclosureTrigger,
    ErrorState,
    StackedListItem,
    StatusDot,
  } from '@lostgradient/cinder';

  let { onOpenChange = () => undefined }: { onOpenChange?: (name: string, open: boolean) => void } =
    $props();

  let triggerOpen = $state(false);
  $effect(() => {
    if (triggerOpen) onOpenChange('trigger', true);
  });
  const missed = ['Mon Nov 2, 3:00 AM', 'Sun Nov 1, 3:00 AM', 'Sat Oct 31, 4:00 AM'];
  const now = new Date('2026-11-02T10:42:00.000Z');
  const requestedAt = '2026-11-02T10:38:00.000Z';
  const tool = { name: 'issue-refund', label: 'Issue refund', risk: 'high' as const };
  const argsPreview = {
    orderId: 4471,
    amount: '$42.00',
    reason: 'Arrived damaged',
    currency: 'USD',
    customer: 'Mara Okafor',
    channel: 'Support',
    note: 'Photo attached',
  };
  const shared = { tool, policyVersion: 'policy-2026-06', now, requestedAt, source: 'Tool runner' };
</script>

{#each ['default', 'flat', 'compact', 'row'] as const as variant (variant)}
  <div data-testid="error-{variant}">
    <ErrorState
      {...variant === 'compact' ? { size: 'compact' as const } : { variant }}
      title="Could not load the run"
      description="The service did not answer."
      detail="ECONNRESET at 10:42 from runs.example"
      onRetry={() => undefined}
    />
  </div>
{/each}

<div data-testid="card">
  <ApprovalCard
    {...shared}
    question="Refund order 4471 for $42.00?"
    sandbox={{ provider: 'Local', name: 'support', workingDir: '/work' }}
    operation={{ kind: 'other', argsPreview }}
    idempotencyKey="card-1"
    state="pending"
    onResolve={() => undefined}
  />
</div>

<div data-testid="row">
  <ApprovalCard
    {...shared}
    layout="row"
    question="Refund order 4472 for $42.00?"
    operation={{ kind: 'other', argsPreview }}
    idempotencyKey="row-1"
    state="pending"
    onResolve={() => undefined}
  />
</div>

<div data-testid="decision">
  <ApprovalCard
    {...shared}
    layout="decision"
    question="Refund order 4473 for $42.00?"
    why="The customer reported the parcel arrived damaged."
    operation={{ kind: 'other', argsPreview }}
    idempotencyKey="decision-1"
    state="pending"
    onResolve={() => undefined}
  />
</div>

<div data-testid="receipt">
  <ApprovalCard
    {...shared}
    layout="decision"
    question="Refund order 4474 for $42.00?"
    operation={{ kind: 'command', command: 'refund --order 4474' }}
    idempotencyKey="receipt-1"
    state="approved"
    decidedBy="Priya Raman"
    decisionNote="Checked the order first."
    result="Refunded $42.00 to the original card."
  />
</div>

<div data-testid="said">
  <ApprovalCard
    {...shared}
    layout="detail"
    question="Refund order 4475 for $42.00?"
    said="I checked the order and the photo the customer sent, and the parcel was crushed on one side, so I would like to refund the full amount to the original card today."
    operation={{ kind: 'other', argsPreview }}
    idempotencyKey="detail-1"
    state="pending"
    onResolve={() => undefined}
  />
</div>

<div data-testid="group-row">
  <DataList items={['missed']} key={(id) => id}>
    {#snippet children()}
      <StackedListItem onExpandedChange={(open) => onOpenChange('group-row', open)}>
        {#snippet status()}<StatusDot status="warning" label="Missed" />{/snippet}
        {#snippet title()}Nightly export{/snippet}
        {#snippet description()}Missed 3 times{/snippet}
        {#snippet details()}
          {#each missed as occurrence (occurrence)}<div>{occurrence}</div>{/each}
        {/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<div data-testid="time-row">
  <DataList items={['timed']} key={(id) => id}>
    {#snippet children()}
      <StackedListItem time="Oct 30" onExpandedChange={(open) => onOpenChange('time-row', open)}>
        {#snippet status()}<StatusDot status="warning" label="Missed" />{/snippet}
        {#snippet title()}Weekly report{/snippet}
        {#snippet description()}Missed once{/snippet}
        {#snippet details()}<div>Fri Oct 30, 3:00 AM</div>{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<div data-testid="band-row">
  <DataList items={['band']} key={(id) => id}>
    {#snippet children()}
      <StackedListItem
        groupLayout="band"
        tone="warning"
        expandLabel="Show each"
        onExpandedChange={(open) => onOpenChange('band-row', open)}
      >
        {#snippet status()}<StatusDot
            status="warning"
            label="Missed runs"
            labelVisible={false}
          />{/snippet}
        {#snippet title()}Missed 4 times since Oct 30{/snippet}
        {#snippet meta()}Interborough was off{/snippet}
        {#snippet details()}
          {#each missed as occurrence (occurrence)}<div>{occurrence}</div>{/each}
        {/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<!-- A list that fills the page's column follows the window, as the Runs list's missed rows do.
     Recorded exceptions (COR-3639): the script moves the status into line two, so a row whose line
     two wraps, or a `statusPlacement="line-two"` row, can change when it starts; at 320px with 200%
     text a row with a time also loses its title's width. This row's short line two does neither. -->
<div data-testid="viewport-row">
  <DataList items={['window']} key={(id) => id}>
    {#snippet children()}
      <StackedListItem
        tone="warning"
        phoneWidth="viewport"
        wrapMeta
        onExpandedChange={(open) => onOpenChange('viewport-row', open)}
      >
        {#snippet status()}<StatusDot status="warning" label="Missed runs" />{/snippet}
        {#snippet title()}Nightly export of the order ledger{/snippet}
        {#snippet time()}<time datetime="2026-10-30">since Oct 30</time>{/snippet}
        {#snippet meta()}Tool runner, every day at 3:00 AM{/snippet}
        {#snippet details()}<div>Fri Oct 30, 3:00 AM</div>{/snippet}
      </StackedListItem>
    {/snippet}
  </DataList>
</div>

<div data-testid="trigger">
  <DisclosureTrigger bind:open={triggerOpen}>
    Next sync
    {#snippet region()}<p>The next sync is scheduled for 09:00.</p>{/snippet}
  </DisclosureTrigger>
</div>
