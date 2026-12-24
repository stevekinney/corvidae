<script lang="ts" module>
  export type { InlineConfirmProps } from './inline-confirm.types.ts';
</script>

<script lang="ts">
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { onDestroy, tick, untrack } from 'svelte';
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import { X } from '@lostgradient/foundation/components/icons/index.ts';
  import { pushEscapeHandler } from '@lostgradient/foundation/_internal/overlay.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { InlineConfirmProps } from './inline-confirm.types.ts';
  import './inline-confirm.css';

  /**
   * How many characters wider than the resting words an armed face may be and still be drawn (and
   * reserved) in full, when the host also gave a shorter one: "Press again to refund" is 8 more
   * than "Refund $42.00" and keeps its words, and 15 more than "Approve", which gets "Press again".
   */
  const ARMED_FACE_GROWTH_LIMIT = 10;

  let {
    prompt,
    confirmLabel,
    cancelLabel = 'Cancel',
    destructive = false,
    flush = false,
    open = $bindable(false),
    onOpenChange,
    onConfirm,
    onCancel,
    class: className,
    children,
    presentation = 'strip',
    armed = $bindable(false),
    requestKey,
    disabled = false,
    blocked = false,
    mutating = false,
    requiresSecondPress = true,
    ariaDisabled,
    armedLabel,
    armedFace,
    armedFaceNarrow,
    armedHint,
    armedEscapeHint,
    loading = false,
    loadingLabel,
    ariaDescribedBy,
    hintClass,
    hintId,
  }: InlineConfirmProps = $props();
  let root: HTMLElement | null = $state(null);
  let trigger: HTMLElement | null = $state(null);
  let releaseEscape: (() => void) | null = null;
  let wasOpen = false;
  // How the user last interacted, so moving focus to the dismissing X shows a focus ring
  // after a keyboard activation and not after a click. Tracked for the whole
  // time the component is mounted, because the input that OPENS the strip
  // happens before it renders.
  let lastInputWasKeyboard = false;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseArmEscape: (() => void) | null = null;
  let previousRequestKey = untrack(() => requestKey);

  function disarm(): void {
    if (armTimer !== undefined) clearTimeout(armTimer);
    armTimer = undefined;
    releaseArmEscape?.();
    releaseArmEscape = null;
    armed = false;
  }

  function arm(): void {
    // A parent may have cleared the bindable `armed` value. Clear any old resources before a
    // fresh arm so an externally disarmed action can never inherit its prior timer or Escape hook.
    disarm();
    armed = true;
    armTimer = setTimeout(disarm, 3_000);
    releaseArmEscape = pushEscapeHandler((event) => {
      event.preventDefault();
      disarm();
    });
  }

  $effect(() => {
    if (presentation !== 'two-press' || armed) return;
    if (armTimer !== undefined || releaseArmEscape !== null) disarm();
  });

  $effect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.altKey && !event.ctrlKey) lastInputWasKeyboard = true;
    };
    const onPointerdown = () => {
      lastInputWasKeyboard = false;
    };
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener('pointerdown', onPointerdown, true);
    return () => {
      document.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('pointerdown', onPointerdown, true);
    };
  });

  $effect(() => {
    if (presentation !== 'two-press' || requestKey === previousRequestKey) return;
    previousRequestKey = requestKey;
    disarm();
  });

  $effect(() => {
    if (presentation === 'two-press' && (disabled || blocked || loading)) disarm();
  });

  $effect(() => {
    if (presentation === 'two-press' || open === wasOpen) return;
    wasOpen = open;
    if (open) {
      trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      releaseEscape = pushEscapeHandler((event) => {
        event.preventDefault();
        cancel();
      });
      void tick().then(() =>
        root
          ?.querySelector<HTMLElement>('[data-cinder-inline-cancel]')
          ?.focus({ preventScroll: true, focusVisible: lastInputWasKeyboard }),
      );
    } else {
      releaseEscape?.();
      releaseEscape = null;
      restoreTriggerFocus();
    }
  });

  onDestroy(() => {
    disarm();
    releaseEscape?.();
    releaseEscape = null;
    restoreTriggerFocus();
  });

  function restoreTriggerFocus(): void {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = null;
  }

  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  function cancel(): void {
    setOpen(false);
    onCancel?.();
  }
  function confirm(): void {
    setOpen(false);
    onConfirm?.();
  }

  const armedText = $derived(armedLabel ?? `Press again to ${confirmLabel.toLowerCase()}`);
  // The words drawn on the armed button: `armedFace` when the host gave a shorter one, else the
  // whole armed label. The accessible name stays the whole label (a face that is the start of it
  // keeps the visible words inside the name).
  const longWords = $derived(armedFace ?? armedText);
  const narrowFits = $derived(
    armedFaceNarrow !== undefined &&
      armedFaceNarrow.length < longWords.length &&
      longWords.startsWith(armedFaceNarrow),
  );
  // The long face is drawn, and reserved, only where it is not much wider than the resting words:
  // "Press again to refund" after "Refund $42.00" is, but after "Approve" it would stand one word
  // in a pill half as wide again. Then the short face is the face at every width. The text is
  // measured in characters (the button's own width is not known before it is drawn).
  const longFits = $derived(
    !narrowFits || longWords.length - confirmLabel.length <= ARMED_FACE_GROWTH_LIMIT,
  );
  const armedWords = $derived(
    longFits || armedFaceNarrow === undefined ? longWords : armedFaceNarrow,
  );
  const twoPressLabel = $derived(
    loading ? (loadingLabel ?? confirmLabel) : armed ? armedWords : confirmLabel,
  );
  // The button is as wide as the longer of its two faces at rest and armed, so arming changes the
  // words and nothing around them: the armed face stands where the resting one did and a
  // neighbour in the row never moves. The other face is reserved by the label's generated content.
  const reservedLabel = $derived(
    loading || !requiresSecondPress ? undefined : armed ? confirmLabel : armedWords,
  );
  // The shorter face a host can switch to in a narrow place, which must be the start of the face:
  // the rest of it ("to refund" after "Press again") is its own box the host hides, and the host
  // reserves the short words instead of the long ones. Both faces are the same words, so the
  // button's text is the whole face and the name keeps it whole.
  const narrowWords = $derived(narrowFits && longFits ? armedFaceNarrow : undefined);
  const reservedNarrow = $derived(
    reservedLabel !== undefined && !armed && narrowWords !== undefined ? narrowWords : undefined,
  );

  function pressTwoPressAction(): void {
    if (disabled || blocked || loading) return;
    if (requiresSecondPress && !armed) {
      arm();
      return;
    }
    disarm();
    onConfirm?.();
  }
