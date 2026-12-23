<script lang="ts" module>
  export type { SettingRowProps, SettingRowStatus } from './setting-row.types.ts';
</script>

<script lang="ts">
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';

  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import type { SettingRowProps, SettingRowStatus } from './setting-row.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import '@lostgradient/button/components/button/button.css';
  import '@lostgradient/form-field/components/form-field/form-field.css';
  import './setting-row.css';

  let {
    id,
    label,
    labelAsCaption,
    identifier,
    description,
    descriptionAction,
    warning,
    error,
    status,
    statusLabel,
    onRetry,
    retryLabel = 'Try again',
    loadError,
    required,
    disabled,
    managed,
    controlWidth,
    controlAlign = 'end',
    stacked = false,
    control,
    disclosure,
    class: className,
  }: SettingRowProps = $props();

  const STATUS_WORDS: Record<SettingRowStatus, string> = {
    saving: 'Saving…',
    saved: 'Saved just now',
    restart: 'Applies after restart',
    'saved-restart': 'Saved, waiting for a restart',
    reverted: 'Reverted, in effect now',
  };
</script>

{#snippet keyText()}
  {#if identifier}<span class="cinder-setting-row__identifier">{identifier}</span>{/if}
{/snippet}

{#snippet statusLine()}
  <!-- Always mounted, so a status that appears or changes is announced politely. -->
  <div class="cinder-setting-row__status" role="status">
    {#if status}
      <span class="cinder-setting-row__status-line" data-cinder-status={status}>
        {#if status === 'saving'}
          <LoaderCircle
            size={14}
            aria-hidden="true"
            class="cinder-setting-row__glyph cinder-setting-row__glyph--spinning"
          />
        {:else if status === 'saved'}
          <CircleCheck size={14} aria-hidden="true" class="cinder-setting-row__glyph" />
        {:else if status === 'restart'}
          <RotateCw size={14} aria-hidden="true" class="cinder-setting-row__glyph" />
        {:else if status === 'saved-restart'}
          <span class="cinder-setting-row__dot" aria-hidden="true"></span>
        {/if}
        {statusLabel ?? STATUS_WORDS[status]}
      </span>
    {/if}
  </div>
{/snippet}

{#snippet retryAction()}
  {#if onRetry}
    <button type="button" class="cinder-setting-row__retry" onclick={() => onRetry?.()}>
      {retryLabel}
    </button>
  {/if}
{/snippet}

<div
  class={classNames('cinder-setting-row', className)}
  data-cinder-control-align={controlAlign === 'stretch' ? 'stretch' : undefined}
  data-cinder-stacked={stacked || undefined}
  style={controlWidth === undefined
    ? stacked
      ? '--cinder-setting-row-stack: stacked'
      : undefined
    : `--cinder-setting-row-control-width: ${controlWidth}${stacked ? '; --cinder-setting-row-stack: stacked' : ''}`}
>
  <FormFieldFrame
    {id}
    {label}
    {labelAsCaption}
    {description}
    {descriptionAction}
    warning={loadError || warning}
    warningAction={loadError && !error && onRetry ? retryAction : undefined}
    {error}
    errorAction={onRetry ? retryAction : undefined}
    {required}
    {disabled}
    {managed}
    labelSuffix={identifier ? keyText : undefined}
    message={statusLine}
    class="cinder-setting-row__field"
    {control}
  />
  {#if disclosure}{@render disclosure()}{/if}
</div>
