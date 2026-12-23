<script lang="ts" module>
  export type { PreviewPanelProps, PreviewPanelStatus } from './preview-panel.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import StatusDot from '@lostgradient/status-dot/components/status-dot/status-dot.svelte';
  import type { StatusDotStatus } from '@lostgradient/status-dot/components/status-dot/status-dot.types.ts';
  import type { PreviewPanelProps, PreviewPanelStatus } from './preview-panel.types.ts';
  import './preview-panel.css';

  // The status is drawn as a dot and a word, so it is never colour alone and never bare lowercase.
  const STATUS_DOTS: Record<PreviewPanelStatus, { status: StatusDotStatus; label: string }> = {
    idle: { status: 'neutral', label: 'Idle' },
    loading: { status: 'pending', label: 'Loading' },
    ready: { status: 'success', label: 'Ready' },
    warning: { status: 'warning', label: 'Warning' },
    error: { status: 'danger', label: 'Error' },
    empty: { status: 'neutral', label: 'Empty' },
  };

  let {
    title,
    status = 'idle',
    leading,
    actions,
    tabs,
    children,
    footer,
    class: customClassName,
    ...rest
  }: PreviewPanelProps = $props();

  const titleId = $props.id();
  const error = $derived(status === 'error');
  // An unknown status from an untyped caller falls back to the idle dot rather than throwing.
  const statusDot = $derived(
    Object.hasOwn(STATUS_DOTS, status) ? STATUS_DOTS[status] : STATUS_DOTS.idle,
  );
</script>

<div
  {...rest}
  class={classNames('cinder-preview-panel', customClassName)}
  data-cinder-status={status}
  aria-labelledby={titleId}
  role={error ? 'alert' : undefined}
>
  <header class="cinder-preview-panel__header">
    {#if leading}
      <div class="cinder-preview-panel__leading">
        {@render leading()}
      </div>
    {/if}
    <h2 id={titleId} class="cinder-preview-panel__title">{title}</h2>
    <span class="cinder-preview-panel__status">
      <StatusDot status={statusDot.status} label={statusDot.label} size="sm" />
    </span>
    {#if actions}
      <div class="cinder-preview-panel__actions">
        {@render actions()}
      </div>
    {/if}
  </header>

  {#if tabs}
    <div class="cinder-preview-panel__tabs">
      {@render tabs()}
    </div>
  {/if}

  <div class="cinder-preview-panel__body">
    {@render children()}
  </div>

  {#if footer}
    <footer class="cinder-preview-panel__footer">
      {@render footer()}
    </footer>
  {/if}
</div>
