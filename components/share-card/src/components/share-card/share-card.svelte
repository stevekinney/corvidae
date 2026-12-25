<script lang="ts" module>
  export type { ShareCardAction, ShareCardProps } from './share-card.types.ts';
</script>

<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import X from '@lucide/svelte/icons/x';
  import Copy from '@lucide/svelte/icons/copy';
  import Share2 from '@lucide/svelte/icons/share-2';

  import { createAttachmentKey } from 'svelte/attachments';

  import { default as Textarea } from '@lostgradient/textarea/components/textarea/index.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import type { ShareCardAction, ShareCardProps } from './share-card.types.ts';
  import { createShareCardField } from './share-card-field.ts';
  import './share-card.css';

  let {
    value,
    title,
    description,
    actions,
    copyLinkLabel = 'Copy link',
    copiedLabel = 'Copied!',
    shareLabel = 'Share',
    confirmDuration = 2000,
    preview,
    class: customClassName,
    ...rest
  }: ShareCardProps = $props();

  // `Input` requires an `id`. ShareCard has no consumer-facing id prop (the
  // value field is unlabelled by a visible <label> — its name comes from
  // `aria-label`), so generate a stable one per instance.
  const valueFieldId = $props.id();

  // The field is a textarea, not a single-line input: a link that does not fit the row wraps onto
  // a second line instead of ending in an ellipsis that hides the part that tells links apart.
  // The attachment reaches the native element through the field's own spread props.
  const { attachment: valueFieldAttachment } = createShareCardField(() => value);
  const valueFieldProps = { [createAttachmentKey()]: valueFieldAttachment };

  // Track which action is in the "copied" state by its key.
  let copiedKey = $state<string | null>(null);
  // The action whose copy just failed. A sighted person sees the button turn to an error face for
  // the same window the copied face shows, so a failed copy is never silent.
  let failedKey = $state<string | null>(null);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let announcement = $state('');

  // Hydration gate. The native-share button depends on `navigator.share`, which
  // only exists in the browser — but gating it on a plain browser check would
  // make the client's first render add a button the server never emitted,
  // producing a hydration mismatch. `$effect` runs only on the client, AFTER
  // hydration, so the server render and the initial client render both omit the
  // button; it appears on the next tick once `hydrated` flips. Matches the
  // toast-region / drawer hydration-gate convention.
  let hydrated = $state(false);
  $effect(() => {
    hydrated = true;
  });

  // Detect native share support. Gated on `hydrated` (not a bare browser flag)
  // so it is always `false` during SSR and the initial hydration render.
  const canNativeShare = $derived(
    hydrated && typeof navigator !== 'undefined' && typeof navigator.share === 'function',
  );

  let announceTimer: ReturnType<typeof setTimeout> | undefined;

  // Clear BOTH transient timers — the copied-state reset AND any pending
  // announcement auto-clear — so a new copy/share cycle never has a stale timer
  // from a previous cycle mutating the current state out from under it.
  function clearTimer() {
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer);
      resetTimer = undefined;
    }
    if (announceTimer !== undefined) {
      clearTimeout(announceTimer);
      announceTimer = undefined;
    }
  }

  // Set a transient announcement that auto-clears to '' after the confirmation
  // window, so a stale message isn't left in the live region and the NEXT
  // announcement (even an identical one) re-fires because the prop transitions
  // through ''. A single write — the live region (VisuallyHiddenLiveRegion) owns
  // the blank-then-set re-announce timing, matching copy-button / media-controls.
  function announce(message: string) {
    if (announceTimer !== undefined) clearTimeout(announceTimer);
    announcement = message;
    announceTimer = setTimeout(() => {
      announcement = '';
    }, confirmDuration);
  }

  async function handleCopy(key: string, text: string, successMessage = copiedLabel) {
    let succeeded = false;
    try {
      succeeded = await copyToClipboard(text);
    } catch {
      succeeded = false;
    }
    if (!succeeded) {
      // Clear any lingering "copied" state from a previous success so a failed
      // attempt doesn't leave a button stuck showing the copied label. Route the
      // failure through announce() so it auto-clears and a second identical
      // failure re-announces (the live region only fires on a change).
      clearTimer();
      copiedKey = null;
      failedKey = key;
      announce('Copy failed');
      resetTimer = setTimeout(() => {
        failedKey = null;
      }, confirmDuration);
      return;
    }
    clearTimer();
    failedKey = null;
    copiedKey = key;
    // The success message is overridable so a fallback copy (after a failed
    // native share) announces the full story rather than overwriting the
    // "Share failed" notice with a bare "Copied!". announce() owns the message
    // lifecycle; resetTimer owns only the copied visual state.
    announce(successMessage);
    resetTimer = setTimeout(() => {
      copiedKey = null;
    }, confirmDuration);
  }

  // Heuristic: an absolute http(s) URL shares as `url`, anything else as `text`.
  function looksLikeUrl(candidate: string): boolean {
    return /^https?:\/\//i.test(candidate.trim());
  }

  function buildShareData(): ShareData {
    const shareData: ShareData = looksLikeUrl(value) ? { url: value } : { text: value };
    if (title) shareData.title = title;
    return shareData;
  }

  async function handleNativeShare() {
    if (!canNativeShare) {
      // Native share unavailable — fall back to copying the value.
      await handleCopy('share-fallback', value);
      return;
    }
    const shareData = buildShareData();
    // Respect navigator.canShare when present so an unsupported payload falls
    // back to copy instead of rejecting.
    if (typeof navigator.canShare === 'function' && !navigator.canShare(shareData)) {
      await handleCopy('share-fallback', value);
      return;
    }
    try {
      await navigator.share(shareData);
      announce('Shared successfully');
    } catch (error) {
      // A user-cancelled share rejects with AbortError — NOT a failure, stay
      // silent. Every other rejection (NotAllowedError, TypeError, platform
      // failure) is real: announce it and fall back to copy so the value is
      // never lost.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      // Announce the full outcome on the fallback copy so the "share failed"
      // notice isn't overwritten by a bare "Copied!".
      await handleCopy('share-fallback', value, 'Share failed. Copied to clipboard instead.');
    }
  }

  // Accessible label for the read-only value region — "Link to share" only when
  // the value actually looks like a URL, otherwise "Text to share".
  const valueRegionLabel = $derived(looksLikeUrl(value) ? 'Link to share' : 'Text to share');

  $effect(() => {
    // clearTimer() clears BOTH resetTimer and announceTimer.
    return () => clearTimer();
  });

  // The action list: explicit `actions` verbatim, else the copy-link default.
  // The default native-share button is NOT in this array — it is rendered by a
  // standalone `{#if !actions && canNativeShare}` in the template. `canNativeShare`
  // only flips true after hydration (it is gated on the `hydrated` $effect), and
  // when the native-share action was instead appended to this reactive array
  // post-hydration, the keyed `{#each}` did not render it. The standalone `{#if}`
  // (matching the drawer hydration convention) renders reliably on the flip.
  const defaultActions: ShareCardAction[] = $derived([
    {
      key: 'copy-link',
      label: copyLinkLabel,
      copyValue: value,
    },
  ]);
  const resolvedActions = $derived(actions ?? defaultActions);
  // The card's own two actions, copy and share, are marks everyone knows, so they are icon buttons
  // with a tooltip. The page's own actions can mean anything, so they keep their words.
  const iconOnly = $derived(actions === undefined);
