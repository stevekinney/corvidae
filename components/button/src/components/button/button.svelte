<script lang="ts" module>
  export type { ButtonProps, ButtonSize, ButtonVariant } from './button.types.ts';
</script>

<script lang="ts">
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';

  import {
    getActionEmphasisContext,
    resolveActionSize,
    resolveActionVariant,
  } from '@lostgradient/foundation/_internal/action-emphasis-context.ts';
  import { getButtonGroupContext } from '../../_internal/button-group-context.ts';
  import { CONTROL_SIZE_NAMES } from '@lostgradient/foundation/_internal/control-size-names.ts';
  import {
    getStaleRegionContext,
    isStaleInert,
    mergeDescribedBy,
  } from '@lostgradient/foundation/_internal/stale-region-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import ShortcutHint from '@lostgradient/shortcut-hint/components/shortcut-hint/shortcut-hint.svelte';
  import type { ButtonProps } from './button.types.ts';
  import './button.css';

  // Destructured props let the Phase 4 analyzer read names + defaults straight off the AST.
  // `...rest` carries the remaining native HTML attributes through to the underlying element.
  //
  // ARIA + onclick are destructured explicitly because:
  //  - Leaving them in `rest` would cause Svelte's spread to render our internally-computed
  //    values LAST, clobbering any consumer-provided aria-disabled / aria-busy. Destructuring
  //    gives us control of the resolved value per attribute.
  //  - `onclick` must be wrapped during `loading` so the consumer handler doesn't fire — just
  //    stripping `href` blocks navigation but the click event still bubbles.
  const {
    variant = 'soft',
    size = 'md',
    fullWidth = false,
    touchFace = false,
    loading = false,
    loadingStatus,
    loadingWidth = 'hold',
    mutating = false,
    iconOnly = false,
    quiet = false,
    flush = false,
    leadingIcon,
    trailingIcon,
    shortcut,
    children,
    label,
    class: customClassName,
    href,
    onclick: consumerOnClick,
    'aria-disabled': consumerAriaDisabled,
    'aria-busy': consumerAriaBusy,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-expanded': ariaExpanded,
    'aria-controls': ariaControls,
    'aria-haspopup': ariaHaspopup,
    'aria-describedby': consumerDescribedBy,
    ...rest
  }: ButtonProps = $props();

  // Read during initialization (works identically during SSR) so the
  // connected-corner styling attribute is present in the very first markup a
  // <ButtonGroup> ancestor's Button children produce — see
  // button-group-context.ts and COR-459. `undefined` outside any group.
  const buttonGroupContext = getButtonGroupContext();
  const buttonGroupItemAttribute = buttonGroupContext?.groupId;

  // Prop-derived values must use `$derived` so they update when the consumer flips a prop
  // (most importantly `loading`) after the initial render.
  // A page header with a full-page error under it draws its primary buttons as secondary, so the
  // error's own "Try again" is the only primary on the page.
  const actionEmphasis = getActionEmphasisContext();
  const resolvedVariant = $derived(resolveActionVariant(actionEmphasis, variant));
  // Inside a header's actions every button draws at `xs`, so the header keeps its title's height.
  const resolvedSize = $derived(resolveActionSize(actionEmphasis, size));
  const mergedClassName = $derived(
    classNames(
      'cinder-button',
      `button-variant-${resolvedVariant}`,
      `button-size-${CONTROL_SIZE_NAMES[resolvedSize]}`,
      customClassName,
    ),
  );
  const dataAttributes = $derived({
    'data-cinder-compact': actionEmphasis?.compact === true ? '' : undefined,
    'data-cinder-full-width': fullWidth ? '' : undefined,
    // Compact header actions ignore touchFace so they keep the header's height.
    'data-cinder-touch-face':
      touchFace && actionEmphasis?.compact !== true
        ? touchFace === 'always'
          ? 'always'
          : ''
        : undefined,
    'data-cinder-loading': loading ? '' : undefined,
    'data-cinder-loading-grows': loading && loadingWidth === 'grow' ? '' : undefined,
    'data-cinder-icon-only': iconOnly ? '' : undefined,
    'data-cinder-quiet': quiet && iconOnly && resolvedVariant === 'ghost' ? '' : undefined,
    'data-cinder-flush':
      flush && !iconOnly && String(resolvedVariant).startsWith('ghost') ? '' : undefined,
  });

  // While loading, a button is busy, not unavailable: `aria-busy` is forced to 'true' and
  // `aria-disabled` is left as the consumer passed it. A submit button marked unavailable needs a
  // visible reason, and a save in flight has none to give (Loupe UI-097, COR-3506). The native
  // `disabled` attribute is not set either, so the button stays in the tab order and focus stays
  // where it was when the press started. `handleClick` ignores the press. A loading link has no
  // `href` and no tab stop, so it is unavailable and says so.
  //
  // A button that changes something (`mutating`) under a stale `<StaleRegion>` is inert the same
  // way: `aria-disabled`, still focusable, and described by the region's reason. When the region
  // stops being stale the button returns by itself.
  const staleRegion = getStaleRegionContext();
  const staleInert = $derived(isStaleInert(staleRegion, mutating));
  const resolvedAriaDisabled = $derived(
    staleInert || (loading && href !== undefined) ? 'true' : consumerAriaDisabled,
  );
  const resolvedDescribedBy = $derived(
    mergeDescribedBy(consumerDescribedBy, staleInert ? staleRegion?.reasonId : undefined),
  );
  // A button that is loading, or aria-disabled because the page says why, is focusable but does
  // nothing: the press is ignored, whoever set the attribute.
  const inert = $derived(
    loading || resolvedAriaDisabled === true || resolvedAriaDisabled === 'true',
  );

  // Loading keeps the button as wide as it was just before when its words stay the same: the
  // spinner takes the leading icon's place (or sits ahead of the label, using the button's own
  // padding), so the box does not grow and the layout around it does not move. `$effect.pre`
  // runs before the DOM update, so the box is still the resting width on the render that flips
  // `loading`. When the same update also changes the words and the new ones do not fit
  // the old width ("Create" becomes "Creating…"), the pin is let go so the label never spills
  // over the border.
  /**
   * The button's border-box width, fractional and in layout pixels. `offsetWidth` rounds: the
   * words of "Save changes" are 82.4px wide, `offsetWidth` says 82, and a pin 0.4px short of its
   * words makes the label wrap, so "changes" drops to a second line. `getBoundingClientRect` is fractional but scaled by a transform or `zoom`, which
   * pins a box that is too small. The computed width is neither, though it is printed with three
   * decimals, so it is rounded up to the 1/64px a layout works in: the pin is never short of the
   * words. A browser without layout (no computed width) falls back to `offsetWidth`.
   */
  function layoutWidth(target: HTMLElement): number {
    const computed = Number.parseFloat(getComputedStyle(target).width);
    return Number.isFinite(computed) && computed > 0
      ? Math.ceil(computed * 64) / 64
      : target.offsetWidth;
  }
  let element = $state<HTMLElement | null>(null);
  let restingWidth = $state<number | undefined>(undefined);
  let restingText: string | undefined;
  let pinReleased = $state(false);
  const lockedInlineSize = $derived(
    restingWidth === undefined || pinReleased ? undefined : `${restingWidth}px`,
  );
  $effect.pre(() => {
    if (!loading) {
      restingWidth = undefined;
      restingText = undefined;
      pinReleased = false;
      return;
    }
    // A button that grows while it loads holds no width: it takes the spinner and its words.
    if (restingWidth === undefined && element && !fullWidth && loadingWidth === 'hold') {
      const measured = layoutWidth(element);
      if (measured > 0) {
        restingWidth = measured;
        restingText = element.textContent ?? '';
      }
    }
  });
  $effect(() => {
    // Read after the DOM has updated, and again whenever the words change while loading.
    void label;
    void children;
    if (!loading || restingWidth === undefined || !element || pinReleased) return;
    if ((element.textContent ?? '') === restingText) return;
    // The words changed with `loading`. Shorter words (Test connection, Testing…) still fit the
    // pinned width, so it holds; longer ones (Create, Creating…) would spill over the border, so
    // the pin is let go and the button takes the width its content needs.
    const pinned = element.style.inlineSize;
    element.style.inlineSize = '';
    const needed = layoutWidth(element);
    element.style.inlineSize = pinned;
    if (needed > restingWidth) pinReleased = true;
  });
  const resolvedAriaBusy = $derived(loading ? 'true' : consumerAriaBusy);

  // Normalize ARIA label props: an empty string `aria-label=""` suppresses text-content fallback
  // in the accessible-name computation (ARIA spec §4.3) without providing a name. Convert empty
  // strings to `undefined` so the DOM attribute is omitted and the fallback (sr-only label text,
  // or button text content) remains the accessible name. Guards and sr-only suppression use the
  // normalized values for consistency.
  const resolvedAriaLabel = $derived(
    typeof ariaLabel === 'string' && ariaLabel.trim().length > 0 ? ariaLabel : undefined,
  );
  const resolvedAriaLabelledBy = $derived(
    typeof ariaLabelledBy === 'string' && ariaLabelledBy.trim().length > 0
      ? ariaLabelledBy
      : undefined,
  );

  // `rest` is typed as the union of both branches' attribute sets minus the keys we
  // destructured. TypeScript can't narrow a destructured remainder per branch, so each
  // template arm casts `rest` to the attribute shape its element actually accepts. The cast
  // is safe because the `#if href !== undefined` discriminant has already chosen the branch.
  // Keep the casts derived so the template spreads follow consumer prop changes.
  const anchorAttributes = $derived(
    rest as Omit<
      HTMLAnchorAttributes,
      | 'class'
      | 'href'
      | 'tabindex'
      | 'onclick'
      | 'aria-disabled'
      | 'aria-busy'
      | 'aria-label'
      | 'aria-labelledby'
      | 'aria-expanded'
      | 'aria-controls'
      | 'aria-haspopup'
      | 'aria-describedby'
    >,
  );
  const buttonAttributes = $derived(
    rest as Omit<
      HTMLButtonAttributes,
      | 'class'
      | 'type'
      | 'disabled'
      | 'onclick'
      | 'aria-disabled'
      | 'aria-busy'
      | 'aria-label'
      | 'aria-labelledby'
      | 'aria-expanded'
      | 'aria-controls'
      | 'aria-haspopup'
      | 'aria-describedby'
    >,
  );

  // Branch-specific prop reads stay `$derived` because they extract a *value* off `rest`
  // (a property access snapshots, unlike the spread of `rest` itself which re-reads the
  // reactive proxy). Keeping these derived ensures consumer `tabindex` / `type` / `disabled`
  // changes after mount still propagate to the rendered attributes.
  const anchorTabIndex = $derived(
    (rest as { tabindex?: HTMLAnchorAttributes['tabindex'] }).tabindex,
  );
  const buttonType = $derived((rest as { type?: HTMLButtonAttributes['type'] }).type);
  const buttonDisabled = $derived((rest as { disabled?: boolean }).disabled ?? false);

  type ButtonOrAnchorClickHandler = (
    event: MouseEvent & {
      currentTarget: EventTarget & (HTMLButtonElement | HTMLAnchorElement);
    },
  ) => void;

  /**
   * Wrap the consumer's onclick so it doesn't fire while the button is inert (loading, or
   * `aria-disabled`). `preventDefault()` blocks
   * the browser's default navigation on anchor left-clicks; stripping `href` in the template
   * (for every inert anchor, whoever set `aria-disabled`) handles middle-click, Ctrl-click,
   * "Open in new tab" and drag. Not calling `stopPropagation()` on
   * purpose — unrelated ancestor handlers (analytics, form listeners) should still see the
   * event; only the consumer's own button handler is skipped.
   */
  function handleClick(
    event: MouseEvent & {
      currentTarget: EventTarget & (HTMLButtonElement | HTMLAnchorElement);
    },
  ): void {
    if (inert) {
      event.preventDefault();
      return;
    }
    if (typeof consumerOnClick === 'function') {
      (consumerOnClick as ButtonOrAnchorClickHandler)(event);
    }
  }

  // Dev-mode guards. devWarn no-ops in production (bundler DCE strips the call when DEV=false).
  // Guards run reactively so prop changes after mount also surface issues.
  const hasExplicitName = $derived(
    (typeof label === 'string' && label.trim().length > 0) ||
      resolvedAriaLabel !== undefined ||
      resolvedAriaLabelledBy !== undefined,
  );

  $effect(() => {
    // Guard 1 — Updated baseline: warn when the button has no accessible name at all.
    // Use the normalized resolved values so an empty aria-label="" doesn't falsely satisfy the check.
    if (!hasExplicitName && !children) {
      devWarn(
        '[cinder/Button] rendered without an accessible name — pass a non-empty `label`, `children`, `aria-label`, or `aria-labelledby`.',
      );
    }

    // Guard 2 — icon-only accessible name: children alone does not count because it may be a
    // non-text SVG. Requires aria-label, aria-labelledby, or a non-empty label string.
    if (iconOnly && !hasExplicitName) {
      devWarn(
        '[cinder/Button] iconOnly=true requires aria-label, aria-labelledby, or a non-empty label.',
      );
    }

    // Guard 3 — icon-only visual: a blank square is a real UI failure, not just an a11y issue.
    if (iconOnly && !leadingIcon && !trailingIcon && !children) {
      devWarn(
        '[cinder/Button] iconOnly=true requires a visible icon — pass leadingIcon, trailingIcon, or children.',
      );
    }

    // Guard 4 — a destructive icon-only button has nothing but its glyph to say so, so an icon
    // named delete, remove or discard that is not in a danger variant sits beside an Edit icon
    // looking identical (Loupe audit round four).
    const iconName = (resolvedAriaLabel ?? (typeof label === 'string' ? label : '')).trim();
    if (
      iconOnly &&
      /\b(delete|remove|discard)\b/i.test(iconName) &&
      !['danger', 'soft-danger', 'ghost-danger'].includes(resolvedVariant)
    ) {
      devWarn(
        `[cinder/Button] the icon-only button "${iconName}" is destructive: use variant="ghost-danger", "soft-danger" or "danger" so it reads differently from its neighbours.`,
      );
    }
  });
