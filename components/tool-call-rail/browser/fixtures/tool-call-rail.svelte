<script lang="ts">
  import {
    default as ToolCallRail,
    type ToolCallRailCall,
  } from '@lostgradient/tool-call-rail/components/tool-call-rail/index.ts';

  const calls: ToolCallRailCall[] = [
    {
      id: 'linked',
      name: 'Lookup order',
      identifier: 'lookup-order',
      input: '4471',
      result: 'Open order',
      resultHref: '#linked-result',
      duration: '0.2s',
      status: 'done',
    },
    {
      id: 'waiting',
      name: 'Issue refund',
      identifier: 'issue-refund',
      input: '4472',
      duration: '0.3s',
      status: 'waiting',
    },
    {
      id: 'adjacent',
      name: 'Check inventory',
      identifier: 'check-inventory',
      input: 'MUG-04',
      result: '6 in stock',
      duration: '0.1s',
      status: 'done',
    },
  ];

  // A wide rail of two rows: inputs of different widths and a name the name column cuts off.
  const columnCalls: ToolCallRailCall[] = [
    {
      id: 'columns-cut',
      name: 'Request human input for approval',
      input: 'Q1',
      result: 'Question asked and waiting for a person to answer it',
      duration: '0.1s',
      status: 'done',
    },
    {
      id: 'columns-whole',
      name: 'Lookup order',
      input: 'ORDER-4471',
      result: 'Delivered Monday',
      duration: '0.2s',
      status: 'done',
    },
  ];

  // A rail whose only call waits: its badged name spans the name and input columns.
  const waitingOnly: ToolCallRailCall[] = [
    {
      id: 'waiting-only',
      name: 'Issue refund',
      identifier: 'issue-refund',
      input: '4471',
      status: 'waiting',
    },
  ];

  // A rail whose only call is no longer waiting: its name carries the "No longer waiting" badge.
  const expiredOnly: ToolCallRailCall[] = [
    {
      id: 'expired-only',
      name: 'Discover agents',
      input: '12',
      status: 'expired',
    },
  ];

  let selectedId = $state<string>();
</script>

<div class="fixture" data-testid="tool-call-rail-targets">
  <ToolCallRail {calls} {selectedId} onSelect={(id) => (selectedId = id)} />
</div>

<div class="wide-fixture" data-testid="tool-call-rail-columns">
  <ToolCallRail calls={columnCalls} />
</div>

<div class="wide-fixture" data-testid="tool-call-rail-waiting-only">
  <ToolCallRail calls={waitingOnly} />
</div>

<div class="wide-fixture" data-testid="tool-call-rail-expired-only">
  <ToolCallRail calls={expiredOnly} />
</div>

<style>
  .wide-fixture {
    inline-size: calc(9 * var(--cinder-space-20));
    max-inline-size: 100%;
    padding: var(--cinder-space-4);
  }

  .fixture {
    inline-size: calc(4 * var(--cinder-space-20));
    max-inline-size: 100%;
    padding: var(--cinder-space-4);
  }
</style>
