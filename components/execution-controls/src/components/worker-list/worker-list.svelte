<script lang="ts">
  import {
    EmptyState,
    GroupedList,
    GroupedListItem,
    RelativeTime,
    StatusDot,
    Text,
    type GroupedListItemAction,
  } from '@lostgradient/cinder';
  import { tick } from 'svelte';

  import { instant, plainText, present } from '../../utilities/display-values.ts';
  import type { WorkerListProps, WorkerPresentation } from './worker-list.types.ts';
  import {
    acceptsChanges,
    canTakeNewWork,
    defaultWorkerListCopy,
    standingOf,
    statusOf,
  } from './worker-list.utilities.ts';
  import './worker-list.css';

  let {
    label,
    workers,
    selectedWorkerId,
    onSelect,
    onAction,
    emptyDescription,
    emptyAction,
    unreportedVisible = true,
    copy: copyOverrides,
  }: WorkerListProps = $props();

  let root: HTMLDivElement | undefined;

  const copy = $derived({ ...defaultWorkerListCopy, ...copyOverrides });

  /**
   * A Worker in words, after `action` when there is one. A name that is blank or only repeats the
   * identifier is left out, so the identifier is said once and no stray comma is left.
   */
  function accessibleName(worker: WorkerPresentation, action = ''): string {
    const id = plainText(worker.id);
    const name = plainText(worker.name);
    return [action, name === id ? '' : name, id].filter(Boolean).join(', ');
  }

  const disabledReason = (reason: string) => plainText(reason) || copy.actionUnavailable;

  /** The host's actions that are drawn: a nameless one is not. */
  const hostActions = (worker: WorkerPresentation) =>
    onAction !== undefined && acceptsChanges(worker) && Array.isArray(worker.actions)
      ? present(worker.actions).filter((action) => plainText(action.label) !== '')
      : [];

  /**
   * Each sentence once, however many of the row's buttons it disables. One that is not about every
   * button starts with the labels of those it is about.
   */
  function reasonLines(buttons: GroupedListItemAction[]) {
    const about = new Map<string, string[]>();
    for (const { disabledReason: reason, label: text } of buttons) {
      if (reason !== undefined) about.set(reason, [...(about.get(reason) ?? []), text]);
    }
    return [...about].map(([reason, labels]) => ({
      reason,
      labels: labels.length < buttons.length ? labels.join(', ') : undefined,
    }));
  }

  /** Whether the row draws a button that chooses it, or says it is chosen. */
  const drawsChoice = (worker: WorkerPresentation) =>
    onSelect !== undefined &&
    acceptsChanges(worker) &&
    (worker.id === selectedWorkerId || canTakeNewWork(worker));

  /**
   * Each button keeps the identifier it was built from and is keyed by it, so neither a reordered
   * list nor a changed action list can retarget a button.
   */
  function actionsOf(worker: WorkerPresentation): GroupedListItemAction[] {
    if (!acceptsChanges(worker)) return [];
    const workerId = worker.id;
    const named = (action: string) => accessibleName(worker, action);
    const occurrences = new Map<string, number>();
    const actions: GroupedListItemAction[] = hostActions(worker).map((action) => {
      const occurrence = occurrences.get(action.id) ?? 0;
      occurrences.set(action.id, occurrence + 1);
      const text = plainText(action.label);
      return {
        key: JSON.stringify(['action', action.id, occurrence]),
        label: text,
        accessibleName: named(text),
        variant: action.destructive ? 'ghost-danger' : action.primary ? 'primary' : 'secondary',
        ...(action.icon === undefined ? {} : { icon: action.icon }),
        changes: true,
        disabled: action.disabledReason !== undefined,
        ...(action.disabledReason === undefined
          ? {}
          : { disabledReason: disabledReason(action.disabledReason) }),
        onclick: () => onAction?.(workerId, action.id),
      };
    });
    if (drawsChoice(worker)) {
      const chosen = workerId === selectedWorkerId;
      const text = chosen ? copy.chosen : copy.choose;
      actions.push({
        key: JSON.stringify(['choose']),
        label: text,
        accessibleName: named(text),
        changes: true,
        disabled: chosen,
        onclick: () => onSelect?.(workerId),
      });
    }
    return actions;
  }

  function availability(worker: WorkerPresentation): string | undefined {
    if (canTakeNewWork(worker)) return copy.available;
    const eligibility = worker.eligibility;
    if (eligibility?.kind === 'ineligible' && plainText(eligibility.reason) !== '') {
      return eligibility.reason;
    }
    if (statusOf(worker) === 'draining') return copy.draining;
    return eligibility == null && !unreportedVisible ? undefined : copy.unavailable;
  }

  // A deliberate copy of foundation's `followRowFocus`: this package is published and foundation is not.
  /** Focuses a row or the list, which is focusable only while it holds focus. */
  function holdFocus(element: Element | null | undefined): void {
    if (!(element instanceof HTMLElement)) return;
    element.setAttribute('tabindex', '-1');
    element.addEventListener('blur', () => element.removeAttribute('tabindex'), { once: true });
    element.focus({ preventScroll: true });
  }

  /**
   * Patching the rows can drop focus: a moved element loses it, and a removed one takes it away.
   * Nothing is done when focus has since gone somewhere else.
   */
  function restoreFocus(focused: Element, row: Element): void {
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    if (!row.isConnected) holdFocus(root?.querySelector('ul') ?? root);
    // The row itself, or a button the same update took out of a row it also moved.
    else if (focused === row || !focused.isConnected) holdFocus(row);
    else if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }

  // Read what holds focus before the rows are patched.
  $effect.pre(() => {
    for (const worker of workers) void worker.id;
    const focused = document.activeElement;
    const row = focused?.closest('[data-worker]');
    if (!focused || !row || !root?.contains(row)) return;
    void tick().then(() => restoreFocus(focused, row));
  });
