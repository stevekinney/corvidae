<script lang="ts">
  /*
   * One remediation proposal, shown before its single Apply (COR-487): the color it edits, before
   * and after, then the contrast that results. The tokens that only follow that color, and the
   * gamut and algorithm version, are folded below. A stale proposal says why and cannot be
   * applied. The heading takes focus when the author opens the proposal, so a keyboard user lands
   * on what to review.
   */
  import { Button, Collapsible } from '@lostgradient/cinder';
  import { tick } from 'svelte';

  import { applyIcon } from './theme-action-icons.svelte';
  import { describeContextsByMode } from './theme-check-grouping.ts';
  import { readableCss } from './theme-color-model.ts';
  import ThemeCodeText from './theme-code-text.svelte';
  import type { ThemeContextId } from './theme-draft-types.ts';
  import type { RemediationProposal } from './theme-remediation-proposal.ts';

  type Props = {
    proposal: RemediationProposal;
    idBase: string;
    /** Why Apply is withheld, or `null`. */
    stale: string | null;
    busy: boolean;
    onapply: () => void;
    oncancel: () => void;
    /** Receives the heading so the parent can move focus to it. */
    heading?: ((node: HTMLElement) => void) | undefined;
  };
  let { proposal, idBase, stale, busy, onapply, oncancel, heading }: Props = $props();

  type Row = {
    path: string;
    role: string;
    before: string;
    after: string;
    contexts: ThemeContextId[];
  };

  const ratio = (value: number | null): string =>
    value === null ? 'not measured' : `${value.toFixed(2)}:1`;
  let followersBlock = $state<HTMLElement>();
  const PAGE = 20;
  let shown = $state(PAGE);
  /*
   * One row per change: a token whose before and after are the same in several contexts (the
   * motion settings, usually) is listed once with every context it applies in, rather than
   * once per context saying the same thing.
   */
  const grouped = $derived.by(() => {
    const byChange = new Map<string, Row>();
    for (const change of proposal.changes) {
      const key = JSON.stringify([change.path, change.role, change.before, change.after]);
      const existing = byChange.get(key);
      if (existing === undefined) {
        byChange.set(key, {
          path: change.path,
          role: change.role,
          before: change.before,
          after: change.after,
          contexts: [change.context],
        });
      } else {
        existing.contexts.push(change.context);
      }
    }
    return [...byChange.values()];
  });
  /** What the fix writes. A fix with no single target shows everything it changes instead. */
  const edited = $derived.by(() => {
    const targets = grouped.filter((row) => row.role === 'target');
    return targets.length > 0 ? targets : grouped;
  });
  /** The pairs with a minimum to meet; one without (a disabled control) says nothing about the fix. */
  const measured = $derived(proposal.measurements.filter((row) => row.required !== null));
  const followers = $derived(grouped.filter((row) => !edited.includes(row)));
  const editedPaths = $derived([...new Set(edited.map((row) => row.path))]);
  const title = $derived(
    editedPaths.length === 1
      ? proposal.title.replace(editedPaths[0]!, `\`${editedPaths[0]}\``)
      : proposal.title,
  );
</script>

