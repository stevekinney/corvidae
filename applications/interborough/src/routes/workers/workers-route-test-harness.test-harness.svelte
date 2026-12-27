<script lang="ts">
  /**
   * Test-only harness for the Workers route root (`index.svelte`): wraps it
   * with every context provider it needs — `provideClient()`
   * (`src/lib/client.ts`), `QueryClientProvider` (`@tanstack/svelte-query`),
   * `providePrincipalStore()` (`src/lib/scopes.svelte.ts`), and
   * `provideFleetEventSource()` (`src/application/engine-status.svelte.ts`) —
   * mirroring `src/routes/system/system-route-test-harness.test-harness.svelte`'s
   * identical shape for the same reason: `index.svelte` reads all four via
   * context, not props.
   */
  import type { HttpClient } from '@lostgradient/weft';
  import { QueryClientProvider, type QueryClient } from '@tanstack/svelte-query';
  import { onDestroy, untrack, type Component } from 'svelte';

  import {
    provideConnection,
    type ConnectionMonitor,
  } from '~/src/application/connection.svelte.ts';
  import { provideFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import ToastHost from '~/src/application/toast-host.svelte';
  import { provideClient } from '~/src/lib/client.ts';
  import { FleetEventSource } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
  import {
    AUTHORIZATION_SCOPES,
    providePrincipalStore,
    type AuthorizationScope,
    type PrincipalStore,
  } from '~/src/lib/scopes.svelte.ts';

  interface Props {
    client: HttpClient;
    queryClient: QueryClient;
    component: Component<any>;
    /** Props forwarded to the wrapped component, for one that takes some. */
    componentProps?: Record<string, unknown>;
    principalScopes?: readonly AuthorizationScope[];
    /** Hands the store over, for a test that changes who is signed in. */
    onPrincipalStore?: (store: PrincipalStore) => void;
    /** The shell's monitor, for a test that loses the server and finds it again. */
    connection?: ConnectionMonitor;
  }

  let {
    client,
    queryClient,
    component: RouteComponent,
    componentProps = {},
    principalScopes,
    onPrincipalStore,
    connection,
  }: Props = $props();

  provideClient(untrack(() => client));
  untrack(() => connection !== undefined && provideConnection(connection));

  const principalStore = providePrincipalStore();
  principalStore.setPrincipal({
    scopes: untrack(() => principalScopes) ?? AUTHORIZATION_SCOPES,
    unauthenticatedAccess: null,
  });
  untrack(() => onPrincipalStore?.(principalStore));

  // `index.svelte`'s `getFleetEventSource()` call (the Live toggle's shared
  // subscription — plan §5's one-fleet-SSE budget) needs a real provided
  // instance, not a fake object literal, since the context accessor is
  // typed against the concrete `FleetEventSource` class. Reuses the SAME
  // real server the `client` prop points at, mirroring
  // `schedules-test-harness.test-harness.svelte`'s identical pattern.
  const fleetSource = untrack(
    () => new FleetEventSource({ baseUrl: client.baseUrl, headers: client.headers }),
  );
  provideFleetEventSource(fleetSource);
  onDestroy(() => fleetSource.close());
</script>

<QueryClientProvider client={queryClient}>
  <RouteComponent {...componentProps} />
  <ToastHost />
</QueryClientProvider>
