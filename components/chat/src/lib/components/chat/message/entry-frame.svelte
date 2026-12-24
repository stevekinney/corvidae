<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Collapsible } from '@lostgradient/cinder';
  import type { CollapsibleVariant } from '@lostgradient/cinder';
  import type { ChatLabels } from '../chat-labels.ts';
  import { resolveChatLabels } from '../chat-labels.ts';

  let {
    id,
    label,
    labelClass,
    status,
    triggerClass,
    busy = false,
    busyIndicator = true,
    open = $bindable(false),
    disabled = false,
    onToggle,
    children,
    leadingIcon,
    variant = 'default',
    labels: labelOverrides,
  }: {
    id: string;
    label: string;
    labelClass?: string | undefined;
    status?: string | undefined;
    triggerClass?: string | undefined;
    busy?: boolean;
    /** Draws the pulsing dot while `busy`; the accessible name still says in progress. */
    busyIndicator?: boolean;
    open?: boolean;
    disabled?: boolean;
    onToggle?: ((open: boolean) => void) | undefined;
    children: Snippet;
    leadingIcon?: Snippet | undefined;
    variant?: CollapsibleVariant;
    labels?: Partial<ChatLabels> | undefined;
  } = $props();
  const labels = $derived(resolveChatLabels(labelOverrides));
</script>

<div
  class="chat-entry-frame-shell"
  style={status ? `--_chat-entry-frame-status-length: ${[...status].length}` : undefined}
>
  <Collapsible
    lazy
    bind:open
    trigger={label}
    {leadingIcon}
    idBase={id}
    class="chat-entry-frame"
    animated={false}
    chevron="start"
    triggerClass={`chat-entry-frame__trigger${triggerClass ? ` ${triggerClass}` : ''}`}
    labelClass={labelClass ?? ''}
    {variant}
    triggerAriaLabel={({ open: currentOpen }) =>
      `${currentOpen ? labels.collapse : labels.expand} ${label}${status ? `, ${status}` : busy ? `, ${labels.inProgress}` : ''}`}
    {disabled}
    onOpenChange={(nextOpen) => onToggle?.(nextOpen)}
  >
    {@render children()}
  </Collapsible>
  {#if busy && busyIndicator}<span class="chat-entry-frame__busy" aria-hidden="true"></span>{/if}
  {#if status}<span class="chat-entry-frame__status" aria-hidden="true">{status}</span>{/if}
</div>

<style>
  .chat-entry-frame-shell {
    position: relative;
  }

  .chat-entry-frame-shell :global(.chat-entry-frame:not([data-cinder-variant='flat'])) {
    inline-size: 100%;
    overflow: hidden;
    border: 1px solid var(--_chat-entry-frame-border-color, var(--cinder-border));
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface);
  }

  .chat-entry-frame-shell :global(.chat-entry-frame__trigger) {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    inline-size: 100%;
    min-block-size: var(--cinder-touch-target-min);
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-2) var(--cinder-space-3);
    border: 0;
    background: transparent;
    color: inherit;
    text-align: start;
    cursor: pointer;
  }

  .chat-entry-frame-shell :global(.cinder-collapsible__label) {
    flex: 0 1 auto;
    min-inline-size: 0;
    max-inline-size: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    font-weight: var(--cinder-font-medium);
  }

  /* A standalone disclosure has no status competing for the title's space. */
  @container (width < 13rem) {
    .chat-entry-frame-shell:not(:has(.chat-entry-frame__status))
      :global(.cinder-collapsible__label) {
      white-space: normal;
      overflow-wrap: anywhere;
      text-overflow: clip;
    }
  }

  .chat-entry-frame__status {
    position: absolute;
    white-space: nowrap;
    inset-block-start: calc(var(--cinder-touch-target-min) / 2);
    inset-inline-end: 2.5rem;
    transform: translateY(-50%);
    color: var(--cinder-text-subtle);
    font-size: var(--_cinder-chat-text-xs, var(--cinder-text-xs));
    pointer-events: none;
  }

  .chat-entry-frame__busy {
    position: absolute;
    inset-block-start: calc(var(--cinder-touch-target-min) / 2);
    inset-inline-start: var(--cinder-space-3);
    transform: translateY(-50%);
    display: inline-block;
    inline-size: 0.5rem;
    block-size: 0.5rem;
    border-radius: 50%;
    background: var(--cinder-border-contrast);
    pointer-events: none;
  }

  .chat-entry-frame-shell:has(.chat-entry-frame__busy) :global(.chat-entry-frame__trigger) {
    padding-inline-start: calc(var(--cinder-space-3) + 1rem);
  }

  /* The title gives way to the status, never the other way round: the label stops short of the
     status by the status's own length (in characters, which over-reserves a little because the
     label's type is larger), so a long title ends in an ellipsis and "3 steps" stays whole. The
     2.5rem is the chevron's column, which the status sits to the left of. */
  .chat-entry-frame-shell:has(.chat-entry-frame__status) :global(.cinder-collapsible__trigger) {
    padding-inline-end: calc(
      2.5rem + var(--_chat-entry-frame-status-length, 0) * 1ch + var(--cinder-space-2)
    );
  }

  .chat-entry-frame-shell :global(.cinder-collapsible__chevron) {
    inline-size: 1rem;
    block-size: 1rem;
    margin-inline-start: 0;
    transition: transform var(--cinder-duration-fast) var(--cinder-ease-standard);
  }

  .chat-entry-frame-shell
    :global(.chat-entry-frame:not([data-cinder-variant='flat']) .cinder-collapsible__panel-inner) {
    max-block-size: 16rem;
    overflow: auto;
    padding: var(--cinder-space-3);
    border-block-start: 1px solid var(--cinder-border-muted);
  }
</style>
