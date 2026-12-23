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

  import type { WorkerListProps, WorkerPresentation } from './worker-list.types.ts';
  import {
    acceptsChanges,
    canTakeNewWork,
    defaultWorkerListCopy,
    instant,
    nameKey,
    plainText,
    statusOf,
    statusTone,
  } from './worker-list.utilities.ts';

  let {
    label,
    workers,
    selectedWorkerId,
    onSelect,
    onAction,
    emptyDescription,
    emptyAction,
    copy: copyOverrides,
  }: WorkerListProps = $props();

  let root: HTMLDivElement | undefined;

  const copy = $derived({ ...defaultWorkerListCopy, ...copyOverrides });

  /** The names more than one listed Worker carries, which need their identifiers beside them. */
  const repeatedNames = $derived.by(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const worker of workers) {
      const key = nameKey(worker.name);
      if (seen.has(key)) repeated.add(key);
      seen.add(key);
    }
    return repeated;
  });

  /** The parts of a name that are there, so a blank one leaves no stray comma. */
  const accessibleName = (...parts: string[]) => parts.map(plainText).filter(Boolean).join(', ');

  const disabledReason = (reason: string) => plainText(reason) || copy.actionUnavailable;

  const hostActions = (worker: WorkerPresentation) =>
    onAction !== undefined && acceptsChanges(worker) && Array.isArray(worker.actions)
      ? worker.actions
      : [];

  /** Each sentence once, however many of the row's actions it disables. */
  const disabledReasons = (worker: WorkerPresentation) => [
    ...new Set(
      hostActions(worker).flatMap((action) =>
        action.disabledReason === undefined ? [] : [disabledReason(action.disabledReason)],
      ),
    ),
  ];

  /**
   * Each button keeps the identifier it was built from and is keyed by it, so neither a reordered
   * list nor a changed action list can retarget a button.
   */
  function actionsOf(worker: WorkerPresentation): GroupedListItemAction[] {
    if (!acceptsChanges(worker)) return [];
    const workerId = worker.id;
    const named = (action: string) => accessibleName(action, worker.name, workerId);
    const occurrences = new Map<string, number>();
    const actions: GroupedListItemAction[] = hostActions(worker).map((action) => {
      const occurrence = occurrences.get(action.id) ?? 0;
      occurrences.set(action.id, occurrence + 1);
      const text = plainText(action.label);
      return {
        key: JSON.stringify(['action', action.id, occurrence]),
        label: text,
        accessibleName: named(text),
        variant: action.primary ? 'primary' : 'secondary',
        changes: true,
        disabled: action.disabledReason !== undefined,
        ...(action.disabledReason === undefined
          ? {}
          : { disabledReason: disabledReason(action.disabledReason) }),
        onclick: () => onAction?.(workerId, action.id),
      };
    });
    const chosen = workerId === selectedWorkerId;
    if (onSelect !== undefined && (chosen || canTakeNewWork(worker))) {
      const text = chosen ? copy.chosen : copy.choose;
      actions.push({
        key: JSON.stringify(['choose']),
        label: text,
        accessibleName: named(text),
        changes: true,
        disabled: chosen,
        ...(chosen ? { disabledReason: copy.alreadyChosen } : {}),
        onclick: () => onSelect(workerId),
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
    return statusOf(worker) === 'draining' ? copy.draining : copy.unavailable;
  }

  /** A removed row takes focus with it; the list it was in takes it instead. */
  function focusListIfRemoved(row: Element): void {
    if (row.isConnected) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const target = root?.querySelector('ul') ?? root;
    if (target === undefined) return;
    target.setAttribute('tabindex', '-1');
    target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
    target.focus();
  }

  // Read which row holds focus before the rows are patched.
  $effect.pre(() => {
    for (const worker of workers) void worker.id;
    const row = document.activeElement?.closest('[data-worker]');
    if (!row || !root?.contains(row)) return;
    void tick().then(() => focusListIfRemoved(row));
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
        {@const status = statusOf(worker)}
        {@const seenAt = instant(worker.lastSeenAt)}
        {@const location = worker.location}
        {@const capabilities = Array.isArray(worker.capabilities) ? worker.capabilities : undefined}
        {@const labelled = capabilities?.filter((entry) => plainText(entry.label) !== '')}
        <GroupedListItem
          aria-label={accessibleName(worker.name, worker.id)}
          data-worker={worker.id}
          data-status={status}
          selected={worker.id === selectedWorkerId}
          actions={actionsOf(worker)}
        >
          {#snippet title()}
            <span class="worker-list__line">
              <span class="worker-list__name">
                <Text as="div" clamp={2}><bdi>{worker.name}</bdi></Text>
              </span>
              {#if plainText(worker.name) === '' || repeatedNames.has(nameKey(worker.name))}
                <span class="worker-list__piece" data-worker-identifier>
                  <Text variant="code"><bdi>{worker.id}</bdi></Text>
                </span>
              {/if}
            </span>
          {/snippet}
          {#snippet subtitle()}
            <span class="worker-list__line" data-worker-standing>
              <StatusDot
                status={statusTone(status)}
                label={copy.statusLabel(status)}
                labelVisible
              />
              <span class="worker-list__piece"><bdi>{availability(worker)}</bdi></span>
            </span>
            <span class="worker-list__line" data-worker-place>
              <span class="worker-list__piece">
                {copy.locationLabel(
                  location?.kind ?? 'unknown',
                )}{#if plainText(location?.label) !== ''},
                  <bdi>{location.label}</bdi>{/if}
              </span>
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
              {#if worker.readOnly === true}
                <span class="worker-list__piece">{copy.readOnly}</span>
              {/if}
            </span>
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
            {:else if capabilities === undefined && status === 'connected'}
              <span class="worker-list__line" data-worker-capabilities>
                {copy.unknownCapabilities}
              </span>
            {/if}
            <!-- Each button already carries its reason as its description, so this copy is for
              the eye alone. -->
            {#each disabledReasons(worker) as reason (reason)}
              <span class="worker-list__line" data-worker-disabled-reason aria-hidden="true">
                <bdi>{reason}</bdi>
              </span>
            {/each}
          {/snippet}
        </GroupedListItem>
      {/each}
    </GroupedList>
  {/if}
</div>
