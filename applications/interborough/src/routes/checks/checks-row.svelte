<script lang="ts">
  /**
   * One result on `/checks`, using Cinder's `StackedListItem`. The title and trailing time share the first
   * line. The status leads in a fixed column on desktop and starts the metadata line on phones.
   * The metadata says what kind of result it is, which goal or run and which agent it judged, and a
   * scorer's score (`checkFacts`); the row's tooltip adds the check's version. The whole row is one link, to the
   * goal when it has one and otherwise to the run. `StatusDot` shows the outcome once.
   */
  import { StackedListItem, StatusDot } from '@lostgradient/cinder';

  import type { CheckRow } from '~/src/lib/bureau-checks.ts';
  import { clockTime } from '~/src/lib/format/clock.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import { checkFacts, checkPath, checkTitle, checkVersion, checkWord } from './checks-rows.ts';

  interface Props {
    /** The result. */
    row: CheckRow;
    /** The IANA zone the times are written in: the viewer's. */
    zone: string;
    /** The name an agent goes by, from its identifier. */
    agentLabel: (agentName: string) => string;
    /** The goal or the run the check judged, by name, when it is known. */
    subject?: string | undefined;
  }

  let { row, zone, agentLabel, subject = undefined }: Props = $props();

  const word = $derived(checkWord(row));
  const name = $derived(checkTitle(row));
  const facts = $derived(checkFacts(row, agentLabel, subject));
  const version = $derived(checkVersion(row));
  const at = $derived(Date.parse(row.timestamp));
</script>

<StackedListItem
  data-check-kind={row.kind}
  data-status={word}
  href={router.href(checkPath(row))}
  tooltip={name}
  metaTooltip={[...facts, ...(version === undefined ? [] : [version])].join('\n')}
  wrapMeta
>
  {#snippet status()}<span class="ib-checks-row__status"><StatusDot {word} /></span>{/snippet}
  {#snippet title()}
    <span class="ib-checks-row__name">{name}</span>
  {/snippet}
  {#snippet time()}
    <time class="ib-checks-row__time" datetime={row.timestamp}>{clockTime(at, zone)}</time>
  {/snippet}
  {#snippet meta()}<RowFacts {facts} />{/snippet}
</StackedListItem>

<style>
  /* Wide rows lay the outcome out as if this wrapper were not there. */
  .ib-checks-row__status {
    display: contents;
  }

  /* On a phone the outcome leads line two. The words share one slot, so what follows them starts on
   * one edge down the list. It holds the longest, "Couldn’t check". */
  @media (max-width: 639.98px) {
    .ib-checks-row__status {
      display: inline-block;
      min-inline-size: 6.25rem;
    }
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
</style>
