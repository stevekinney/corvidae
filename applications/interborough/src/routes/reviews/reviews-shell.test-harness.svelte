<script lang="ts">
  /**
   * Test-only page for `/reviews` with the navigation beside it: the sidebar and the route outlet
   * under one query client, as the shell has them, so a decision made on the page can be seen
   * changing the count in the navigation. Never imported by production code.
   */
  import { onDestroy, untrack } from 'svelte';

  import type { HttpClient } from '@lostgradient/weft';
  import { QueryClientProvider, type QueryClient } from '@tanstack/svelte-query';

  import { provideFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import RouteOutlet from '~/src/application/shell/route-outlet.svelte';
  import ToastHost, { provideToastHost } from '~/src/application/toast-host.svelte';
  import Sidebar from '~/src/application/shell/sidebar.svelte';
  import { provideClient } from '~/src/lib/client.ts';
  import { FleetEventSource } from '~/src/lib/live-source/index.ts';
  import { createQueryClient } from '~/src/lib/query.ts';
  import {
    providePrincipalStore,
    type AuthorizationScope,
    type PrincipalStore,
  } from '~/src/lib/scopes.svelte.ts';

  interface ReviewsShellHarnessProps {
    client: HttpClient;
    scopes: readonly AuthorizationScope[];
    onPrincipal?: (store: PrincipalStore) => void;
    onQueryClient?: (client: QueryClient) => void;
  }

  let { client, scopes, onPrincipal, onQueryClient }: ReviewsShellHarnessProps = $props();

  const initialClient = untrack(() => client);
  provideClient(initialClient);
  const principal = providePrincipalStore();
  principal.setPrincipal({
    workspace: { workspaceId: 'workspace-a', actorId: 'actor-a' },
    scopes: untrack(() => scopes),
    subject: 'tester',
    unauthenticatedAccess: null,
  });
  untrack(() => onPrincipal?.(principal));
  const fleetSource = new FleetEventSource({
    baseUrl: initialClient.baseUrl,
    headers: initialClient.headers,
  });
  provideFleetEventSource(fleetSource);
  onDestroy(() => fleetSource.close());
  const queryClient = createQueryClient();
  untrack(() => onQueryClient?.(queryClient));
  // A failed mutation reports itself as a toast, as it does under the shell.
  provideToastHost();
</script>

<QueryClientProvider client={queryClient}>
  <Sidebar />
  <RouteOutlet />
  <ToastHost />
</QueryClientProvider>