</script>

<div bind:this={root} class="worker-list">
  {#if workers.length === 0}
    <EmptyState
      title={copy.emptyTitle}
      {...emptyDescription === undefined ? {} : { description: emptyDescription }}
      actions={emptyAction === undefined ? [] : [emptyAction]}
    />
  {:else}
    <GroupedList aria-label={plainText(label)}>
      {#each workers as worker (worker.id)}
        {const status = $derived(statusOf(worker))}
        {const seenAt = $derived(instant(worker.lastSeenAt))}
        {const location = $derived(worker.location)}
        {const capabilities = $derived(
          Array.isArray(worker.capabilities) ? present(worker.capabilities) : undefined,
        )}
        {const labelled = $derived(capabilities?.filter((entry) => plainText(entry.label) !== ''))}
        {const buttons = $derived(actionsOf(worker))}
        {const standing = $derived(standingOf(worker, copy.statusLabel))}
        {const forNewWork = $derived(availability(worker))}
        {const placed = $derived(unreportedVisible || location != null)}
        {const timed = $derived(unreportedVisible || worker.lastSeenAt !== undefined)}
        <GroupedListItem
          aria-label={accessibleName(worker)}
          data-worker={worker.id}
          data-status={status}
          selected={worker.id === selectedWorkerId}
          actions={buttons}
        >
          {#snippet title()}
            <span class="worker-list__line">
              {#if plainText(worker.name) !== ''}
                <span class="worker-list__name">
                  <Text as="div" clamp={2}><bdi>{worker.name}</bdi></Text>
                </span>
              {/if}
              <span class="worker-list__piece" data-worker-identifier>
                <Text variant="code"><bdi>{worker.id}</bdi></Text>
              </span>
            </span>
          {/snippet}
          {#snippet subtitle()}
            <span class="worker-list__line" data-worker-standing>
              <StatusDot status={standing.tone} label={standing.label} labelVisible />
              {#if forNewWork !== undefined}
                <span class="worker-list__piece"><bdi>{forNewWork}</bdi></span>
              {/if}
              {#if worker.id === selectedWorkerId && !drawsChoice(worker)}
                <span class="worker-list__piece">{copy.chosen}</span>
              {/if}
            </span>
            {#if placed || timed || worker.readOnly === true}
              <span class="worker-list__line" data-worker-place>
                {#if placed}
                  <span class="worker-list__piece">
                    {copy.locationLabel(
                      location?.kind ?? 'unknown',
                    )}{#if plainText(location?.label) !== ''},
                      <bdi>{location?.label}</bdi>{/if}
                  </span>
                {/if}
                {#if timed}
                  <span class="worker-list__piece">
                    {#if seenAt !== undefined}
                      {copy.lastSeen}
                      <RelativeTime date={seenAt} seconds inSentence />
                    {:else if worker.lastSeenAt === undefined}
                      {copy.neverSeen}
                    {:else}
                      {copy.unknownLastSeen}
                    {/if}
                  </span>
                {/if}
                {#if worker.readOnly === true}
                  <span class="worker-list__piece">{copy.readOnly}</span>
                {/if}
              </span>
            {/if}
            {#if labelled !== undefined && labelled.length > 0}
              <span class="worker-list__line" data-worker-capabilities>
                <span class="worker-list__piece">
                  {copy.capabilities}:
                  {#each labelled as capability, position}
                    {position === 0 ? '' : ', '}<bdi>{capability.label}</bdi>
                  {/each}
                </span>
              </span>
            {:else if capabilities?.length === 0}
              <span class="worker-list__line" data-worker-capabilities>{copy.noCapabilities}</span>
            {:else if capabilities === undefined && status === 'connected' && unreportedVisible}
              <span class="worker-list__line" data-worker-capabilities>
                {copy.unknownCapabilities}
              </span>
            {/if}
            <!-- Each button already carries its reason as its description, so this copy is for
              the eye alone. -->
            {#each reasonLines(buttons) as line (line.reason)}
              <span class="worker-list__line" data-worker-disabled-reason aria-hidden="true">
                <span class="worker-list__piece">
                  {#if line.labels !== undefined}<bdi>{line.labels}</bdi>:{' '}{/if}<bdi
                    >{line.reason}</bdi
                  >
                </span>
              </span>
            {/each}
          {/snippet}
        </GroupedListItem>
      {/each}
    </GroupedList>
  {/if}
</div>
