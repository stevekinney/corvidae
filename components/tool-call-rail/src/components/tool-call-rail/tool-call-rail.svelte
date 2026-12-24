<script lang="ts" module>
  export type {
    ToolCallRailCall,
    ToolCallRailLabels,
    ToolCallRailProps,
    ToolCallRailStatus,
  } from './tool-call-rail.types.ts';
</script>

<script lang="ts">
  import Ban from '@lucide/svelte/icons/ban';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Clock3 from '@lucide/svelte/icons/clock-3';
  import CircleX from '@lucide/svelte/icons/circle-x';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import X from '@lucide/svelte/icons/x';

  import { untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import type { Attachment } from 'svelte/attachments';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    planFold,
    summarizeFoldedNames,
  } from '@lostgradient/foundation/utilities/fold-middle.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import CopyButton from '@lostgradient/copy-button/components/copy-button/copy-button.svelte';
  import Spinner from '@lostgradient/spinner/components/spinner/spinner.svelte';
  import Timeline from '@lostgradient/timeline/components/timeline/timeline.svelte';
  import type { TimelineEntry } from '@lostgradient/timeline/components/timeline/timeline.types.ts';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import type { ToolCallRailCall, ToolCallRailProps } from './tool-call-rail.types.ts';
  import './tool-call-rail.css';

  let {
    calls,
    running = false,
    duration,
    open = $bindable(true),
    onOpenChange,
    selectedId,
    onSelect,
    onRetry,
    onCopyInput,
    endLabel,
    footnote,
    label = 'Tool calls',
    labels,
    class: className,
    children,
    ...rest
  }: ToolCallRailProps = $props();

  function toggleOpen(): void {
    const nextOpen = !open;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  const listId = $props.id();
  let rootElement = $state<HTMLElement>();
  /** The first call of each folded group the person has opened. */
  let openedGroups = $state<ReadonlySet<string>>(new Set());

  const words = $derived({
    used:
      labels?.used ??
      ((count: number, live: boolean) => `Used ${count} tools${live ? ' so far…' : ''}`),
    failed: labels?.failed ?? ((count: number) => `${count} failed`),
    waiting: labels?.waiting ?? ((count: number) => `${count} waiting on you`),
    expired: labels?.expired ?? ((count: number) => `${count} expired`),
    showMore: labels?.showMore ?? ((count: number) => `Show ${count} more`),
    folded: labels?.folded ?? ((count: number, names: string) => `${count} done: ${names}`),
    foldedShort: labels?.foldedShort ?? ((count: number) => `${count} done`),
    showFewer: labels?.showFewer ?? 'Show fewer',
    running: labels?.running ?? 'Running…',
    waitingResult: labels?.waitingResult ?? 'Waiting on you',
    expiredResult: labels?.expiredResult ?? 'Approval expired',
    denied: labels?.denied ?? 'Denied',
    interrupted: labels?.interrupted ?? 'Interrupted',
    details: labels?.details ?? 'Details',
    retry: labels?.retry ?? 'Ask the agent to retry',
    copyInput: labels?.copyInput ?? 'Copy input',
    step: labels?.step ?? ((position: number, total: number) => `Step ${position} of ${total}`),
    copyError: labels?.copyError ?? 'Copy error',
    errorCopied: labels?.errorCopied ?? 'Copied',
  });

  /** One or two calls are plain rows: no summary, no rail and no fold. */
  const plain = $derived(calls.length < 3);
  const failedCount = $derived(calls.filter((call) => call.status === 'failed').length);
  const waitingCount = $derived(calls.filter((call) => call.status === 'waiting').length);
  const expiredCount = $derived(calls.filter((call) => call.status === 'expired').length);

  /** A call that stays on the rail wherever it falls, folded or not. */
  const isPinned = (call: ToolCallRailCall): boolean =>
    call.pinned === true ||
    call.status === 'failed' ||
    call.status === 'waiting' ||
    call.status === 'expired' ||
    call.status === 'denied' ||
    call.status === 'interrupted' ||
    call.status === 'running';

  const plan = $derived.by(() => {
    if (plain) return calls.map((call, index) => ({ kind: 'item' as const, item: call, index }));
    if (!open) {
      return calls.flatMap((call, index) =>
        isPinned(call) ? [{ kind: 'item' as const, item: call, index }] : [],
      );
    }
    // While the turn runs there is no tail: the calls under way are the end of the rail.
    return planFold(calls, { first: 3, last: running ? 0 : 3, isPinned });
  });
  const anyGroupOpen = $derived(
    plan.some((entry) => entry.kind === 'group' && openedGroups.has(entry.items[0]?.id ?? '')),
  );

  /** What one Timeline entry draws: a call, or the dashed button that folds a run of them. */
  type RailRow =
    | { kind: 'call'; id: string; call: ToolCallRailCall }
    | { kind: 'group'; id: string; items: readonly ToolCallRailCall[] };

  // Every row of the rail in order, as Timeline entries: an opened group is its calls in time order,
  // a folded one is a single row.
  const rows = $derived.by((): RailRow[] =>
    plan.flatMap((entry): RailRow[] => {
      if (entry.kind === 'item') return [{ kind: 'call', id: entry.item.id, call: entry.item }];
      if (openedGroups.has(entry.items[0]?.id ?? '')) {
        return entry.items.map((call): RailRow => ({ kind: 'call', id: call.id, call }));
      }
      return [{ kind: 'group', id: `group-${entry.items[0]?.id}`, items: entry.items }];
    }),
  );
  // What one entry draws is looked up as a list of none or one, which an each block reads in step
  // with the rows, where a lookup held in a snippet's own constant could be read after the rows moved.
  const callsFor = (id: string): ToolCallRailCall[] =>
    rows.flatMap((row) => (row.kind === 'call' && row.id === id ? [row.call] : []));
  const groupsFor = (id: string): (readonly ToolCallRailCall[])[] =>
    rows.flatMap((row) => (row.kind === 'group' && row.id === id ? [row.items] : []));
  const positionOf = (call: ToolCallRailCall): number =>
    calls.findIndex((candidate) => candidate.id === call.id) + 1;
  // A rail has nothing dated to say, so the entries carry only their identity and a name.
  const entries = $derived(
    rows.map((row): TimelineEntry => ({
      id: row.id,
      datetime: '',
      timestamp: '',
      title: row.kind === 'call' ? row.call.name : words.foldedShort(row.items.length),
    })),
  );

  // The row elements, so each row's tooltip can anchor to its row and show on hover and on focus.
  const rowElements = new SvelteMap<string, HTMLElement>();
  /**
   * One attachment per call id, kept while its row is drawn (COR-2646). Svelte re-runs an attachment
   * whenever its expression yields a new function, and a host that rebuilds its calls on a clock
   * hands the rail a new `call` on every tick. A fresh closure per evaluation tore the row out of
   * `rowElements` and put it back each time, so the row's tooltip saw its `triggerRef` cleared and
   * rebound: an open tooltip closed, and a pending show restarted its delay, so a focused row whose
   * calls changed faster than that delay never showed its tooltip.
   */
  const rowTrackers = new Map<string, Attachment<HTMLElement>>();
  const trackRow = (id: string): Attachment<HTMLElement> => {
    const known = rowTrackers.get(id);
    if (known !== undefined) return known;
    const tracker: Attachment<HTMLElement> = (node) => {
      rowElements.set(id, node);
      return () => {
        if (rowElements.get(id) === node) rowElements.delete(id);
        if (rowTrackers.get(id) === tracker) rowTrackers.delete(id);
      };
    };
    rowTrackers.set(id, tracker);
    return tracker;
  };

  /**
   * The names the name column cuts off, by call id. A cut-off name keeps a tooltip with all of it,
   * since the row no longer says it; a name the row shows whole gets none (it would only repeat it).
   */
  const cutNames = new SvelteSet<string>();

  /**
   * Measures what the rows' fixed columns cut, after they are drawn: which names are cut off, and
   * how wide the input column needs to be. The input column is as wide as the widest input in the
   * rail, up to its cap, and every row takes that one width, so each row's input and result start
   * at one edge down the rail while a rail of short inputs still gives the result the spare room
   * (a per-row `fit-content` gave each row its own edge). The text is measured with a range, which
   * reports the words' own width, not the width of the box that clips them.
   */
  function measureColumns(): void {
    if (rootElement === null || rootElement === undefined) return;
    let widest = 0;
    let widestName = 0;
    for (const [id, row] of rowElements) {
      const name = row.querySelector<HTMLElement>('.cinder-tool-call-rail__name-text');
      const cut = name !== null && name.scrollWidth - name.clientWidth > 1;
      if (cut) cutNames.add(id);
      else cutNames.delete(id);
      const input = row.querySelector<HTMLElement>('.cinder-tool-call-rail__input');
      // Every badged name (Waiting on you, No longer waiting, whatever the badge says) keeps its
      // badge right after it (COR-2438), so the name column must hold the name and its badge. Every
      // row shares that one name column, so a badged row's input starts at the same edge as the
      // rows around it and the arguments line up down the rail.
      const badged = row.querySelector<HTMLElement>(
        '.cinder-tool-call-rail__name[data-cinder-badged]',
      );
      if (badged !== null && name !== null) {
        const nameRange = document.createRange();
        nameRange.selectNodeContents(name);
        const badge = badged.querySelector<HTMLElement>('.cinder-badge');
        const gap = Number.parseFloat(getComputedStyle(badged).columnGap) || 0;
        widestName = Math.max(
          widestName,
          nameRange.getBoundingClientRect().width +
            gap +
            (badge?.getBoundingClientRect().width ?? 0),
        );
      }
      if (input === null) continue;
      const range = document.createRange();
      range.selectNodeContents(input);
      widest = Math.max(widest, range.getBoundingClientRect().width);
    }
    rootElement.style.setProperty('--_cinder-tool-call-rail-input-fit', `${Math.ceil(widest)}px`);
    rootElement.style.setProperty(
      '--_cinder-tool-call-rail-name-fit',
      `${Math.ceil(widestName)}px`,
    );
  }

  $effect(() => {
    // Measure again when the calls, the fold or the rail's width change.
    void calls;
    void open;
    void openedGroups;
    void rowElements.size;
    const measure = () => untrack(measureColumns);
    measure();
    if (rootElement === null || rootElement === undefined) return;
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(rootElement);
    // The words' widths depend on the font, which may arrive after the first draw.
    void document.fonts?.ready.then(measure);
    return () => observer?.disconnect();
  });

  const resultText = (call: ToolCallRailCall): string => {
    if (call.status === 'running') return call.result ?? words.running;
    if (call.status === 'waiting') return call.result ?? words.waitingResult;
    if (call.status === 'expired') return call.result ?? words.expiredResult;
    if (call.status === 'denied') return call.decision ?? call.result ?? words.denied;
    // An interrupted call has no answer to arrow to: its result is the words for how it ended.
    if (call.status === 'interrupted') return call.result ?? words.interrupted;
    // A decision is the person's words ("Approved by you 10:33 AM, $18.50 refunded"), not what
    // the call returned, so it carries no arrow.
    if (call.status === 'approved' && call.decision !== undefined && call.decision !== '') {
      return call.decision;
    }
    return call.result === undefined || call.result === '' ? '' : `→ ${call.result}`;
  };
  /** Whether the row's result is a link: the call has an address and its row shows what came back. */
  const linksResult = (call: ToolCallRailCall): boolean =>
    call.resultHref !== undefined && call.resultHref !== '' && resultText(call).startsWith('→ ');
  /** The accessible name of the button that covers a row whose result is a link. */
  const rowName = (call: ToolCallRailCall): string =>
    [statusWord(call), call.name, call.input, resultText(call), call.duration]
      .filter((part): part is string => part !== undefined && part !== '')
      .join(' ');
  const statusWord = (call: ToolCallRailCall): string =>
    call.status === 'failed'
      ? 'Failed'
      : call.status === 'approved'
        ? 'Approved'
        : call.status === 'interrupted'
          ? 'Interrupted'
          : call.status === 'expired'
            ? 'Expired'
            : '';

  function toggleGroup(id: string): void {
    const next = new Set(openedGroups);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    openedGroups = next;
  }

  /** Moves focus to a call's row, for a panel that closes and hands focus back to where it came from. */
  export function focusCall(id: string): void {
    for (const button of rootElement?.querySelectorAll<HTMLElement>(
      '[data-cinder-tool-call-row]',
    ) ?? []) {
      if (button.dataset['cinderToolCallRow'] === id) {
        button.focus();
        return;
      }
    }
  }
</script>

{#snippet marker(call: ToolCallRailCall)}
  <span class="cinder-tool-call-rail__marker" data-cinder-status={call.status} aria-hidden="true">
    {#if call.status === 'running'}
      <Spinner size="sm" variant="arc" />
    {:else if call.status === 'waiting'}
      <ShieldAlert class="cinder-tool-call-rail__glyph" />
    {:else if call.status === 'expired'}
      <Clock3 class="cinder-tool-call-rail__glyph" />
    {:else if call.status === 'denied'}
      <Ban class="cinder-tool-call-rail__glyph" />
    {:else if call.status === 'failed'}
      <X class="cinder-tool-call-rail__glyph" />
    {:else if call.status === 'interrupted'}
      <CircleX class="cinder-tool-call-rail__glyph" />
    {:else}
      <span class="cinder-tool-call-rail__dot"></span>
    {/if}
  </span>
{/snippet}

<!-- A result a link points at: the arrow and the words are one link. It sits above the button that
     covers a selectable row, so it is its own click target (`data-cinder-linked`). -->
{#snippet resultCell(call: ToolCallRailCall)}
  {const text = $derived(resultText(call))}
  {#if linksResult(call)}
    <a class="cinder-tool-call-rail__result-link" href={call.resultHref}>{text}</a>
  {:else}
    {text}
  {/if}
{/snippet}

{#snippet cells(call: ToolCallRailCall)}
  <!-- Where an approval stands is a Badge right after the call's name, at every width, never in
       the result column where it floats away from the name (COR-2438): a warning Badge while it
       waits on a person, and a neutral one once it no longer does ("Approval expired", or the
       host's words for an approval nothing waits on any more). The Badge says it, so no hidden
       status word goes before the name. -->
  {const badged = $derived(call.status === 'waiting' || call.status === 'expired')}
  <span class="cinder-tool-call-rail__name" data-cinder-badged={badged || undefined}>
    <span class="cinder-tool-call-rail__name-text"
      >{#if !badged && statusWord(call) !== ''}<span class="cinder-sr-only"
          >{statusWord(call)}:</span
        >{' '}{/if}{call.name}</span
    >{#if badged}{' '}<Badge variant={call.status === 'waiting' ? 'warning' : 'neutral'} size="sm"
        >{resultText(call)}</Badge
      >{/if}
  </span>
  <span class="cinder-tool-call-rail__detail">
    {#if call.input !== undefined && call.input !== ''}
      <span class="cinder-tool-call-rail__input" title={call.input}>{call.input}</span>
    {/if}
    {#if resultText(call) !== '' && !badged}
      <span class="cinder-tool-call-rail__result" title={resultText(call)}
        >{@render resultCell(call)}</span
      >
    {/if}
  </span>
  <span class="cinder-tool-call-rail__duration">{call.duration ?? ''}</span>
{/snippet}

{#snippet callRow(call: ToolCallRailCall)}
  {const selected = $derived(selectedId === call.id)}
  <div
    class="cinder-tool-call-rail__item"
    data-cinder-status={call.status}
    data-cinder-selected={selected ? '' : undefined}
  >
    {#if onSelect && linksResult(call)}
      <!-- A link cannot sit inside a button: the row is a container, and the button covers it with
           the link above it. -->
      <div class="cinder-tool-call-rail__row" data-cinder-linked="" {@attach trackRow(call.id)}>
        {@render cells(call)}
        <button
          type="button"
          class="cinder-tool-call-rail__hit"
          data-cinder-tool-call-row={call.id}
          aria-label={rowName(call)}
          aria-pressed={selected}
          onclick={() => onSelect(call.id)}
        ></button>
      </div>
    {:else if onSelect}
      <button
        type="button"
        class="cinder-tool-call-rail__row"
        data-cinder-tool-call-row={call.id}
        aria-pressed={selected}
        onclick={() => onSelect(call.id)}
        {@attach trackRow(call.id)}
      >
        {@render cells(call)}
      </button>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -- a row that cannot be chosen still takes focus, so a keyboard or touch user can reach the tool's identifier in its tooltip. -->
      <div
        class="cinder-tool-call-rail__row"
        data-cinder-tool-call-row={call.id}
        role="group"
        tabindex="0"
        {@attach trackRow(call.id)}
      >
        {@render cells(call)}
      </div>
    {/if}
    <!-- The tooltip carries the tool's identifier, or the whole name when the row cuts it off. A call
         whose name shows whole and has no other identifier has nothing new to say, so it gets none. -->
    {#if call.identifier !== undefined && call.identifier !== '' && call.identifier !== call.name}
      <Tooltip
        text={call.identifier}
        placement="bottom"
        triggerRef={rowElements.get(call.id) ?? null}
      />
    {:else if cutNames.has(call.id)}
      <Tooltip text={call.name} placement="bottom" triggerRef={rowElements.get(call.id) ?? null} />
    {/if}
    {#if call.status === 'failed' && call.failure !== undefined && call.failure !== ''}
      <div class="cinder-tool-call-rail__failure">
        <span class="cinder-tool-call-rail__failure-text">
          <CircleX class="cinder-tool-call-rail__failure-glyph" aria-hidden="true" />
          <span>{call.failure}</span>
        </span>
        <span class="cinder-tool-call-rail__failure-step"
          >{words.step(positionOf(call), calls.length)}</span
        >
        {#if call.diagnostic !== undefined && call.diagnostic !== ''}
          <code class="cinder-tool-call-rail__failure-diagnostic" dir="auto">{call.diagnostic}</code
          >
        {/if}
        <span class="cinder-tool-call-rail__links">
          {#if onSelect}
            <button
              type="button"
              class="cinder-tool-call-rail__link"
              onclick={() => onSelect(call.id)}
            >
              {words.details}
            </button>
          {/if}
          {#if onRetry}
            <span id={`${listId}-retry-${call.id}`} class="cinder-sr-only"
              >Starts a new request for this step.</span
            >
            <button
              type="button"
              class="cinder-tool-call-rail__link"
              aria-describedby={`${listId}-retry-${call.id}`}
              onclick={() => onRetry(call.id)}
            >
              {words.retry}
            </button>
          {/if}
          {#if onCopyInput}
            <button
              type="button"
              class="cinder-tool-call-rail__link"
              onclick={() => onCopyInput(call.id)}
            >
              {words.copyInput}
            </button>
          {/if}
          {#if call.diagnostic !== undefined && call.diagnostic !== ''}
            <CopyButton
              value={call.diagnostic}
              label={words.copyError}
              copiedLabel={words.errorCopied}
              class="cinder-tool-call-rail__link cinder-tool-call-rail__copy-error"
            />
          {/if}
        </span>
      </div>
    {/if}
    {#if call.nested && children}
      <div class="cinder-tool-call-rail__nested">{@render children(call)}</div>
    {/if}
  </div>
{/snippet}

{#snippet foldedGroup(items: readonly ToolCallRailCall[])}
  <div class="cinder-tool-call-rail__group">
    <span class="cinder-tool-call-rail__group-body">
      <button
        type="button"
        class="cinder-tool-call-rail__more"
        aria-expanded="false"
        onclick={() => toggleGroup(items[0]?.id ?? '')}
      >
        <ChevronRight class="cinder-tool-call-rail__more-chevron" aria-hidden="true" />
        {words.showMore(items.length)}
      </button>
      <span class="cinder-tool-call-rail__group-summary">
        <span class="cinder-tool-call-rail__group-summary-long">
          {words.folded(items.length, summarizeFoldedNames(items.map((call) => call.name)))}
        </span>
        <span class="cinder-tool-call-rail__group-summary-short">
          {words.foldedShort(items.length)}
        </span>
      </span>
    </span>
  </div>
{/snippet}

<!-- Timeline draws the marker column and the connector; the rail draws what sits in each row. -->
{#snippet railMarker(entry: TimelineEntry)}
  {#each callsFor(entry.id) as call (call.id)}
    {@render marker(call)}
  {/each}
  {#if groupsFor(entry.id).length > 0}
    <span class="cinder-tool-call-rail__marker" aria-hidden="true">
      <span class="cinder-tool-call-rail__dot" data-cinder-faint=""></span>
    </span>
  {/if}
{/snippet}

{#snippet railRow(entry: TimelineEntry)}
  {#each callsFor(entry.id) as call (call.id)}
    {@render callRow(call)}
  {/each}
  {#each groupsFor(entry.id) as items (items[0]?.id)}
    {@render foldedGroup(items)}
  {/each}
{/snippet}

<section
  {...rest}
  bind:this={rootElement}
  class={classNames('cinder-tool-call-rail', className)}
  aria-label={label}
  data-cinder-plain={plain ? '' : undefined}
  data-cinder-running={running ? '' : undefined}
>
  {#if !plain}
    {#if running}
      <p class="cinder-tool-call-rail__summary" data-cinder-running="">
        <span class="cinder-tool-call-rail__summary-marker" aria-hidden="true">
          <Spinner size="sm" variant="arc" />
        </span>
        <span class="cinder-tool-call-rail__summary-text">{words.used(calls.length, true)}</span>
      </p>
    {:else}
      <button
        type="button"
        class="cinder-tool-call-rail__summary"
        aria-expanded={open}
        aria-controls={listId}
        onclick={toggleOpen}
      >
        <span class="cinder-tool-call-rail__summary-marker" aria-hidden="true">
          {#if open}
            <ChevronDown class="cinder-tool-call-rail__chevron" />
          {:else}
            <ChevronRight class="cinder-tool-call-rail__chevron" />
          {/if}
        </span>
        <span class="cinder-tool-call-rail__summary-text">{words.used(calls.length, false)}</span
        >{#if failedCount > 0}
          <span class="cinder-tool-call-rail__count" data-cinder-count="failed">
            <span class="cinder-tool-call-rail__count-dot" aria-hidden="true"></span>
            {words.failed(failedCount)}
          </span>
        {/if}{#if waitingCount > 0}
          <span class="cinder-tool-call-rail__count" data-cinder-count="waiting">
            <span class="cinder-tool-call-rail__count-dot" aria-hidden="true"></span>
            {words.waiting(waitingCount)}
          </span>
        {/if}{#if expiredCount > 0}
          <span class="cinder-tool-call-rail__count" data-cinder-count="expired">
            <span class="cinder-tool-call-rail__count-dot" aria-hidden="true"></span>
            {words.expired(expiredCount)}
          </span>
        {/if}{#if duration !== undefined && duration !== ''}{' '}
          <span class="cinder-tool-call-rail__summary-duration">{duration}</span>
        {/if}
      </button>
    {/if}
  {/if}
  {#if rows.length > 0}
    <Timeline
      id={listId}
      class="cinder-tool-call-rail__list"
      variant="rows"
      {entries}
      marker={railMarker}
      children={railRow}
    />
  {/if}
  {#if anyGroupOpen}
    <div class="cinder-tool-call-rail__fewer">
      <button
        type="button"
        class="cinder-tool-call-rail__link"
        onclick={() => (openedGroups = new Set())}
      >
        {words.showFewer}
      </button>
    </div>
  {/if}
  {#if endLabel !== undefined && endLabel !== ''}
    <p class="cinder-tool-call-rail__end">
      <span class="cinder-tool-call-rail__marker" aria-hidden="true">
        <Check class="cinder-tool-call-rail__end-glyph" />
      </span>
      {endLabel}
    </p>
  {/if}
  {#if footnote !== undefined && footnote !== ''}
    <p class="cinder-tool-call-rail__footnote">{footnote}</p>
  {/if}
</section>
