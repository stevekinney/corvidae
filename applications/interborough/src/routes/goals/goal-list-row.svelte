<script lang="ts">
  /**
   * One goal as a row of the Goals list, Cinder's status-first row: the status dot and word, the
   * goal's name in bold and the time it began on line one, and line two agent first, then the
   * attempts bar with its count ("2 of 5"), then the check ("Check: Summary lists every refund
   * waiting for approval"). The bar is neutral in every state, because the word carries the outcome.
   * The whole row is the link to the goal's page, so the row carries no actions. On a phone the
   * status moves to line two before the agent, and the check moves to a muted third line that ends
   * in an ellipsis instead of wrapping.
   */
  import { AttemptsIndicator, StackedListItem, StatusDot } from '@lostgradient/cinder';

  import { COST_COPY } from '~/src/application/copy/cost.ts';
  import { GOALS_COPY } from '~/src/application/copy/goals.ts';
  import { clockTime } from '~/src/lib/format/clock.ts';
  import { formatAttemptsCost } from '~/src/lib/format/cost.ts';
  import { goalPath } from '~/src/lib/identifier-paths.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import type { GoalRow } from './goal-rows.ts';

  interface Props {
    row: GoalRow;
    /** The name the agent goes by on screen. */
    agent: string;
    /** The zone the time is read in. */
    zone: string;
    /** The viewport is a phone: the check moves to a third line. */
    phone: boolean;
  }

  let { row, agent, zone, phone }: Props = $props();

  const count = $derived(GOALS_COPY.attempts(row.made, row.allowed));
  const check = $derived(GOALS_COPY.checkLine(row.check));
  // The formatter identifies a partial cost and omits it when every attempt is unpriced.
  const cost = $derived(formatAttemptsCost(row.cost));
  // Line two as plain text, for the tooltip that carries it whole when it is cut.
  const lineTwoText = $derived(
    [agent, count, ...(!phone && cost !== undefined ? [cost] : []), ...(phone ? [] : [check])].join(
      '. ',
    ),
  );
</script>

{#snippet attempts()}
  <span class="ib-goal-row__attempts"
    ><AttemptsIndicator made={row.made} allowed={row.allowed} />{count}</span
  >
{/snippet}
{#snippet costText()}
  <span
    class="ib-goal-row__cost"
    data-testid="goal-cost"
    title={row.cost?.partial === true && row.cost.costUsd !== null
      ? COST_COPY.partialNote
      : COST_COPY.label}>{cost}</span
  >
{/snippet}
<!-- A phone's third and fourth lines: the check ends in an ellipsis, then the optional cost stays
     out of status metadata on its own line. -->
{#snippet phoneCheck()}
  <span class="ib-goal-row__check" data-testid="goal-check">{check}</span>
  {#if cost !== undefined}
    <span class="ib-goal-row__cost">{@render costText()}</span>
  {/if}
{/snippet}

<StackedListItem
  href={router.href(goalPath(row.id))}
  tooltip={row.title}
  metaTooltip={lineTwoText}
  {...phone ? { detail: phoneCheck } : {}}
  data-goal={row.id}
  data-status={row.status}
  data-status-word={row.statusWord}
>
  {#snippet status()}<StatusDot word={row.statusWord} size="sm" />{/snippet}
  {#snippet title()}{row.title}{/snippet}
  {#snippet time()}
    {#if row.startedAt !== null}
      <time datetime={new Date(row.startedAt).toISOString()}>{clockTime(row.startedAt, zone)}</time>
    {/if}
  {/snippet}
  {#snippet meta()}
    <span class={['ib-goal-row__line', { 'ib-goal-row__line--desktop': !phone }]}
      ><span class="ib-goal-row__agent">{agent}</span
      >{@render attempts()}{#if cost !== undefined && !phone}{@render costText()}{/if}{#if !phone}<span
          class="ib-goal-row__desktop-check"
          data-testid="goal-check">{check}</span
        >{/if}</span
    >
  {/snippet}
</StackedListItem>

<style>
  /* The pieces of line two are separate elements with a gap between them, not a punctuated string. */
  .ib-goal-row__line {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    column-gap: var(--cinder-space-3);
  }

  /* Desktop metadata remains one line: fixed details have a bounded share, then the validator
     takes the rest and ellipsizes. The unmodified phone layout deliberately keeps its wrapping. */
  .ib-goal-row__line--desktop {
    display: flex;
    flex-wrap: nowrap;
    min-inline-size: 0;
  }

  .ib-goal-row__line--desktop :is(.ib-goal-row__agent, .ib-goal-row__cost) {
    flex: none;
    min-inline-size: 0;
    max-inline-size: 25%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ib-goal-row__line--desktop .ib-goal-row__cost {
    max-inline-size: 50%;
  }

  .ib-goal-row__line--desktop .ib-goal-row__attempts {
    flex: none;
    white-space: nowrap;
  }

  .ib-goal-row__attempts {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-2);
    vertical-align: middle;
  }

  .ib-goal-row__cost {
    display: block;
    max-inline-size: 100%;
  }

  .ib-goal-row__line--desktop .ib-goal-row__desktop-check {
    flex: 1 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The phone's last line ends in an ellipsis, so a long check never grows the row. */
  .ib-goal-row__check {
    display: block;
    max-inline-size: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