{#snippet value(text: string)}
  <span class="proposal__value">
    {#if text.startsWith('oklch(')}
      <span class="proposal__swatch" style:--_color={text} aria-hidden="true"></span>
    {/if}
    <code>{readableCss(text)}</code>
  </span>
{/snippet}

{#snippet changes(rows: readonly Row[], caption: string)}
  <div class="proposal__scroll" data-scroll-region={`${idBase}-changes`}>
    <table class="proposal__table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Token</th>
          <th scope="col">Applies in</th>
          <th scope="col">Before</th>
          <th scope="col">After</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as row (`${row.path}@${row.contexts.join(',')}`)}
          <tr data-role={row.role}>
            <th scope="row"><code>{row.path}</code></th>
            <td data-label="Applies in">{describeContextsByMode(row.contexts)}</td>
            <td data-label="Before">{@render value(row.before)}</td>
            <td data-label="After">{@render value(row.after)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/snippet}

<section
  class="proposal"
  aria-labelledby={`${idBase}-title`}
  data-testid="remediation-proposal"
  data-action={proposal.action}
>
  <h4
    id={`${idBase}-title`}
    class="proposal__title"
    tabindex="-1"
    {@attach (node) => heading?.(node)}
  >
    <ThemeCodeText text={title} />
  </h4>
  <!-- What the fix does in one sentence, then the button that does it; how it works comes after
       (owner decision, 2026-12-15). -->
  {#if proposal.notes[0] !== undefined}
    <p class="proposal__summary" data-testid="remediation-summary">{proposal.notes[0]}</p>
  {/if}
  {#if stale !== null}
    <p class="proposal__stale" role="alert" data-testid="remediation-stale">{stale}</p>
  {/if}
  <div class="proposal__actions" role="group" aria-label={`${proposal.label} actions`}>
    <Button
      label="Apply fix"
      leadingIcon={applyIcon}
      variant="primary"
      size="sm"
      aria-label={`Apply fix: ${proposal.title}`}
      disabled={stale !== null || busy}
      onclick={onapply}
    />
    <Button label="Cancel" variant="secondary" size="sm" disabled={busy} onclick={oncancel} />
  </div>

  {@render changes(edited.slice(0, shown), 'What the fix changes')}

  {#if measured.length > 0}
    <div class="proposal__scroll" data-scroll-region={`${idBase}-measurements`}>
      <table class="proposal__table proposal__table--ratios" data-testid="remediation-measurements">
        <caption>Contrast before and after</caption>
        <thead>
          <tr>
            <th scope="col">Pairing</th>
            <th scope="col">Before</th>
            <th scope="col">After</th>
            <th scope="col">Required</th>
          </tr>
        </thead>
        <tbody>
          {#each measured as row (row.pairingId)}
            <tr>
              <th scope="row">{row.description}</th>
              <td data-label="Before">{ratio(row.before)}</td>
              <td data-label="After">{ratio(row.after)}</td>
              <td data-label="Required">{row.required}:1</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if followers.length > 0}
    <div bind:this={followersBlock}>
      <Collapsible
        lazy
        class="proposal__more"
        variant="flat"
        trigger={`Tokens that follow it (${followers.length})`}
        data-testid="remediation-followers"
        onOpenChange={(open: boolean) => {
          // The list opens below the drawer's edge; bring it up so opening it shows something.
          if (open) void tick().then(() => followersBlock?.scrollIntoView({ block: 'start' }));
        }}
      >
        {@render changes(followers.slice(0, shown), 'These take their value from the edited color')}
      </Collapsible>
    </div>
  {/if}
  {#if Math.max(edited.length, followers.length) > shown}
    <Button
      label={`Show ${Math.min(PAGE, Math.max(edited.length, followers.length) - shown)} more`}
      variant="secondary"
      size="sm"
      onclick={() => (shown += PAGE)}
    />
  {/if}
  <Collapsible lazy class="proposal__more" variant="flat" trigger="How this fix works">
    {#each proposal.notes.slice(1) as note (note)}
      <p class="proposal__note">{note}</p>
    {/each}
    <p class="proposal__note" data-testid="remediation-algorithm">
      Output gamut: {proposal.gamut === 'srgb' ? 'sRGB' : 'Display P3'}. Algorithm:
      <code>{proposal.algorithmVersion}</code>.
    </p>
  </Collapsible>
</section>

<style>
  /* The foundation's 0.9em would put code between two steps of the type scale. */
  code {
    font-size: var(--cinder-text-code);
  }
  .proposal {
    container: proposal / inline-size;
    display: grid;
    gap: 12px;
    min-width: 0;
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface);
  }
  .proposal__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
  }
  .proposal__title:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow:
      0 0 0 var(--cinder-ring-offset) var(--cinder-ring-offset-color),
      0 0 0 calc(var(--cinder-ring-offset) + var(--cinder-ring-width)) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    .proposal__title:focus-visible {
      outline: var(--cinder-ring-width) solid Highlight;
      outline-offset: 3px;
    }
  }
  .proposal__summary,
  .proposal__note,
  .proposal__stale {
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .proposal :global(.proposal__more) {
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  .proposal__note {
    color: var(--cinder-text-muted);
  }
  .proposal__note + .proposal__note {
    margin-block-start: 8px;
  }
  .proposal__stale {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
  }
  .proposal__value {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .proposal__swatch {
    flex: none;
    inline-size: 14px;
    block-size: 14px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-sm);
    background: var(--_color);
    forced-color-adjust: none;
  }
  .proposal__scroll {
    max-inline-size: 100%;
    overflow-x: auto;
  }
  .proposal__table {
    border-collapse: collapse;
    inline-size: 100%;
    font-size: var(--cinder-text-sm);
  }
  .proposal__table caption {
    padding-block-end: 4px;
    text-align: start;
    color: var(--cinder-text-muted);
  }
  .proposal__table th,
  .proposal__table td {
    padding: 4px 6px;
    border-block-start: 1px solid var(--cinder-border-muted);
    text-align: start;
    overflow-wrap: anywhere;
    vertical-align: top;
  }
  .proposal__table thead th {
    white-space: nowrap;
  }
  /* In the checks drawer and on a phone, each row stacks as a labelled block instead of
     squeezing four columns until words break ("Befo re"). */
  @container proposal (max-width: 32rem) {
    .proposal__table,
    .proposal__table caption,
    .proposal__table thead,
    .proposal__table tbody,
    .proposal__table tr,
    .proposal__table th {
      display: block;
    }
    .proposal__table td {
      display: flex;
      gap: 8px;
    }
    .proposal__table tr {
      padding-block: 6px;
      border-block-start: 1px solid var(--cinder-border-muted);
    }
    .proposal__table th,
    .proposal__table td {
      padding: 2px 0;
      border: 0;
    }
    /* Three short ratios share one line under the pairing they belong to, in columns the one
       header row names. */
    .proposal__table--ratios tr {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .proposal__table--ratios tbody th {
      grid-column: 1 / -1;
    }
    .proposal__table--ratios thead th {
      color: var(--cinder-text-muted);
      font-weight: var(--cinder-font-normal);
    }
    .proposal__table--ratios thead th:first-child {
      display: none;
    }
    .proposal__table--ratios td {
      font-variant-numeric: tabular-nums;
    }
    .proposal__table:not(.proposal__table--ratios) thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .proposal__table td::before {
      content: attr(data-label);
      flex: 0 0 4.5rem;
      color: var(--cinder-text-muted);
    }
    .proposal__table--ratios td::before {
      content: none;
    }
  }
  .proposal__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
