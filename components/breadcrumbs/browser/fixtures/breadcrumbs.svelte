<script lang="ts">
  import { default as Breadcrumbs } from '@lostgradient/breadcrumbs/components/breadcrumbs/index.ts';

  // COR-2327 B2: a trail whose current page is a popover trigger (a chat's title switcher) is drawn
  // only behind a query parameter, as the chat fixture gates its attachment scenario, so the
  // default fixture, its baselines and its axe sweep stay as they are.
  const parameters = new URLSearchParams(globalThis.location.search);
  const popoverTrail = parameters.get('popover') === '1';
  // COR-2770: a trail whose earlier ancestors fold into the "…" menu at every width, behind its own
  // query parameter for the same reason.
  const overflowTrail = parameters.get('overflow') === '1';
  const overflowPopover = parameters.get('overflowPopover') === '1';
  const phoneLayout = parameters.get('phoneLayout');
  const wrappingTrail = parameters.get('wrap');
  const longTitle =
    'Customer Support Agent Runs for Every Workflow Handling Subscription Upgrades, Delivery Exceptions, Returns, and International Refund Requests';
  const identifierTrail = [
    { label: 'Runs', href: '#runs' },
    { label: 'workflow-4472', href: '#workflow-4472', monospace: true },
    { label: 'run-9c10b3e2', monospace: true },
  ];
</script>

<Breadcrumbs
  items={[
    { label: 'Home', href: '/' },
    { label: 'Projects', href: '/projects' },
    { label: 'Cinder', href: '/projects/cinder' },
    { label: 'Settings' },
  ]}
/>

{#if wrappingTrail === '1' || wrappingTrail === 'popover'}
  <Breadcrumbs
    label="Wrapping trail"
    overflow="wrap"
    items={[
      { label: 'Sempiternal Cloud Operations', href: '#home' },
      { label: 'Customer Support Organization', href: '#organization' },
      { label: 'Production Workflow Environment', href: '#environment' },
      wrappingTrail === 'popover'
        ? { label: longTitle, popover: true }
        : { label: 'Customer Support Agent Runs' },
    ]}
  />
{/if}

{#if overflowTrail}
  <div data-testid="overflow-trail">
    <Breadcrumbs
      maxVisible={overflowPopover ? 2 : 1}
      items={[
        { label: 'Home', href: '/' },
        { label: 'Agents', href: '/agents' },
        { label: 'Tool runner', href: '/agents/tool-runner' },
        overflowPopover ? { label: 'Memory', popover: true } : { label: 'Memory' },
      ]}
    />
  </div>
{/if}

{#if popoverTrail}
  <div data-testid="popover-trail">
    <Breadcrumbs
      items={[
        { label: 'Chat', href: '/chats' },
        { label: 'Please refund order 4471, it arrived damaged.', popover: true },
      ]}
    />
  </div>
{/if}

{#if phoneLayout === 'inline' || phoneLayout === 'stacked'}
  <div class="identifier-trails" data-testid="identifier-trails">
    <Breadcrumbs label="Run trail" {phoneLayout} items={identifierTrail} />
    <Breadcrumbs
      label="Run details trail"
      {phoneLayout}
      items={[
        { label: 'Runs', href: '#runs' },
        { label: 'workflow-4472', href: '#details-workflow-4472', monospace: true },
        { label: 'run-9c10b3e2', monospace: true, popover: true },
      ]}
    />
  </div>
{/if}

<style>
  .identifier-trails {
    display: grid;
    /* Leave room for both neighbouring 44px targets when their labels align. */
    gap: var(--cinder-space-6);
    margin-block-start: var(--cinder-space-4);
  }
</style>
