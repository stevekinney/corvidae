<script lang="ts">
  import {
    GroupedList,
    GroupedListItem,
    InlineLoading,
    RadioGroup,
    StatusDot,
    Text,
    type GroupedListItemAction,
  } from '@lostgradient/cinder';
  import { tick } from 'svelte';

  import type {
    ModelConnectionPickerProps,
    ModelConnectionPresentation,
    ModelConnectionStatus,
  } from './model-connection-picker.types.ts';
  import {
    defaultModelConnectionPickerCopy,
    modelRows,
  } from './model-connection-picker.utilities.ts';
  import './model-connection-picker.css';

  let {
    label,
    connections,
    selected,
    onSelect,
    onAction,
    selectionDisabledReason,
    copy: copyOverrides,
  }: ModelConnectionPickerProps = $props();

  const uid = $props.id();
  let root = $state<HTMLElement>();

  const copy = $derived({ ...defaultModelConnectionPickerCopy, ...copyOverrides });
  const readOnlyReason = $derived(
    selectionDisabledReason ?? (onSelect === undefined ? copy.readOnly : undefined),
  );
  const missingConnection = $derived(
    selected !== undefined &&
      !connections.some((connection) => connection.id === selected.connectionId),
  );

  const groupName = (connectionId: string) => `${uid}-${connectionId}`;

  function dotStatus(status: ModelConnectionStatus): 'success' | 'warning' | 'neutral' {
    if (status.kind === 'connected') return 'success';
    if (status.kind === 'disconnected' && status.failure !== 'reauthorize') return 'neutral';
    return 'warning';
  }

  function actionsOf(connection: ModelConnectionPresentation): GroupedListItemAction[] {
    if (onAction === undefined) return [];
    return (connection.actions ?? []).map((action) => ({
      label: action.label,
      accessibleName: `${action.label}, ${connection.providerName}, ${connection.accountLabel}`,
      variant: action.primary ? 'primary' : 'secondary',
      disabled: action.disabledReason !== undefined,
      ...(action.disabledReason === undefined ? {} : { disabledReason: action.disabledReason }),
      onclick: () => onAction(connection.id, action.id),
    }));
  }

  async function choose(connectionId: string, modelId: string): Promise<void> {
    onSelect?.({ connectionId, modelId });
    await tick();
    // The browser has already checked the clicked radio. A host that kept its selection has
    // nothing to re-render, so put every radio back to what `selected` says.
    for (const input of root?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []) {
      input.checked =
        selected !== undefined &&
        input.name === groupName(selected.connectionId) &&
        input.value === selected.modelId;
    }
  }
</script>

<div bind:this={root} class="model-connection-picker" role="group" aria-label={label}>
  {#if missingConnection && selected !== undefined}
    <StatusDot
      status="warning"
      label={copy.missingConnection(selected.label ?? selected.modelId)}
      labelVisible
    />
  {/if}
  {#each connections as connection, position (connection.id)}
    {const name = $derived(`${connection.providerName}, ${connection.accountLabel}`)}
    {const detail = $derived(connection.statusDetail ?? copy.statusDetail(connection.status))}
    {const rows = $derived(modelRows(connection, selected, copy))}
    {const blocked = $derived(
      connection.status.kind === 'connected' ? undefined : copy.connectionUnavailable,
    )}
    {const description = $derived(readOnlyReason ?? blocked)}
    <div
      class="model-connection-picker__connection"
      role="group"
      aria-label={name}
      data-connection={connection.id}
      data-status={connection.status.kind}
    >
      <GroupedList aria-label={name}>
        <GroupedListItem actions={actionsOf(connection)} actionsTogether>
          {#snippet title()}
            <span class="model-connection-picker__text">{connection.providerName}</span>
          {/snippet}
          {#snippet subtitle()}
            {#if connection.status.kind === 'pending'}
              <InlineLoading status="active" description={copy.statusLabel(connection.status)} />
            {:else}
              <StatusDot
                status={dotStatus(connection.status)}
                label={copy.statusLabel(connection.status)}
                labelVisible
              />
            {/if}
            <span class="model-connection-picker__text">{connection.accountLabel}</span>
            {#if detail !== undefined}
              <span class="model-connection-picker__text">{detail}</span>
            {/if}
          {/snippet}
        </GroupedListItem>
      </GroupedList>
      {#if rows.length > 0}
        <div class="model-connection-picker__models">
          <RadioGroup
            name={groupName(connection.id)}
            label={copy.modelsLabel(connection.providerName, connection.accountLabel)}
            {...description === undefined ? {} : { description }}
            bind:value={
              () => (selected?.connectionId === connection.id ? selected.modelId : ''),
              (next) => void choose(connection.id, next)
            }
          >
            {#each rows as row, index (row.id)}
              <RadioGroup.Option
                id={`${uid}-${position}-${index}`}
                value={row.id}
                label={row.label}
                disabled={description !== undefined || row.reason !== undefined}
                {...row.reason === undefined ? {} : { description: row.reason }}
              />
            {/each}
          </RadioGroup>
        </div>
      {:else if connection.status.kind === 'connected'}
        <div class="model-connection-picker__models">
          <Text as="p" variant="caption">{copy.noModels}</Text>
        </div>
      {/if}
    </div>
  {/each}
</div>
