<script lang="ts">
  /**
   * Route outlet (plan §13 T1.6): lazily mounts the matched route
   * component from `../routes.ts`, wrapped in `<FaultBoundary>` per route
   * (T1.5) with a `<Skeleton>` shown while the chunk loads. Keeps the
   * placeholder shell's dynamic-import behavior — this is the same
   * `definition.load()` contract every domain track's `index.svelte`
   * already satisfies.
   */
  import { untrack, type Component } from 'svelte';

  import { ErrorState, Skeleton } from '@lostgradient/cinder';
  import { useQueryClient } from '@tanstack/svelte-query';

  import { AGENT_TABS } from '~/src/lib/agent-paths.ts';
  import { agentsListQuery } from '~/src/lib/agent-queries.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { NOT_FOUND_ROUTE_COPY, ROUTE_LOAD_FAILURE_COPY } from '../copy/views.ts';
  import { clearChunkReloadGuard, reloadOnceForMissingChunk } from './chunk-reload.ts';
  import FaultBoundary from '../fault-boundary.svelte';
  import NotFoundState from '../not-found-state.svelte';
  import ViewFrame from '../view-frame.svelte';
  import { pageWidth } from '../views.ts';

  // Commit the loaded component and its route key together. Navigation can change the live key
  // before this outlet's effect runs, so the old component must never render under that new key.
  let mounted = $state.raw<{ component: Component; key: string } | null>(null);
  let loading = $state(false);
  let notFound = $state(false);
  /** Set when the matched route's code could not be fetched. */
  let loadFailed = $state(false);
  let outletClientWidth = $state(0);
  let outletOffsetWidth = $state(0);
  const outletScrollbar = $derived(
    outletClientWidth > 0 ? Math.max(0, outletOffsetWidth - outletClientWidth) : 0,
  );
  const queryClient = useQueryClient();

  /** The routes of an agent's page, one for each tab (`/agents/:agent/memory`). */
  const agentTabPatterns = new Set(
    AGENT_TABS.map((tab) => (tab === 'chats' ? '/agents/:agent' : `/agents/:agent/${tab}`)),
  );
  /**
   * What the mounted page stands for. Every tab of one agent is one page, however it is reached
   * (a tab, a link, the breadcrumb, back and forward), so its header, tabs and reads stay; another
   * agent is another page. Every other route is its own address.
   */
  const pageKey = $derived.by(() => {
    const { route, params } = router.current;
    return route !== null && agentTabPatterns.has(route.pattern)
      ? `agent:${params['agent'] ?? ''}`
      : router.viewKey;
  });

  $effect(() => {
    const match = router.current;
    const definition = match.route;
    const key = pageKey;
    // A query-only navigation or explicit keep preserves the instance under its existing key.
    if (
      definition !== null &&
      definition.redirect === undefined &&
      key === untrack(() => mounted?.key)
    )
      return;
    mounted = null;

    if (!definition) {
      loading = false;
      loadFailed = false;
      notFound = true;
      return;
    }

    notFound = false;
    loadFailed = false;
    loading = true;
    let cancelled = false;
    // Start the agent list while the route chunk is loading. The page and its view probe use the
    // same key, so TanStack shares this request without tying it to route teardown.
    if (definition.view === 'agents') void queryClient.prefetchQuery(agentsListQuery());
    if (definition.redirect !== undefined) {
      // The route renders nothing: it names where to go, and a failure to say lands on the
      // chat list, which shows what is wrong in its own words.
      definition.redirect({ params: match.params }).then(
        (path) => {
          if (!cancelled) router.navigate(path, { replace: true });
          return undefined;
        },
        () => {
          if (!cancelled) router.navigate('/chats', { replace: true });
          return undefined;
        },
      );
      return () => {
        cancelled = true;
      };
    }
    definition
      .load()
      .then((loadedModule) => {
        if (cancelled) return undefined;
        mounted = { component: loadedModule.default, key };
        loading = false;
        clearChunkReloadGuard();
        return undefined;
      })
      .catch((error: unknown) => {
        if (cancelled) return undefined;
        // The host was rebuilt since this tab loaded, so the chunk's name is gone: fetch the new
        // page once instead of showing the failure. The skeleton stays up while the page goes.
        if (reloadOnceForMissingChunk(error)) return undefined;
        // The previous route's component must not stay on screen under the new address.
        loading = false;
        loadFailed = true;
        return undefined;
      });

    return () => {
      cancelled = true;
    };
  });
</script>

<!-- The outlet is the only thing that pads a page. The kind of page the route is decides how wide it
     is (`views.ts`, `pageWidth`), so a page never chooses its width for itself: `foundation.css`
     centres a reading page in the reading column. Every page has one density. A route that belongs
     to no view (the not-found page) reads like a reading page. -->
<main
  class="weft-shell-outlet"
  data-width={router.current.route ? pageWidth(router.current.route.kind) : 'reading'}
  bind:clientWidth={outletClientWidth}
  bind:offsetWidth={outletOffsetWidth}
  style:--weft-outlet-scrollbar={`${outletScrollbar}px`}
>
  <FaultBoundary>
    {#if notFound}
      <div class="weft-view" data-view="not-found" data-state="not-found">
        <NotFoundState title={NOT_FOUND_ROUTE_COPY.title} />
      </div>
    {:else if loadFailed}
      <div class="weft-view" data-state="error" data-view="route">
        <ErrorState
          variant="flat"
          title={ROUTE_LOAD_FAILURE_COPY.title}
          description={ROUTE_LOAD_FAILURE_COPY.description}
          headingLevel={1}
          retryLabel={ROUTE_LOAD_FAILURE_COPY.action}
          onRetry={() => window.location.reload()}
        />
      </div>
    {:else if loading || mounted === null || mounted.key !== pageKey}
      <div class="weft-shell-outlet__skeleton" role="status" aria-busy="true" aria-label="Loading">
        <Skeleton height="1.5rem" width="40%" />
        <Skeleton height="10rem" />
        <Skeleton height="10rem" />
      </div>
    {:else}
      {#key mounted.key}
        {@const ActiveComponent = mounted.component}
        {@const view = router.current.route?.view}
        {#if view}
          <ViewFrame
            {view}
            parameters={router.current.params}
            pattern={router.current.route?.pattern}
          >
            <ActiveComponent />
          </ViewFrame>
        {:else}
          <ActiveComponent />
        {/if}
      {/key}
    {/if}
  </FaultBoundary>
</main>
