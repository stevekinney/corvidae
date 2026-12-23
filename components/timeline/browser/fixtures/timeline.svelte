<script lang="ts">
  import { default as Timeline } from '@lostgradient/timeline/components/timeline/index.ts';

  const entries = [
    {
      id: 'green',
      datetime: '2026-05-23T13:00:00Z',
      timestamp: '8:00 AM',
      title: 'Health check passed',
      tone: 'success' as const,
    },
    {
      id: 'yellow',
      datetime: '2026-05-23T13:05:00Z',
      timestamp: '8:05 AM',
      title: 'Capacity warning',
      tone: 'warning' as const,
    },
    {
      id: 'red',
      datetime: '2026-05-23T13:12:00Z',
      timestamp: '8:12 AM',
      title: 'Rollback triggered',
      tone: 'error' as const,
    },
  ];

  // The default content (the incident rail and a 20rem-wide horizontal rail, which is wider than a
  // 320px viewport) is left out when either query section is drawn, so the page measures only the
  // section under test. Drawn only behind `?longTitle=1`, so the default fixture's baselines stay as they are: a
  // 120-character title with no spaces (an identifier, in monospace), one with spaces, and a short
  // plain one as the control for the title's family.
  const showLongTitle = new URLSearchParams(globalThis.location.search).has('longTitle');
  const longTitleEntries = [
    {
      id: 'identifier',
      datetime: '2026-05-23T13:00:00Z',
      timestamp: '8:00 AM',
      title: 'workflow-'.repeat(14).slice(0, 120),
      titleMonospace: true,
    },
    {
      id: 'sentence',
      datetime: '2026-05-23T13:05:00Z',
      timestamp: '8:05 AM',
      title: 'The nightly export waited for the upstream warehouse to finish loading '
        .repeat(2)
        .slice(0, 120),
    },
    {
      id: 'short',
      datetime: '2026-05-23T13:12:00Z',
      timestamp: '8:12 AM',
      title: 'Done',
    },
    {
      id: 'long-duration',
      kind: 'run' as const,
      href: '#long-duration',
      datetime: '2026-05-23T13:20:00Z',
      timestamp: '8:20 AM',
      title: 'Done',
      status: 'Done',
      duration: '4 days, 23 hours, 59 minutes and 59 seconds',
    },
  ];

  // Drawn only behind `?noTimestamp=1`: layers of a failure, none of which has a time. (a) is the
  // default variant with bodies, (b) the same with a real time as the control, (c) the rail variant
  // with no bodies.
  const showNoTimestamp = new URLSearchParams(globalThis.location.search).has('noTimestamp');
  const noTimeLayers = [
    { id: 'activity', title: 'Activity charge-card failed' },
    { id: 'child', title: 'Child workflow settle-invoice failed' },
    { id: 'parent', title: 'Workflow checkout failed' },
  ];
  const noTimeBodies: Record<string, string> = {
    activity: 'The payment provider returned a 502.',
    child: 'Its last activity gave up after three tries.',
    parent: 'The child workflow did not complete.',
  };
  const noTimeEntries = noTimeLayers.map((layer) => ({
    ...layer,
    datetime: '',
    timestamp: '',
    tone: 'error' as const,
  }));
  const timedEntries = noTimeLayers.map((layer, index) => ({
    ...layer,
    datetime: `2026-05-23T13:0${index}:00Z`,
    timestamp: `8:0${index} AM`,
    tone: 'error' as const,
  }));

  const details: Record<string, string> = {
    green: 'All probes returned healthy responses across the deployment target.',
    yellow: 'Projected load crossed the warning threshold for the current pool.',
    red: 'Rollback automation started after error rates continued climbing.',
  };
</script>

{#if !showLongTitle && !showNoTimestamp}
  <Timeline {entries} label="Incident timeline">
    {#snippet marker(entry)}
      <!-- The marker box is a centered inline-flex container, so each icon sits
         optically centered. State is not colour-alone: each tone gets a
         distinct glyph shape, the tone prop still drives the marker's
         semantic styling, and the entry titles carry the state in prose. -->
      {#if entry.tone === 'success'}
        <span aria-hidden="true">•</span>
      {:else if entry.tone === 'warning'}
        <span aria-hidden="true">•</span>
      {:else}
        <span aria-hidden="true">•</span>
      {/if}
    {/snippet}

    {#snippet children(entry)}
      {details[entry.id]}
    {/snippet}
  </Timeline>

  <button id="before-horizontal-timeline" type="button">Before horizontal timeline</button>
  <div id="example-mount-horizontal" class="horizontal-layout">
    <Timeline {entries} orientation="horizontal" label="Horizontal incident timeline">
      {#snippet children(entry)}
        {details[entry.id]}
      {/snippet}
    </Timeline>
  </div>
{/if}

{#if showLongTitle}
  <div data-testid="long-title-timelines">
    <Timeline entries={longTitleEntries} label="Long title timeline" />
  </div>
{/if}

{#if showNoTimestamp}
  <div data-testid="no-timestamp-default">
    <Timeline entries={noTimeEntries} label="Entries with no time">
      {#snippet children(entry)}
        {noTimeBodies[entry.id]}
      {/snippet}
    </Timeline>
  </div>
  <div data-testid="no-timestamp-control">
    <Timeline entries={timedEntries} label="Entries with a time">
      {#snippet children(entry)}
        {noTimeBodies[entry.id]}
      {/snippet}
    </Timeline>
  </div>
  <div data-testid="no-timestamp-rail">
    <Timeline entries={noTimeEntries} variant="rail" label="Rail entries with no time" />
  </div>
{/if}

<style>
  /* Narrower than 30rem a horizontal timeline draws vertically, so the box is wider than that
     (32rem) and its three 12rem entries still run past it and scroll. */
  .horizontal-layout {
    inline-size: calc(var(--cinder-space-16) * 8);
  }
</style>
