<script lang="ts">
  /**
   * The Workers page with no worker connected (rows 78c to 78e): Cinder's empty state alone, with
   * no "Workers" heading whose line says the same thing (owner report, 2026-11-19), never in a box.
   *
   * `whole` when nobody is paired either, so this is all the page has: it fills the room under the
   * tabs (`foundation.css`, by `data-list-empty`) and also says how to pair one. Above the "Paired
   * Workers" section it says where work runs and not that no worker is connected, because one of
   * those may be (COR-3273).
   */
  import { EmptyState } from '@lostgradient/cinder';
  import { Cpu } from '@lucide/svelte';
  import Plus from '@lucide/svelte/icons/plus';

  import { PAIRED_WORKER_COPY, WORKER_COPY } from './worker-copy.ts';

  interface Props {
    /** Whether this is the whole page, because no Worker is paired either. */
    readonly whole?: boolean;
    /** Opens the pairing dialog. Without it the state offers no "Pair a Worker". */
    readonly onPair?: (event: MouseEvent) => void;
  }

  let { whole = false, onPair }: Props = $props();

  const copy = WORKER_COPY.states;
  const words = $derived(whole ? copy.empty : copy.empty.abovePaired);
</script>

{#snippet plus()}<Plus size={16} aria-hidden="true" />{/snippet}

<section
  class="ib-workers-state"
  data-testid="workers-state"
  data-state="empty"
  aria-label={copy.regionLabel}
>
  <EmptyState
    kind="first-use"
    headingLevel={2}
    {...whole ? { 'data-list-empty': 'workers' } : {}}
    title={words.title}
    description={words.description}
    actions={[
      {
        key: 'connect',
        label: copy.empty.howToConnect,
        href: copy.empty.guideAddress,
        external: true,
        variant: 'secondary',
      },
      ...(onPair === undefined
        ? []
        : [
            {
              key: 'pair',
              label: PAIRED_WORKER_COPY.pair,
              icon: plus,
              variant: 'secondary' as const,
              onclick: onPair,
            },
          ]),
    ]}
  >
    {#snippet icon()}<Cpu />{/snippet}
  </EmptyState>
</section>

<style>
  .ib-workers-state {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
</style>