</script>

{#snippet buttonContent()}
  {#if leadingIcon}
    <span class="cinder-button__icon cinder-button__icon--leading" aria-hidden="true"
      >{@render leadingIcon()}</span
    >
  {/if}
  {#if iconOnly}
    {#if !resolvedAriaLabel && !resolvedAriaLabelledBy && label}
      <span class="cinder-sr-only">{label}</span>
    {/if}
    {#if children}
      <span class="cinder-button__icon" aria-hidden="true">{@render children()}</span>
    {/if}
  {:else if children}
    {@render children()}
  {:else if label}
    <!-- The words sit in their own box so a long label wraps inside the button instead of
         widening it; the text is still the button's content, so the accessible name keeps every
         word. -->
    <span class="cinder-button__label">{label}</span>
  {/if}
  {#if trailingIcon}
    <span class="cinder-button__icon cinder-button__icon--trailing" aria-hidden="true"
      >{@render trailingIcon()}</span
    >
  {/if}
  {#if shortcut !== undefined && !iconOnly}
    <span class="cinder-button__shortcut" aria-hidden="true">
      <ShortcutHint keys={Array.isArray(shortcut) ? shortcut : [shortcut]} />
    </span>
  {/if}
{/snippet}

{#if href !== undefined}
  <a
    bind:this={element}
    {...anchorAttributes}
    href={inert ? undefined : href}
    role={inert && !loading ? 'link' : undefined}
    tabindex={loading ? -1 : inert ? 0 : anchorTabIndex}
    class={mergedClassName}
    {...dataAttributes}
    data-cinder-button-group-item={buttonGroupItemAttribute}
    data-cinder-hit-target="44"
    style:inline-size={lockedInlineSize}
    aria-disabled={resolvedAriaDisabled}
    aria-busy={resolvedAriaBusy}
    aria-label={resolvedAriaLabel}
    aria-labelledby={resolvedAriaLabelledBy}
    aria-expanded={ariaExpanded}
    aria-controls={ariaControls}
    aria-haspopup={ariaHaspopup}
    aria-describedby={resolvedDescribedBy}
    onclick={handleClick}
  >
    {@render buttonContent()}
  </a>
{:else}
  <button
    bind:this={element}
    {...buttonAttributes}
    type={buttonType ?? 'button'}
    class={mergedClassName}
    {...dataAttributes}
    data-cinder-button-group-item={buttonGroupItemAttribute}
    data-cinder-hit-target="44"
    style:inline-size={lockedInlineSize}
    disabled={buttonDisabled}
    aria-disabled={resolvedAriaDisabled}
    aria-busy={resolvedAriaBusy}
    aria-label={resolvedAriaLabel}
    aria-labelledby={resolvedAriaLabelledBy}
    aria-expanded={ariaExpanded}
    aria-controls={ariaControls}
    aria-haspopup={ariaHaspopup}
    aria-describedby={resolvedDescribedBy}
    onclick={handleClick}
  >
    {@render buttonContent()}
  </button>
{/if}
{#if loadingStatus !== undefined}
  <!-- Always mounted once the prop is given, so the live region is registered before its text
       is set: a freshly mounted aria-live node is not reliably announced. A sibling of the
       button, never inside it, so the status is not folded into the button's accessible name. -->
  <span class="cinder-sr-only" role="status" aria-live="polite" data-cinder-button-status
    >{loading ? loadingStatus : ''}</span
  >
{/if}
