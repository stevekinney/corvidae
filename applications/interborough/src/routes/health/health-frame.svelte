<script lang="ts">
  /**
   * The frame every Health tab sits in: the heading "Health", the line that names the storage
   * backend, a Live indicator at the right, and the tab bar (Overview, Workers, Storage, Audit
   * log). The heading is the same on every tab; the tab is the breadcrumb's leaf ("Health ›
   * Storage"). Each tab is its own address, so choosing one navigates, and the tab that is open
   * is the page's own, not the address's `?tab=`. Below 640 pixels Cinder's tabs collapse to one
   * select reading "Section: Storage"; a bar that overflows at a tablet width fades at its end.
   *
   * Diagnostics (metrics, alerts and checks) is not a tab. It sits behind the Advanced disclosure
   * at the foot of Overview (`advanced-diagnostics.svelte`).
   */
  import type { Snippet } from 'svelte';

  import { Banner, ConnectionIndicator, PageHeader, Tabs } from '@lostgradient/cinder';
  import type { ConnectionIndicatorStatus } from '@lostgradient/cinder';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';

  import {
    CONNECTION_MAX_ATTEMPTS,
    CONNECTION_RETRY_LABEL,
    getConnection,
  } from '~/src/application/connection.svelte.ts';
  import {
    getFleetEventSource,
    hasFleetEventSource,
  } from '~/src/application/engine-status.svelte.ts';
  import { getHostPaths } from '~/src/lib/host-paths.ts';
  import { readAttention } from '~/src/lib/bureau-attention.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { getPrincipalStore, isForbidden, principalQueryScope } from '~/src/lib/scopes.svelte.ts';
  import StorageBackend from '~/src/routes/storage/storage-backend.svelte';
  import {
    HEALTH_FRAME_COPY,
    HEALTH_PAGE_TABS,
    HEALTH_TITLE,
    type HealthTabValue,
  } from './health-copy.ts';
  import { healthAttentionAccess } from './health-attention-access.svelte.ts';

  interface Props {
    /** The tab this page is. */
    active: HealthTabValue;
    /** Nothing to draw: a page that is still loading shows its own skeleton, and the frame stays real text. */
    live?: boolean;
    /** A full first-read error is its own account of the outage, so it suppresses the retained-data banner. */
    showConnectionBanner?: boolean;
    /** The tab's content. */
    children: Snippet;
  }

  let { active, live = true, showConnectionBanner = false, children }: Props = $props();

  const attentionAccess = healthAttentionAccess(useQueryClient());
  const principalStore = getPrincipalStore();
  const attentionScope = $derived(JSON.stringify(principalQueryScope(principalStore.principal)));
  const pathsQuery = createQuery(
    () => ({
      queryKey: queryKeys.hostPaths(),
      queryFn: ({ signal }) => getHostPaths({ signal }),
      retry: false,
    }),
    undefined,
  );

  // Every Health tab observes this one cache entry, so tab navigation cannot start a competing
  // read. A refusal clears the count for all tabs until an authorized result arrives.
  const attention = createQuery(() => ({
    queryKey: [...queryKeys.bureauAttention.list(), attentionScope],
    queryFn: ({ signal }) => readAttention({ signal }),
    // poll-reason: timer
    refetchInterval: 30_000,
    retry: false,
  }));
  const attentionForbidden = $derived(attention.isError && isForbidden(attention.error));
  $effect(() => attentionAccess.observe(attentionScope, attentionForbidden, attention.isSuccess));
  const attentionData = $derived(attentionAccess.denied ? undefined : attention.data);
  const workersAttention = $derived(
    attentionData?.items.filter((item) => item.area === 'workers').length ?? 0,
  );
  const storageAttention = $derived(
    attentionData?.items.filter((item) => item.area === 'storage').length ?? 0,
  );

  // The one indicator: the fleet feed's own state, a server that does not answer reads as
  // reconnecting, and exhausted retries as out of date. The last state uses Cinder's hollow ring.
  const source = hasFleetEventSource() ? getFleetEventSource() : undefined;
  const connection = getConnection();
  const status = $derived<ConnectionIndicatorStatus>(
    connection.unreachable
      ? connection.stopped && !connection.browserOffline
        ? 'out-of-date'
        : 'reconnecting'
      : (source?.status ?? 'live'),
  );

  // Health owns a retained-data warning because it belongs below this tab bar, immediately above
  // the tab's last good data. A full first-read error is the only account when there is no data.
  $effect(() => {
    if (!connection.unreachable || connection.browserOffline || !showConnectionBanner) return;
    return connection.claimBanner();
  });

  function open(next: string): void {
    const tab = HEALTH_PAGE_TABS.find((candidate) => candidate.value === next);
    if (tab !== undefined && tab.value !== active) router.navigate(tab.path);
  }
</script>

<div class="ib-health-frame" data-page="health" data-tab={active}>
  <PageHeader title={HEALTH_TITLE} headingLevel={1}>
    {#snippet description()}
      <StorageBackend paths={pathsQuery.data} />
    {/snippet}
    {#snippet actions()}
      {#if live}
        <ConnectionIndicator {status} />
      {/if}
    {/snippet}
  </PageHeader>

  <Tabs
    class="ib-health-frame__tabs"
    value={active}
    collapseLabel={HEALTH_FRAME_COPY.tabsLabel}
    compactTouch={active === 'audit'}
    activateOnFocus={false}
    onValueChange={open}
  >
    <Tabs.List label={HEALTH_FRAME_COPY.tabsLabel}>
      {#each HEALTH_PAGE_TABS as tab (tab.value)}
        {@const count =
          tab.value === 'workers'
            ? workersAttention
            : tab.value === 'storage'
              ? storageAttention
              : undefined}
        <Tabs.Trigger
          value={tab.value}
          label={tab.label}
          {...count === undefined ? {} : { count }}
          countLabel="needs attention"
        >
          {tab.label}
        </Tabs.Trigger>
      {/each}
    </Tabs.List>
    <Tabs.Panel lazy value={active} class="ib-health-frame__panel">
      {#if connection.unreachable && !connection.browserOffline && showConnectionBanner}
        <div class="ib-health-frame__connection">
          <Banner
            preset={connection.stopped ? 'out-of-date' : 'unreachable'}
            retryLabel={CONNECTION_RETRY_LABEL}
            dataUpdatedAt={connection.lastHealthyAt}
            retryInSeconds={connection.retryInSeconds}
            attempt={connection.browserOffline || connection.attempt === 0
              ? undefined
              : connection.attempt}
            maxAttempts={CONNECTION_MAX_ATTEMPTS}
            consequence={connection.stopped ? undefined : false}
            onRetry={() => void connection.retryNow()}
          />
        </div>
      {/if}
      {@render children()}
    </Tabs.Panel>
  </Tabs>
</div>

<style>
  .ib-health-frame {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
  }

  /* The banner stands as far from the tab's first heading as it does from the tabs. */
  .ib-health-frame__connection {
    margin-block-end: var(--cinder-space-4);
  }
</style>
