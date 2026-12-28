<script lang="ts" module>
  const VARIANT_LABEL = {
    neutral: 'Notice',
    info: 'Information',
    success: 'Success',
    warning: 'Warning',
    danger: 'Error',
    feature: 'Announcement',
  } as const;

  export type { BannerPreset, BannerProps, BannerVariant } from './banner.types.ts';
</script>

<script lang="ts">
  import type { BannerProps, BannerVariant } from './banner.types.ts';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Unplug from '@lucide/svelte/icons/unplug';
  import WifiOff from '@lucide/svelte/icons/wifi-off';
  import { tick } from 'svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { bannerPresetCopy, type BannerPreset } from './banner-presets.ts';
  import RelativeTime from '@lostgradient/relative-time/components/relative-time/relative-time.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { isInsideClosedDetails } from '@lostgradient/foundation/utilities/focus.ts';
  import { statusGlyph } from '@lostgradient/foundation/utilities/status-glyph.ts';
  import '@lostgradient/foundation/components/_dismiss-button.css';
  import '@lostgradient/foundation/components/_status-surface.css';
  import './banner.css';

  const FOCUSABLE_SELECTOR =
    'details > summary:first-of-type, button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  /** The tone, accessible name, glyph and retry prominence each preset fixes. */
  const PRESETS: Record<
    BannerPreset,
    {
      variant: BannerVariant;
      label: string;
      glyph?: 'offline' | 'connection';
      primaryRetry?: boolean;
    }
  > = {
    offline: { variant: 'warning', label: 'Connection problem', glyph: 'offline' },
    unreachable: { variant: 'warning', label: 'Connection problem', glyph: 'connection' },
    stopped: {
      variant: 'warning',
      label: 'Connection problem',
      glyph: 'connection',
      primaryRetry: true,
    },
    'out-of-date': {
      variant: 'warning',
      label: 'Connection problem',
      glyph: 'connection',
      primaryRetry: true,
    },
    'refresh-failed': { variant: 'warning', label: 'Refresh problem' },
    restarting: { variant: 'info', label: 'Restart status' },
    reconnecting: { variant: 'info', label: 'Restart status' },
    'restart-failed': { variant: 'warning', label: 'Restart status' },
    'back-online': { variant: 'success', label: 'Connection restored' },
  };

  /** Presets that never offer Try again, with or without `onRetry`. */
  const WITHOUT_RETRY: readonly BannerPreset[] = ['restarting', 'restart-failed', 'back-online'];

  let {
    variant = 'info',
    dismissible = true,
    onDismiss,
    preset,
    onRetry,
    retryLabel,
    retryVariant,
    dataUpdatedAt,
    staleDataLabel = 'Showing data from',
    subject,
    retryInSeconds,
    attempt,
    maxAttempts,
    consequence,
    timeZone,
    title,
    titleLayout,
    icon,
    art,
    sticky = false,
    stackActions = false,
    onRestart,
    onOpenHealth,
    healthHref,
    class: className,
    children,
    actions,
    ...rest
  }: BannerProps = $props();

  const generatedId = $props.id();
  const titleId = `${generatedId}-title`;

  let visible = $state(true);
  let rootElement: HTMLDivElement | undefined = $state();

  async function handleDismiss() {
    if (!visible) return;
    const focusTarget = rootElement ? resolveFocusTarget(rootElement) : null;
    visible = false;
    await tick();
    if (focusTarget?.isConnected) focusTarget.focus();
    onDismiss?.();
  }

  function resolveFocusTarget(bannerElement: HTMLElement): HTMLElement | null {
    const bannerDocument = bannerElement.ownerDocument;
    const activeElement = bannerDocument.activeElement;
    if (!(activeElement instanceof HTMLElement) || !bannerElement.contains(activeElement)) {
      return null;
    }
    return findFocusTarget(bannerElement, bannerDocument, activeElement);
  }

  function findFocusTarget(
    bannerElement: HTMLElement,
    bannerDocument: Document,
    activeElement: HTMLElement,
  ): HTMLElement {
    const candidates = Array.from(
      bannerDocument.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter(
      (element) =>
        element !== activeElement &&
        !bannerElement.contains(element) &&
        !element.hidden &&
        element.getAttribute('aria-hidden') !== 'true' &&
        !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
        !isInsideClosedDetails(element),
    );

    const next = candidates.find((element) =>
      Boolean(bannerElement.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const previous = candidates.findLast((element) =>
      Boolean(bannerElement.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING),
    );

    return next ?? previous ?? bannerDocument.body;
  }

  // Strip live-region attributes from rest so a consumer cannot turn a
  // persistent landmark banner back into an assertive announcement (which
  // would defeat the role="region" design — see banner.a11y.md). `aria-busy`
  // is intentionally NOT stripped: it is a status flag, not a live-region
  // attribute, and is valid on `role="region"` to signal that banner
  // content is updating.
  const restWithoutLiveRegion = $derived.by(() => {
    const {
      'aria-live': _ariaLive,
      'aria-atomic': _ariaAtomic,
      'aria-relevant': _ariaRelevant,
      ...filtered
    } = rest;
    return filtered;
  });

  const presetConfiguration = $derived(preset ? PRESETS[preset] : undefined);
  const resolvedVariant = $derived(presetConfiguration?.variant ?? variant);
  const isFeature = $derived(resolvedVariant === 'feature');
  // A status banner draws its variant's glyph unless the page passes `icon={false}`, so severity
  // never rests on the tint alone; a neutral or feature banner has none of its own.
  const StatusGlyph = $derived(statusGlyph(resolvedVariant));
  // A feature banner is named by its own title, unless the page names it another way.
  const namedByTitle = $derived(isFeature && Boolean(title) && !rest['aria-label']);
  const ariaLabelledBy = $derived(rest['aria-labelledby'] ?? (namedByTitle ? titleId : undefined));
  const ariaLabel = $derived(
    ariaLabelledBy
      ? undefined
      : (rest['aria-label'] ??
          presetConfiguration?.label ??
          VARIANT_LABEL[resolvedVariant] ??
          VARIANT_LABEL.info),
  );

  // A preset writes its own words unless the page passes children, which replace them.
  const generated = $derived(
    preset !== undefined && children === undefined
      ? bannerPresetCopy(preset, {
          asOf: dataUpdatedAt,
          subject,
          retryInSeconds,
          attempt,
          maxAttempts,
          consequence,
          timeZone,
          title,
        })
      : undefined,
  );
  const resolvedTitle = $derived(generated?.title ?? title);
  const resolvedTitleLayout = $derived(titleLayout ?? (preset ? 'inline' : 'stacked'));
  // The age of the data reads as a relative notice only where the words are the page's own.
  const showsStaleNotice = $derived(dataUpdatedAt !== undefined && generated === undefined);
  const resolvedDismissible = $derived(preset ? false : dismissible);
  // One word for asking again everywhere, the same as ErrorState's and LoadMore's (COR-2489).
  const resolvedRetryLabel = $derived(retryLabel ?? 'Try again');
  const resolvedRetryVariant = $derived(
    retryVariant ?? (presetConfiguration?.primaryRetry ? 'primary' : 'secondary'),
  );
  const showsRetry = $derived(
    onRetry !== undefined && (preset === undefined || !WITHOUT_RETRY.includes(preset)),
  );
  const showsRestartActions = $derived(preset === 'restart-failed');
  const hasActions = $derived(showsRetry || showsRestartActions || actions !== undefined);
</script>

{#snippet retryIcon()}
  <RefreshCw size={14} aria-hidden="true" />
{/snippet}

{#snippet message()}
  {#if isFeature && art}
    <span class="cinder-banner__art" aria-hidden="true">{@render art()}</span>
  {:else if typeof icon === 'function' || (icon !== false && !isFeature && (presetConfiguration?.glyph || StatusGlyph))}
    <span class="cinder-banner__icon" aria-hidden="true">
      {#if typeof icon === 'function'}
        {@render icon()}
      {:else if presetConfiguration?.glyph === 'offline'}
        <WifiOff size={16} aria-hidden="true" />
      {:else if presetConfiguration?.glyph === 'connection'}
        <Unplug size={16} aria-hidden="true" />
      {:else if StatusGlyph}
        <StatusGlyph size={16} aria-hidden="true" />
      {/if}
    </span>
  {/if}

  <div class="cinder-banner__content">
    {#if resolvedTitle}
      <strong
        id={isFeature ? titleId : undefined}
        class="cinder-banner__title"
        data-cinder-title-layout={resolvedTitleLayout}>{resolvedTitle}</strong
      >{' '}
    {/if}
    {#if generated}
      <span class="cinder-banner__text">{generated.text}</span>
    {:else if children && resolvedTitle}
      <span class="cinder-banner__text">{@render children()}</span>
    {:else if children}
      {@render children()}
    {/if}
    {#if showsStaleNotice && dataUpdatedAt !== undefined}
      <span class="cinder-banner__stale"
        >{staleDataLabel} <RelativeTime date={dataUpdatedAt} /></span
      >
    {/if}
  </div>
{/snippet}

{#if visible}
  <div
    bind:this={rootElement}
    {...restWithoutLiveRegion}
    class={classNames(
      'cinder-banner',
      !isFeature && 'cinder-_status-surface',
      !isFeature && 'cinder-_status-surface-border',
      className,
    )}
    data-cinder-variant={resolvedVariant}
    data-cinder-preset={preset}
    data-cinder-sticky={sticky ? 'true' : undefined}
    role="region"
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledBy}
  >
    {#if isFeature}
      {@render message()}
    {:else}
      <div class="cinder-banner__message">{@render message()}</div>
    {/if}

    {#if hasActions}
      <div class="cinder-banner__actions" data-cinder-stacked={stackActions ? 'true' : undefined}>
        {#if showsRetry}
          <Button
            variant={resolvedRetryVariant}
            size="sm"
            label={resolvedRetryLabel}
            leadingIcon={retryIcon}
            onclick={() => onRetry?.()}
          />
        {/if}
        {#if showsRestartActions}
          {#if healthHref}
            <Button variant="secondary" size="sm" label="Open Health" href={healthHref} />
          {:else}
            <Button
              variant="secondary"
              size="sm"
              label="Open Health"
              onclick={() => onOpenHealth?.()}
            />
          {/if}
          <Button variant="primary" size="sm" label="Restart again" onclick={() => onRestart?.()} />
        {/if}
        {#if actions}
          {@render actions()}
        {/if}
      </div>
    {/if}

    <!-- The dismiss button is last in the document at every width and every variant, and the
         layout keeps it last on screen too (the trailing end of the row, or of the actions' row
         when a feature banner stacks), so focus never jumps backwards. -->
    {@render dismissButton()}
  </div>
{/if}

{#snippet dismissButton()}
  {#if resolvedDismissible}
    <button
      type="button"
      class="cinder-_dismiss-button cinder-banner__dismiss"
      onclick={handleDismiss}
      aria-label="Dismiss banner"
    >
      <svg
        class="cinder-banner__dismiss-icon"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z"
        />
      </svg>
    </button>
  {/if}
{/snippet}
