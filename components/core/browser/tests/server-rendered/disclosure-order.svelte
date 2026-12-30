<!--
  Disclosures with something to Tab to before, in and after what they open, for
  `unhydrated-disclosure-order.playwright.ts` (COR-3656).
-->
<script lang="ts">
  import {
    ApprovalCard,
    DataList,
    DisclosureTrigger,
    ErrorState,
    StackedListItem,
    StatusDot,
    Timeline,
    type TimelineEntry,
  } from '@lostgradient/cinder';

  const rows = [
    { name: 'time-row', time: 'Oct 30', layout: 'row' },
    { name: 'group-row', time: undefined, layout: 'row' },
    { name: 'band-row', time: undefined, layout: 'band' },
  ] as const;

  const entries: TimelineEntry[] = [
    {
      id: 'missed',
      kind: 'band',
      tone: 'warning',
      datetime: '2026-11-02T09:00:00Z',
      timestamp: 'Mon Nov 2',
      title: 'Missed 4 times since Oct 30',
      detail: 'Interborough was off',
      expandLabel: 'Show each',
    },
  ];
  // A marked event gives the list its rail, and the band the dot beside its tint.
  const markedEntries: TimelineEntry[] = [
    ...entries,
    {
      id: 'deploy',
      datetime: '2026-11-01T09:00:00Z',
      timestamp: 'Sun Nov 1',
      title: 'Deploy finished',
      tone: 'success',
    },
  ];
  const tool = { name: 'issue-refund', label: 'Issue refund', risk: 'high' as const };
</script>

{#each rows as row (row.name)}
  <div data-testid={row.name}>
    <DataList items={[row.name]} key={(id) => id}>
      {#snippet children()}
        <StackedListItem groupLayout={row.layout} {...row.time ? { time: row.time } : {}}>
          {#snippet status()}<StatusDot status="warning" label="Missed" />{/snippet}
          {#snippet title()}Nightly export{/snippet}
          {#snippet description()}<a href="#line-two">Line two link</a>{/snippet}
          {#snippet details()}<button type="button">Details button</button>{/snippet}
        </StackedListItem>
      {/snippet}
    </DataList>
  </div>
{/each}

<div data-testid="timeline">
  <Timeline {entries} variant="list" label="Runs">
    {#snippet children()}<button type="button">Details button</button>{/snippet}
  </Timeline>
</div>

<div data-testid="timeline-marked">
  <Timeline entries={markedEntries} variant="list" label="Marked runs" />
</div>

<div data-testid="error-state">
  <ErrorState
    title="Export failed"
    description="The last export did not finish."
    detail="HTTP 503 from the storage service."
    onRetry={() => undefined}
  />
</div>

<div data-testid="approval-card">
  <ApprovalCard
    layout="decision"
    {tool}
    question="Refund order 4471 for $42.00?"
    why="The customer asked for a refund."
    operation={{ kind: 'other', argsPreview: { orderId: 4471, amount: '$42.00' } }}
    idempotencyKey="order-1"
    policyVersion="policy-2026-06"
    state="pending"
    requestedAt="2026-11-02T10:38:00.000Z"
    now={new Date('2026-11-02T10:42:00.000Z')}
    onResolve={() => undefined}
  />
</div>

<div data-testid="trigger">
  <DisclosureTrigger>
    Next sync
    {#snippet region()}<button type="button">Details button</button>{/snippet}
  </DisclosureTrigger>
  <a href="#after">After link</a>
</div>
