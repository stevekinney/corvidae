<script lang="ts">
  /**
   * Test-only page that, like the application shell's shell, already provides a
   * principal store, a fleet event source, and a toast host above the view.
   * Never imported by production code.
   */
  import type { HttpClient } from '@lostgradient/weft';
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import { onDestroy, untrack, type Component } from 'svelte';

  import { provideFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import { provideToastHost } from '~/src/application/toast-host.svelte';
  import { provideClient } from '~/src/lib/client.ts';
  import { FleetEventSource } from '~/src/lib/live-source/index.ts';
  import { createQueryClient } from '~/src/lib/query.ts';
  import { providePrincipalStore, type AuthorizationScope } from '~/src/lib/scopes.svelte.ts';

  interface ProvidedHostPageProps {
    client: HttpClient;
    view: Component;
    scopes: readonly AuthorizationScope[];
  }

  let { client, view: View, scopes }: ProvidedHostPageProps = $props();

  const initialClient = untrack(() => client);
  provideClient(initialClient);
  providePrincipalStore().setPrincipal({
    scopes: untrack(() => scopes),
    unauthenticatedAccess: null,
  });
  const fleetSource = new FleetEventSource({
    baseUrl: initialClient.baseUrl,
    headers: initialClient.headers,
  });
  provideFleetEventSource(fleetSource);
  onDestroy(() => fleetSource.close());
  provideToastHost();
  const queryClient = createQueryClient();
</script>

<QueryClientProvider client={queryClient}>
  <View />
</QueryClientProvider>
