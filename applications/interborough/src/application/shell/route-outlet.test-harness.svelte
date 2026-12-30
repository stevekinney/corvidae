<script lang="ts">
  /**
   * Test-only page that provides what the route outlet's views read from their ancestors (a
   * client, a principal store, a query client). Given the shell's live feeds, it provides them and
   * applies them to the cache as the shell does. Never imported by production code.
   */
  import type { HttpClient } from '@lostgradient/weft';
  import { QueryClientProvider, type QueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';

  import { subscribeBureauInvalidation } from '../bureau-event-queries.ts';
  import { provideConnection, type ConnectionMonitor } from '../connection.svelte.ts';
  import { provideFleetEventSource } from '../engine-status.svelte.ts';
  import {
    KeyboardPreferences,
    provideKeyboardPreferences,
  } from '../keyboard-preferences.svelte.ts';
  import { connectFleetInvalidation } from '../fleet-invalidation.svelte.ts';
  import { provideBureauEventSource } from '../live-polling.svelte.ts';
  import { provideClient } from '~/src/lib/client.ts';
  import type { BureauEventSource } from '~/src/lib/live-source/bureau-event-source.svelte.ts';
  import type { FleetEventSource } from '~/src/lib/live-source/fleet-event-source.svelte.ts';
  import ToastHost, { provideToastHost } from '../toast-host.svelte';
  import { createQueryClient } from '~/src/lib/query.ts';
  import {
    providePrincipalStore,
    type AuthorizationScope,
    type Principal,
  } from '~/src/lib/scopes.svelte.ts';
  import RouteOutlet from './route-outlet.svelte';
  // Every route's component, loaded before any test that mounts this harness starts its clock.
  // The import is what loads them; the harness only names the result so the import stays.
  import { routeComponents } from './route-modules.test-support.ts';

  interface RouteOutletHarnessProps {
    client: HttpClient;
    scopes: readonly AuthorizationScope[];
    method?: Principal['method'];
    /** The principal's workspace, on a host with several people. */
    workspace?: Principal['workspace'];
    /** The shell's Bureau feed, provided to the views and applied to the cache. */
    bureauEvents?: BureauEventSource;
    /** The shell's engine feed, provided to the views and applied to the cache. */
    fleetEvents?: FleetEventSource;
    /** The shell's connection monitor, provided to views that render retained data. */
    connection?: ConnectionMonitor;
    /** The keyboard preference Settings changes, which the shell provides; a fresh one when omitted. */
    keyboard?: KeyboardPreferences;
    /** Handed the query client the views share, so a test can invalidate what a view reads. */
    onQueryClient?: (queryClient: QueryClient) => void;
  }

  let {
    client,
    scopes,
    method,
    workspace,
    bureauEvents,
    fleetEvents,
    connection,
    keyboard,
    onQueryClient,
  }: RouteOutletHarnessProps = $props();

  void routeComponents;

  // The shell mounts the toast host, so a write that fails has somewhere to say so.
  provideToastHost();

  provideClient(untrack(() => client));
  provideKeyboardPreferences(
    untrack(() => keyboard) ?? new KeyboardPreferences(window.localStorage),
  );
  const initialMethod = untrack(() => method);
  const initialWorkspace = untrack(() => workspace);
  providePrincipalStore().setPrincipal({
    ...(initialMethod === undefined ? {} : { method: initialMethod }),
    ...(initialWorkspace === undefined ? {} : { workspace: initialWorkspace }),
    scopes: untrack(() => scopes),
    subject: 'tester',
    unauthenticatedAccess: null,
  });
  const queryClient = createQueryClient();
  untrack(() => onQueryClient)?.(queryClient);
  const feeds = untrack(() => ({ bureauEvents, fleetEvents }));
  if (feeds.bureauEvents !== undefined) {
    const source = feeds.bureauEvents;
    provideBureauEventSource(source);
    $effect(() => subscribeBureauInvalidation(source, queryClient));
  }
  if (feeds.fleetEvents !== undefined) {
    provideFleetEventSource(feeds.fleetEvents);
    connectFleetInvalidation(feeds.fleetEvents, queryClient);
  }
  const monitor = untrack(() => connection);
  if (monitor !== undefined) provideConnection(monitor);
</script>

<QueryClientProvider client={queryClient}>
  <RouteOutlet />
  <ToastHost />
</QueryClientProvider>
