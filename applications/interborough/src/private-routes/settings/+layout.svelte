<script lang="ts">
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import { setCodeHighlighterContext } from '@lostgradient/cinder';
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { routeWidth } from '~/src/application/routes.ts';
  import Shell from '~/src/application/shell/shell.svelte';
  import ToastHost, { provideToastHost } from '~/src/application/toast-host.svelte';
  import { WorkspaceLifetime } from '~/src/application/workspace-lifetime.ts';
  import { createClient } from '~/src/lib/client.ts';
  import { codeHighlighter } from '~/src/lib/code-highlighter.ts';
  import { createQueryClient } from '~/src/lib/query.ts';
  import { provideReviewsNavigation } from '~/src/lib/reviews-navigation.ts';
  import { resolveHostPrincipal, type Principal } from '~/src/lib/scopes.svelte.ts';
  import '~/src/styles/index.css';

  let {
    data,
    children,
  }: {
    data: {
      address: string;
      principal: Principal;
    };
    children: Snippet;
  } = $props();
  const initial = untrack(() => data);
  provideReviewsNavigation(initial.address);
  provideToastHost();
  setCodeHighlighterContext(codeHighlighter);
  const client = createClient({ baseUrl: '' }, new URL(initial.address).origin);
  let phase = $state<{
    principal: Principal;
    queryClient: ReturnType<typeof createQueryClient>;
  } | null>(null);
  const lifetime = new WorkspaceLifetime({
    initial: initial.principal,
    resolve: async () => {
      const principal = await resolveHostPrincipal(client.headers);
      if (!principal?.workspace) throw new Error('Workspace identity unavailable');
      return principal;
    },
    open: (principal) => {
      const queryClient = createQueryClient();
      phase = { principal, queryClient };
      return () => {
        phase = null;
        void queryClient.cancelQueries();
        queryClient.clear();
      };
    },
    fail: () => {
      phase = null;
    },
  });
  onDestroy(() => lifetime.dispose());
  function expire() {
    lifetime.dispose();
    phase = null;
  }
</script>

{#if phase}
  {#key phase.queryClient}
    <QueryClientProvider client={phase.queryClient}>
      <Shell
        {client}
        initialPrincipal={phase.principal}
        serverRendered
        onAuthExpired={expire}
        onIdentityMismatch={() => void lifetime.refresh()}
      >
        <!-- Every Settings section shares one width (`views.test.ts`), so the layout takes Settings'. -->
        <main class="weft-shell-outlet" data-width={routeWidth('/settings')}>
          {@render children()}
        </main>
      </Shell>
    </QueryClientProvider>
  {/key}
{/if}
<ToastHost />