</script>

<div {...rest} class={classNames('cinder-share-card', customClassName)}>
  {#if preview}
    <div class="cinder-share-card__preview">
      {@render preview()}
    </div>
  {/if}

  {#if title || description}
    <div class="cinder-share-card__meta">
      {#if title}
        <p class="cinder-share-card__title">{title}</p>
      {/if}
      {#if description}
        <p class="cinder-share-card__description">{description}</p>
      {/if}
    </div>
  {/if}

  <!-- Value display: composes the canonical `Textarea` primitive (`variant="code"`, one row to
       start) rather than a raw element. A textarea wraps, so a link wider than the row breaks onto
       a second line instead of ending in an ellipsis that hides the tail that tells links apart
       (`.cinder-share-card__value` adds `overflow-wrap: anywhere` and drops the resize handle).
       `readonly` plus the `onfocus` select-all makes the value keyboard-reachable and easy to
       copy, and a multi-line `value` stays intact on screen and in a native copy. The attachment
       keeps an ambient form's reset from silently reverting this read-only display field.

       The actions sit beside the value they act on, and drop below it when the card is too narrow
       for both. -->
  <div class="cinder-share-card__row">
    <div class="cinder-share-card__field">
      <Textarea
        id={valueFieldId}
        {value}
        rows={1}
        readonly
        variant="code"
        class="cinder-share-card__value"
        title={value}
        aria-label={valueRegionLabel}
        onfocus={(event: FocusEvent & { currentTarget: HTMLTextAreaElement }) =>
          event.currentTarget.select()}
        {...valueFieldProps}
      />
    </div>
    {@render actionsRow()}
  </div>
</div>

{#snippet actionsRow()}
  <div class="cinder-share-card__actions" role="group" aria-label="Share actions">
    {#each resolvedActions as action (action.key)}
      {#if action.key === 'native-share' || action.nativeShareEnabled}
        {@render shareButton(action)}
      {:else}
        {@render copyButton(action)}
      {/if}
    {/each}
    <!-- The default native-share button is gated by a standalone `{#if}` rather
         than pushed into `resolvedActions`, so it reconciles correctly when
         `canNativeShare` flips from false to true after hydration. Only rendered
         in the default surface (no explicit `actions`); a consumer-supplied
         native-share action goes through the `{#each}` above. -->
    {#if !actions && canNativeShare}
      {@render shareButton({ key: 'native-share', label: shareLabel, nativeShareEnabled: true })}
    {/if}
  </div>
{/snippet}

<!-- Native-share button. Reflects the `share-fallback` copied state visually
     (icon + `data-cinder-copied`) so it matches the live-region announcement
     when `handleNativeShare` falls back to a clipboard copy. The accessible
     name (`aria-label`) stays STABLE at `action.label` throughout — it does
     NOT swap to `copiedLabel`. Swapping a focused control's accessible name
     for a transient state risks a second, redundant announcement on top of
     the live region's (some screen readers re-announce a name change on the
     currently-focused element), and it also makes `getByRole(..., { name })`
     unstable mid-interaction. This matches `copy-button.svelte`'s and
     `secret-value-field.svelte`'s canonical model: the live region owns
     transient-success announcements exclusively; the accessible name never
     does. -->
{#snippet shareButton(action: ShareCardAction)}
  {const shareCopied = $derived(copiedKey === 'share-fallback')}
  {const shareFailed = $derived(failedKey === 'share-fallback')}
  <button
    type="button"
    class="cinder-share-card__action"
    data-cinder-action={action.key}
    data-cinder-copied={shareCopied ? '' : undefined}
    data-cinder-failed={shareFailed ? '' : undefined}
    onclick={() => {
      // Honour a consumer onclick (analytics/side-effects) on the native share
      // action too, then run the share. `void` marks the floating promise as
      // intentional (the handler is synchronous).
      action.onclick?.();
      void handleNativeShare();
    }}
    aria-label={action.label}
    title={iconOnly ? action.label : undefined}
    data-cinder-icon-only={iconOnly && !shareFailed ? '' : undefined}
  >
    <!-- `action.labelSnippet`, when present, replaces the plain text with rich visible content. -->
    <span class="cinder-share-card__action-icon" aria-hidden="true">
      {#if shareCopied}
        <Check class="cinder-share-card__icon" />
      {:else if shareFailed}
        <X class="cinder-share-card__icon" />
      {:else}
        <Share2 class="cinder-share-card__icon" />
      {/if}
    </span>
    {#if shareFailed}
      Copy failed
    {:else if iconOnly}
      <!-- A check says it worked, and the live region says so in words. A failure is written out. -->
    {:else if shareCopied}
      {copiedLabel}
    {:else if action.labelSnippet}
      {@render action.labelSnippet()}
    {:else}
      {action.label}
    {/if}
  </button>
{/snippet}

<!-- Copy button. `onclick` is a side-effect callback (e.g. analytics), NOT an
     override — it runs AND the copy still fires when `copyValue` is present. An
     empty string is a legitimate copyValue, so test for `undefined`, not
     truthiness. `aria-label` is `action.label`, STABLE across the copied
     state — see the comment on `shareButton` above for why it never swaps to
     `copiedLabel`. -->
{#snippet copyButton(action: ShareCardAction)}
  <button
    type="button"
    class="cinder-share-card__action"
    data-cinder-action={action.key}
    data-cinder-copied={copiedKey === action.key ? '' : undefined}
    data-cinder-failed={failedKey === action.key ? '' : undefined}
    onclick={() => {
      action.onclick?.();
      if (action.copyValue !== undefined) {
        void handleCopy(action.key, action.copyValue);
      }
    }}
    aria-label={action.label}
    title={iconOnly ? action.label : undefined}
    data-cinder-icon-only={iconOnly && failedKey !== action.key ? '' : undefined}
  >
    <!-- `action.labelSnippet`, when present, replaces the plain text with rich visible content. -->
    <span class="cinder-share-card__action-icon" aria-hidden="true">
      {#if copiedKey === action.key}
        <Check class="cinder-share-card__icon" />
      {:else if failedKey === action.key}
        <X class="cinder-share-card__icon" />
      {:else if action.icon}
        {@render action.icon()}
      {:else}
        <Copy class="cinder-share-card__icon" />
      {/if}
    </span>
    {#if failedKey === action.key}
      Copy failed
    {:else if iconOnly}
      <!-- A check says it worked, and the live region says so in words. A failure is written out. -->
    {:else if copiedKey === action.key}
      {copiedLabel}
    {:else if action.labelSnippet}
      {@render action.labelSnippet()}
    {:else}
      {action.label}
    {/if}
  </button>
{/snippet}

<!-- Announce copy/share outcomes to assistive technology. -->
<VisuallyHiddenLiveRegion message={announcement} />