</script>

{#if presentation === 'two-press'}
  <span
    class={classNames('cinder-inline-confirm__two-press', className)}
    data-cinder-armed={armed ? '' : undefined}
  >
    <Button
      variant={destructive || armed ? 'danger' : 'primary'}
      size="sm"
      {mutating}
      disabled={disabled || loading}
      {loading}
      {...ariaDisabled || blocked ? { 'aria-disabled': 'true' } : {}}
      {...loadingLabel !== undefined ? { loadingStatus: loadingLabel } : {}}
      {...ariaDescribedBy !== undefined ? { 'aria-describedby': ariaDescribedBy } : {}}
      aria-label={loading ? undefined : armed ? armedText : confirmLabel}
      onclick={pressTwoPressAction}
    >
      <span
        class="cinder-button__label"
        data-cinder-reserve={reservedLabel}
        data-cinder-reserve-narrow={reservedNarrow}
        >{#if armed && !loading && narrowWords !== undefined}{narrowWords}<span
            class="cinder-inline-confirm__face-more">{armedWords.slice(narrowWords.length)}</span
          >{:else}{twoPressLabel}{/if}</span
      >
    </Button>
    {#if armed && armedHint !== undefined}
      <span
        id={hintId}
        class={classNames('cinder-inline-confirm__two-press-hint', hintClass)}
        role="status"
      >
        {armedHint}
        {#if armedEscapeHint !== undefined}
          <span class="cinder-inline-confirm__armed-escape">
            {' '}{armedEscapeHint}
          </span>
        {/if}
      </span>
    {/if}
  </span>
{:else if open}
  <div
    bind:this={root}
    class={classNames('cinder-inline-confirm', className)}
    data-cinder-destructive={destructive ? '' : undefined}
    data-cinder-flush={flush ? '' : undefined}
    role="group"
    aria-label={prompt ?? confirmLabel}
  >
    <p class="cinder-inline-confirm__prompt">
      {#if destructive}
        <TriangleAlert class="cinder-icon-sm cinder-inline-confirm__glyph" aria-hidden="true" />
      {/if}
      <span>{prompt}</span>
    </p>
    {@render children?.()}
    <div class="cinder-inline-confirm__actions">
      <!-- An icon-only X dismisses (COR-2825), so the confirm action is the strip's one labelled
           button and keeps the trailing edge. It is a secondary button, with an edge of its own,
           so it reads as a control and not as a stray mark. `cancelLabel` is its accessible name. -->
      <Button
        variant="secondary"
        size="sm"
        iconOnly
        data-cinder-inline-cancel
        onclick={cancel}
        label={cancelLabel}
      >
        <X aria-hidden="true" />
      </Button>
      <Button
        variant={destructive ? 'danger' : 'primary'}
        size="sm"
        onclick={confirm}
        label={confirmLabel}
      ></Button>
    </div>
  </div>
{/if}
