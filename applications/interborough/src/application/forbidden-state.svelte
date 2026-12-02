<script lang="ts">
  /**
   * The forbidden page uses the shared state layout with a lock and a link back to Home.
   */
  import { Button, EmptyState } from '@lostgradient/cinder';
  import { Lock } from '@lucide/svelte';

  import { usePageLeaf } from './breadcrumbs.svelte.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { FORBIDDEN_COPY } from './copy/views.ts';

  interface ForbiddenStateProps {
    /** Names what is locked: "Your sign-in can’t open Hooks". */
    title: string;
    headingLevel?: 1 | 2;
  }

  let { title, headingLevel = 1 }: ForbiddenStateProps = $props();

  // Row 14z: Hooks keeps the denial visible in the shell trail while this full-page state owns it.
  // Other consumers of the shared state have no named denial leaf.
  usePageLeaf(() => ({
    path: router.pathname,
    label: router.pathname === '/hooks' ? FORBIDDEN_COPY.noAccess : undefined,
  }));
</script>

<EmptyState kind="disabled" {headingLevel} {title} description={FORBIDDEN_COPY.description}>
  {#snippet icon()}<Lock aria-hidden="true" />{/snippet}
  {#snippet action()}
    <Button variant="secondary" href={router.href('/')}>
      {FORBIDDEN_COPY.home}
    </Button>
  {/snippet}
</EmptyState>
