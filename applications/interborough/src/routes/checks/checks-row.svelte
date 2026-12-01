<script lang="ts">
  /**
   * One result on `/checks`, using Cinder's `StackedListItem`. The title and time share the first
   * line. The status leads in a fixed column on desktop and starts the metadata line on phones.
   * The metadata says what kind of result it is, which agent it judged, a scorer's score and the
   * check's version (`checkLineTwo`). The whole row is one link, to the goal when it has one and
   * otherwise to the run. `StatusDot` shows the outcome once.
   */
  import { StackedListItem, StatusDot } from '@lostgradient/cinder';

  import type { CheckRow } from '../../lib/bureau-checks.ts';
  import { clockTime } from '../../lib/format/clock.ts';
  import { router } from '../../lib/router.svelte.ts';
  import { checkLineTwo, checkPath, checkTitle, checkWord } from './checks-rows.ts';

  interface Props {
    /** The result. */
    row: CheckRow;
    /** The IANA zone the times are written in: the viewer's. */
    zone: string;
    /** The name an agent goes by, from its identifier. */
    agentLabel: (agentName: string) => string;
  }

  let { row, zone, agentLabel }: Props = $props();

  const word = $derived(checkWord(row));
  const name = $derived(checkTitle(row));
  const lineTwo = $derived(checkLineTwo(row, agentLabel));
  const at = $derived(Date.parse(row.timestamp));
</script>

<StackedListItem
  data-check-kind={row.kind}
  data-status={word}
  href={router.href(checkPath(row))}
  tooltip={name}
  metaTooltip={lineTwo}
  wrapMeta
>
  {#snippet status()}<StatusDot {word} />{/snippet}
  {#snippet title()}
    <span class="ib-checks-row__heading">
      <span class="ib-checks-row__name">{name}</span>
      <time class="ib-checks-row__time" datetime={row.timestamp}>{clockTime(at, zone)}</time>
    </span>
  {/snippet}
  {#snippet meta()}{lineTwo}{/snippet}
</StackedListItem>

<style>
  .ib-checks-row__heading {
    display: inline-flex;
    align-items: baseline;
    gap: var(--cinder-space-3);
    max-inline-size: 100%;
  }

  .ib-checks-row__name {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    min-inline-size: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .ib-checks-row__time {
    flex: none;
    color: var(--cinder-text-subtle);
    font-size: var(--cinder-text-xs);
    font-weight: normal;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
