<script lang="ts">
  /**
   * Test-only page for the Workflows area: the route outlet, with everything the area's pages read
   * from their ancestors, including the runs list's live feed, which nothing subscribes to unless
   * a test turns Live on. Never imported by production code.
   */
  import type { HttpClient } from '@lostgradient/weft';
  import { type QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';

  import {
    provideConnection,
    type ConnectionMonitor,
  } from '~/src/application/connection.svelte.ts';
  import { provideFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import RouteOutlet from '~/src/application/shell/route-outlet.svelte';
  import { provideClient } from '~/src/lib/client.ts';
  import { FleetEventSource } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
  import { createQueryClient } from '~/src/lib/query.ts';
  import { providePrincipalStore, type AuthorizationScope } from '~/src/lib/scopes.svelte.ts';

  interface AreaHarnessProps {
    client: HttpClient;
    scopes: readonly AuthorizationScope[];
    /** Hands the page's query client to a test that must see when a query has settled. */
    onQueryClient?: ((queryClient: QueryClient) => void) | undefined;
    /** The shell's connection monitor, provided to the pages as the shell does. */
    connection?: ConnectionMonitor | undefined;
  }

  let { client, scopes, onQueryClient, connection }: AreaHarnessProps = $props();

  const monitor = untrack(() => connection);
  if (monitor !== undefined) provideConnection(monitor);

  provideClient(untrack(() => client));
  providePrincipalStore().setPrincipal({
    scopes: untrack(() => scopes),
    subject: 'tester',
    unauthenticatedAccess: null,
  });
  provideFleetEventSource(untrack(() => new FleetEventSource({ baseUrl: 'http://weft.test' })));
  const queryClient = createQueryClient();
  untrack(() => onQueryClient?.(queryClient));
</script>

<QueryClientProvider client={queryClient}>
  <RouteOutlet />
</QueryClientProvider>
