<script lang="ts" module>
  export type {
    CapabilityGateProps,
    CapabilityGateState,
    CapabilityGateVariant,
  } from './capability-gate.types.ts';

  /** Human-readable default status text per state. */
  const DEFAULT_STATUS_TEXT: Record<string, string> = {
    supported: 'Available',
    unsupported: 'Not supported in this browser',
    'permission-needed': 'Permission required',
    'permission-limited': 'Limited permission',
    'permission-denied': 'Permission was denied',
    loading: 'Checking availability…',
    unavailable: 'Not available',
  };

  /**
   * What a denied gate says when the page supplies no body of its own: a browser remembers a
   * denial, so the only way back is its site settings. A denied gate with no way forward cannot
   * be built by leaving the body out.
   */
  const DEFAULT_RECOVERY_TEXT: Record<string, string> = {
    'permission-denied': 'Allow access in your browser’s site settings, then reload the page.',
  };
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { statusGlyph } from '@lostgradient/foundation/utilities/status-glyph.ts';
  import type { CapabilityGateProps } from './capability-gate.types.ts';
  import '@lostgradient/foundation/components/_label-value.css';
  import '@lostgradient/spinner/components/spinner/spinner.css';
  import './capability-gate.css';

  const KNOWN_STATES = [
    'supported',
    'unsupported',
    'permission-needed',
    'permission-limited',
    'permission-denied',
    'loading',
    'unavailable',
  ] as const;

  let {
    feature,
    // Destructured off `state` to avoid svelte-check treating the bare identifier
    // as the `$state` rune (the public prop name is still `state`).
    state: stateProp,
    variant = 'inline',
    actions,
    onDismiss,
    children,
    class: customClassName,
    ...rest
  }: CapabilityGateProps = $props();

  // Guard the runtime state: a plain-JS or malformed value falls back to
  // `unavailable` (with a dev warning) rather than rendering an unknown
  // data-cinder-state and the raw value as status text.
  const availabilityState = $derived(
    (KNOWN_STATES as readonly string[]).includes(stateProp) ? stateProp : 'unavailable',
  );
  $effect(() => {
    if (!(KNOWN_STATES as readonly string[]).includes(stateProp)) {
      devWarn(
        `CapabilityGate: unknown state "${String(stateProp)}". Expected one of ${KNOWN_STATES.join(', ')}. Falling back to "unavailable".`,
      );
    }
  });

  let visible = $state(true);
  let rootElement: HTMLDivElement | undefined = $state();

  // Re-show the gate when the situation changes (e.g. permission-needed →
  // permission-denied), so a previous dismissal doesn't permanently hide a new,
  // possibly more urgent state. Reads feature + stateProp to track them.
  $effect(() => {
    void feature;
    void stateProp;
    visible = true;
  });

  const statusText = $derived(DEFAULT_STATUS_TEXT[availabilityState] ?? availabilityState);
  const recoveryText = $derived(
    children || actions ? undefined : DEFAULT_RECOVERY_TEXT[availabilityState],
  );
  const isLoading = $derived(availabilityState === 'loading');
  // Only a denial is an error: a browser that lacks a feature is a fact about the browser, told in
  // the neutral info tone so a stack of gates does not paint a capability gap as a failure.
  const isError = $derived(availabilityState === 'permission-denied');
  const isWarning = $derived(
    availabilityState === 'permission-needed' || availabilityState === 'permission-limited',
  );
  const isSuccess = $derived(availabilityState === 'supported');

  const resolvedVariant = $derived(
    isError ? 'error' : isWarning ? 'warning' : isSuccess ? 'success' : 'info',
  );

  // The state's shape: the tint says the same thing, but a gate told apart by tint alone fails
  // anyone who cannot see the hue. A check at loading time would be a lie, so loading has none.
  const Glyph = $derived(
    isLoading ? undefined : statusGlyph(resolvedVariant === 'error' ? 'danger' : resolvedVariant),
  );

  function handleDismiss() {
    // Blur whatever consumer control triggered the dismissal before the gate
    // unmounts, so focus moves to <body> predictably rather than being
    // stranded on a detached node. The consumer owns where focus should land
    // next (e.g. a trigger to re-open the gate) and can set it in
    // `onDismiss` — the component cannot know the right target. Read the
    // active element from the gate's own root node: inside a shadow root,
    // `document.activeElement` is the shadow HOST, not the focused action.
    const rootNode = rootElement?.getRootNode();
    const active =
      rootNode instanceof Document || rootNode instanceof ShadowRoot
        ? rootNode.activeElement
        : document.activeElement;
    if (active instanceof HTMLElement && rootElement?.contains(active)) {
      active.blur();
    }
    visible = false;
    onDismiss?.();
  }
</script>

{#if visible}
  <div
    {...rest}
    bind:this={rootElement}
    class={classNames('cinder-capability-gate', customClassName)}
    data-cinder-state={availabilityState}
    data-cinder-variant={resolvedVariant}
    data-cinder-presentation={variant}
  >
    <!-- Status text announced to assistive technology. aria-busy lives on the
         live region so a loading→ready transition is announced consistently. -->
    <div
      class="cinder-capability-gate__status"
      role="status"
      aria-live="polite"
      aria-busy={isLoading ? 'true' : undefined}
    >
      {#if Glyph}
        <span class="cinder-capability-gate__glyph" aria-hidden="true"><Glyph /></span>
      {:else if isLoading}
        <!-- Decorative: the status region already says "Checking availability…" and carries
             aria-busy, so this is a second, silent cue that something is in progress. -->
        <span
          class="cinder-capability-gate__progress cinder-spinner"
          data-cinder-size="sm"
          aria-hidden="true"
        ></span>
      {/if}
      <span class="cinder-capability-gate__feature cinder-_label-text">{feature}</span>
      <span class="cinder-capability-gate__state-text cinder-_value-text">{statusText}</span>
    </div>

    {#if children}
      <div class="cinder-capability-gate__content">
        {@render children()}
      </div>
    {:else if recoveryText}
      <div class="cinder-capability-gate__content">{recoveryText}</div>
    {/if}

    {#if actions}
      <div class="cinder-capability-gate__actions">
        {@render actions({ dismiss: handleDismiss })}
      </div>
    {/if}
  </div>
{/if}
