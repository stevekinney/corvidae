<script lang="ts">
  /*
   * One remediation proposal, shown in full before its single Apply (COR-487): every changed
   * path with its before and after value, the resulting measurements, the gamut and the
   * algorithm version. A stale proposal says why and cannot be applied. The heading takes
   * focus when the author opens the proposal, so a keyboard user lands on what to review.
   */
  import { Button } from '@lostgradient/cinder';

  import { describeContextsByMode } from './theme-check-grouping.ts';
  import type { RemediationProposal } from './theme-remediation-proposal.ts';
  import type { ThemeContextId } from './theme-draft-types.ts';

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

  const ratio = (value: number | null): string =>
    value === null ? 'not measured' : `${value.toFixed(2)}:1`;
  const PAGE = 20;
  let shown = $state(PAGE);
  /*
   * One row per change: a token whose before and after are the same in several contexts (the
   * motion settings, usually) is listed once with every context it applies in, rather than
   * once per context saying the same thing.
   */
  const grouped = $derived.by(() => {
    const byChange = new Map<
      string,
      { path: string; role: string; before: string; after: string; contexts: ThemeContextId[] }
    >();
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
  const rows = $derived(grouped.slice(0, shown));
</script>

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
    {proposal.title}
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
      variant="primary"
      size="sm"
      aria-label={`Apply fix: ${proposal.title}`}
      disabled={stale !== null || busy}
      onclick={onapply}
    />
    <Button label="Cancel" variant="secondary" size="sm" disabled={busy} onclick={oncancel} />
  </div>
  <details class="proposal__how">
    <summary>How this fix works</summary>
    {#each proposal.notes.slice(1) as note (note)}
      <p class="proposal__note">{note}</p>
    {/each}
    <p class="proposal__note" data-testid="remediation-algorithm">
      Output gamut: {proposal.gamut === 'srgb' ? 'sRGB' : 'Display P3'}. Algorithm: {proposal.algorithmVersion}.
    </p>
  </details>

  <div class="proposal__scroll" data-scroll-region={`${idBase}-changes`}>
    <table class="proposal__table">
      <caption>Values that change if you apply this</caption>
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
            <td data-label="Before"><code>{row.before}</code></td>
            <td data-label="After"><code>{row.after}</code></td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if grouped.length > shown}
    <Button
      label={`Show ${Math.min(PAGE, grouped.length - shown)} more`}
      variant="secondary"
      size="sm"
      onclick={() => (shown += PAGE)}
    />
  {/if}

  {#if proposal.measurements.length > 0}
    <div class="proposal__scroll" data-scroll-region={`${idBase}-measurements`}>
      <table class="proposal__table" data-testid="remediation-measurements">
        <caption>Resulting contrast of every affected pairing</caption>
        <thead>
          <tr>
            <th scope="col">Pairing</th>
            <th scope="col">Before</th>
            <th scope="col">After</th>
            <th scope="col">Required</th>
          </tr>
        </thead>
        <tbody>
          {#each proposal.measurements as row (row.pairingId)}
            <tr>
              <th scope="row">{row.description}</th>
              <td data-label="Before">{ratio(row.before)}</td>
              <td data-label="After">{ratio(row.after)}</td>
              <td data-label="Required"
                >{row.required === null ? 'no threshold' : `${row.required}:1`}</td
              >
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</section>

<style>
  /* The foundation's 0.9em would put code between two steps of the type scale. */
  code {
    font-size: var(--cinder-text-code);
  }
  .proposal {
    container: proposal / inline-size;
    display: grid;
    gap: 8px;
    min-width: 0;
    padding: 10px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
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
  .proposal__how {
    display: grid;
    gap: 4px;
    font-size: var(--cinder-text-sm);
  }
  .proposal__how summary {
    cursor: pointer;
    color: var(--cinder-text-muted);
  }
  .proposal__note {
    color: var(--cinder-text-muted);
  }
  .proposal__stale {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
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
      padding-block: 4px;
      border-block-start: 1px solid var(--cinder-border-muted);
    }
    .proposal__table th,
    .proposal__table td {
      padding-block: 2px;
      border-block-start: 0;
    }
    .proposal__table thead {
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
  }
  .proposal__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
