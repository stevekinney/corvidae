<script lang="ts">
  import {
    GroupedList,
    GroupedListItem,
    RelativeTime,
    StatusDot,
    Text,
    type GroupedListItemAction,
  } from '@lostgradient/cinder';

  import type { WorkerListProps, WorkerPresentation } from './worker-list.types.ts';
  import {
    acceptsChanges,
    canTakeNewWork,
    defaultWorkerListCopy,
    statusTone,
  } from './worker-list.utilities.ts';

  let {
    label,
    workers,
    selectedWorkerId,
    onSelect,
    onAction,
    copy: copyOverrides,
  }: WorkerListProps = $props();

  const copy = $derived({ ...defaultWorkerListCopy, ...copyOverrides });

  /** Each button keeps the identifier it was built from, so a reordered list never retargets it. */
  function actionsOf(worker: WorkerPresentation): GroupedListItemAction[] {
    if (!acceptsChanges(worker)) return [];
    const workerId = worker.id;
    const named = (action: string) => `${action}, ${worker.name}, ${workerId}`;
    const actions: GroupedListItemAction[] =
      onAction === undefined
        ? []
        : (worker.actions ?? []).map((action) => ({
            label: action.label,
            accessibleName: named(action.label),
            variant: action.primary ? 'primary' : 'secondary',
            changes: true,
            disabled: action.disabledReason !== undefined,
            ...(action.disabledReason === undefined
              ? {}
              : { disabledReason: action.disabledReason }),
            onclick: () => onAction(workerId, action.id),
          }));
    // Last, because the row keys its buttons by position: choosing coming and going must not move
    // a host action under a person's focus.
    if (onSelect !== undefined && canTakeNewWork(worker)) {
      const chosen = workerId === selectedWorkerId;
      actions.push({
        label: copy.choose,
        accessibleName: named(copy.choose),
        changes: true,
        disabled: chosen,
        ...(chosen ? { disabledReason: copy.alreadyChosen } : {}),
        onclick: () => onSelect(workerId),
      });
    }
    return actions;
  }
</script>

<div class="worker-list">
  <GroupedList aria-label={label}>
    {#each workers as worker (worker.id)}
      <GroupedListItem
        aria-label={`${worker.name}, ${worker.id}`}
        data-worker={worker.id}
        data-status={worker.status}
        selected={worker.id === selectedWorkerId}
        actions={actionsOf(worker)}
      >
        {#snippet title()}
          <bdi class="worker-list__text">{worker.name}</bdi>
        {/snippet}
        {#snippet subtitle()}
          <span class="worker-list__text">
            <Text variant="code"><bdi>{worker.id}</bdi></Text>
          </span>
          <StatusDot
            status={statusTone(worker.status)}
            label={copy.statusLabel(worker.status)}
            labelVisible
          />
          <span class="worker-list__text">
            {copy.locationLabel(worker.location.kind)}{#if worker.location.label !== undefined}:
              <bdi>{worker.location.label}</bdi>{/if}
          </span>
          <span class="worker-list__text">
            {#if Number.isFinite(worker.lastSeenAt)}
              {copy.lastSeen}
              <RelativeTime date={worker.lastSeenAt!} seconds inSentence />
            {:else}
              {copy.neverSeen}
            {/if}
          </span>
          <span class="worker-list__text" data-worker-capabilities>
            {#if worker.capabilities === undefined}
              {copy.unknownCapabilities}
            {:else if worker.capabilities.length === 0}
              {copy.noCapabilities}
            {:else}
              {copy.capabilities}:
              {#each worker.capabilities as capability, position (capability.id)}
                {position === 0 ? '' : ', '}<bdi>{capability.label}</bdi>
              {/each}
            {/if}
          </span>
          <span class="worker-list__text" data-worker-eligibility>
            {#if canTakeNewWork(worker)}
              {copy.available}
            {:else}
              {copy.unavailable}:
              <bdi
                >{worker.eligibility?.kind === 'ineligible'
                  ? worker.eligibility.reason
                  : copy.statusReason(worker.status)}</bdi
              >
            {/if}
          </span>
          {#if worker.id === selectedWorkerId}
            <span class="worker-list__text">{copy.chosen}</span>
          {/if}
          {#if worker.readOnly === true}
            <span class="worker-list__text">{copy.readOnly}</span>
          {/if}
        {/snippet}
      </GroupedListItem>
    {/each}
  </GroupedList>
  {#if workers.length === 0}
    <Text as="p" variant="caption">{copy.empty}</Text>
  {/if}
</div>
