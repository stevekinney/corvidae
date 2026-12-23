<script lang="ts">
  /*
   * The before/after list of a proposed reference or recipe change (COR-488): every public
   * value that changes, once per path and concrete context, with what stays the same only
   * counted. It is a plain table, never a graph. The result is bound to the draft revision it
   * was computed for; once the draft moves on, the list says so and Apply is withheld.
   */
  import { Button } from '@lostgradient/cinder';

  import { applyIcon } from './theme-action-icons.svelte';
  import type { Snippet } from 'svelte';

  import { THEME_CONTEXT_IDS } from './theme-draft-types.ts';
  import ThemeEditorActions, { useReviewHost } from './theme-editor-actions.svelte';
  import type { Impact } from './theme-impact.ts';

  type Props = {
    impact: Extract<Impact, { ok: true }>;
    /** The proposal's title, for example `Rebind fx.b`. */
    title: string;
    stale: boolean;
    idBase: string;
    onapply: () => void;
    oncancel: () => void;
    /** Extra content before the actions, for example the checks this change would move. */
    children?: Snippet;
  };
  let { impact, title, stale, idBase, onapply, oncancel, children }: Props = $props();

  const PAGE = 40;
  let shown = $state(PAGE);

  const host = useReviewHost();

  // The same change in several contexts is one row that names them all, not one row each.
  const grouped = $derived.by(() => {
    const groups = new Map<string, (typeof impact.changed)[number] & { contexts: string[] }>();
    for (const row of impact.changed) {
      const before = row.authored?.before ?? row.before;
      const after = row.authored?.after ?? row.after;
      const key = JSON.stringify([row.path, row.role, before, after]);
      const group = groups.get(key);
      if (group === undefined) groups.set(key, { ...row, contexts: [row.context] });
      else group.contexts.push(row.context);
    }
    return [...groups.values()];
  });
  const contextsText = (ids: readonly string[]): string =>
    ids.length === THEME_CONTEXT_IDS.length ? 'All modes' : ids.join(', ');
  const rows = $derived(grouped.slice(0, shown));
  const contexts = $derived(new Set(impact.changed.map((row) => row.context)).size);
  const paths = $derived(new Set(impact.changed.map((row) => row.path)).size);
  const summary = $derived(
    impact.changed.length === 0
      ? 'No value changes in any context.'
      : `${paths} ${paths === 1 ? 'token changes' : 'tokens change'} across ${contexts} ${contexts === 1 ? 'context' : 'contexts'}.`,
  );

  /** A review opens below the control that asked for it, so its title is brought into view. */
  function reveal(shownImpact: Props['impact']) {
    return (element: HTMLElement) => {
      void shownImpact;
      element.scrollIntoView?.({ block: 'start' });
    };
  }

  /*
   * The table can be wider or taller than the editor column. While it overflows, its scroll box
   * is a named region in the tab order, so a keyboard can scroll it.
   */
  let scrollable = $state(false);
  function trackOverflow(element: HTMLElement): () => void {
    const measure = (): void => {
      scrollable =
        element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    measure();
    return () => observer.disconnect();
  }
</script>

{#snippet actions()}
  <div class="impact__actions">
    <Button
      label={paths === 0 ? 'Apply' : `Apply to ${paths} ${paths === 1 ? 'token' : 'tokens'}`}
      leadingIcon={applyIcon}
      variant="primary"
      disabled={stale}
      onclick={onapply}
    />
    <Button label="Cancel" variant="secondary" onclick={oncancel} />
  </div>
{/snippet}

<section class="impact" aria-labelledby={`${idBase}-title`} data-testid="impact-list">
  <h4 id={`${idBase}-title`} class="impact__title" {@attach reveal(impact)}>{title}</h4>
  <p class="impact__summary" data-testid="impact-summary">
    {summary}
    {#if impact.unchanged > 0}
      <span data-testid="impact-unchanged"
        >{impact.unchanged} dependent {impact.unchanged === 1 ? 'value stays' : 'values stay'} the same.</span
      >
    {/if}
  </p>
  {#if stale}
    <p class="impact__stale" role="alert" data-testid="impact-stale">
      The theme changed after this list was worked out. Open the review again before applying it.
    </p>
  {/if}
  {#if impact.changed.length > 0}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The named scroll region needs keyboard focus while it overflows.) -->
    <div
      class="impact__scroll"
      data-scroll-region={`${idBase}-impact`}
      role={scrollable ? 'region' : undefined}
      aria-label={scrollable ? 'Values that change if you apply this' : undefined}
      tabindex={scrollable ? 0 : undefined}
      {@attach trackOverflow}
    >
      <table class="impact__table">
        <caption class="impact__caption">Values that change if you apply this</caption>
        <thead>
          <tr>
            <th scope="col">Token</th>
            <th scope="col">Context</th>
            <th scope="col">Before</th>
            <th scope="col">After</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as row (`${row.path}@${row.contexts.join()}`)}
            <tr data-role={row.role}>
              <th scope="row">
                <code>{row.path}</code>
                {#if row.role === 'target'}<span class="impact__tag">this token</span>{/if}
                {#if row.sourceOnly}<span class="impact__tag">Source only</span>{/if}
              </th>
              <td data-label="Context">{contextsText(row.contexts)}</td>
              <td data-label="Before"><code>{row.authored?.before ?? row.before}</code></td>
              <td data-label="After"><code>{row.authored?.after ?? row.after}</code></td>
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
  {/if}
  {@render children?.()}
  {#if host === undefined}
    {@render actions()}
  {:else}
    <ThemeEditorActions workbench={host.workbench} inSheet={host.inSheet} review>
      {@render actions()}
    </ThemeEditorActions>
  {/if}
</section>

<style>
  .impact {
    container: impact / inline-size;
    display: grid;
    gap: 8px;
    min-width: 0;
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .impact__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
  }
  .impact__summary,
  .impact__stale {
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .impact__stale {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
  }
  .impact__scroll {
    max-height: 20rem;
    overflow: auto;
    border-radius: var(--cinder-radius-sm);
  }
  .impact__scroll:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }
  .impact__table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--cinder-text-xs);
  }
  .impact__caption {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  th,
  td {
    padding: 4px 8px;
    border-bottom: 1px solid var(--cinder-border-muted);
    text-align: start;
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  thead th {
    white-space: nowrap;
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
  }
  .impact__tag {
    margin-inline-start: 4px;
    color: var(--cinder-text-muted);
  }
  .impact__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  /* Four columns need room: where the list is narrow (a phone, the checks drawer, the
     inspector), each change stacks as a labelled block instead of breaking words. */
  @container impact (max-width: 32rem) {
    .impact__table,
    .impact__table tbody,
    .impact__table tr,
    .impact__table th {
      display: block;
    }
    .impact__table td {
      display: grid;
      grid-template-columns: 4.5rem minmax(0, 1fr);
      align-items: baseline;
      gap: 8px;
    }
    .impact__table tr {
      padding-block: 4px;
      border-bottom: 1px solid var(--cinder-border-muted);
    }
    .impact__table th,
    .impact__table td {
      padding-block: 2px;
      border-bottom: 0;
    }
    .impact__table thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .impact__table td::before {
      content: attr(data-label);
      color: var(--cinder-text-muted);
    }
  }
  @container impact (max-width: 20rem) {
    .impact__actions {
      flex-direction: column;
    }
  }
</style>
