<script lang="ts" module>
  export type { BreadcrumbItem, BreadcrumbsProps } from './breadcrumbs.types.ts';
</script>

<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import { untrack } from 'svelte';

  import {
    PHONE_VIEWPORT_BREAKPOINT,
    readViewportBreakpoint,
  } from '@lostgradient/foundation/_internal/viewport-below.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Popover from '@lostgradient/popover/components/popover/popover.svelte';
  import { phoneFormStyle } from './breadcrumbs-phone-form.ts';
  import type { BreadcrumbsProps } from './breadcrumbs.types.ts';
  import './breadcrumbs.css';

  let {
    items,
    separator = '/',
    label = 'Breadcrumb',
    overflow = 'truncate',
    collapseBelow,
    phoneLayout = 'inline',
    backLabel = 'Back to {label}',
    maxVisible,
    overflowLabel = 'Show earlier pages',
    onOverflowNavigate,
    class: className,
    ...rest
  }: BreadcrumbsProps = $props();

  // Below `collapseBelow` the trail is a back link to the parent plus the current page. Both forms
  // are in the markup, server HTML included, and a viewport query in CSS shows one of them, so the
  // first paint is already the right form and nothing moves at hydration. The hidden form is
  // `display: none`, so the accessibility tree holds one form at a time. The default length's rules
  // are in `breadcrumbs.css`; any other length brings the same rules in a `<style>` of its own.
  const phoneBelow = $derived(
    readViewportBreakpoint(
      collapseBelow ?? (overflow === 'wrap' ? false : PHONE_VIEWPORT_BREAKPOINT),
      'Breadcrumbs',
      'collapseBelow',
    ),
  );
  const phoneFormCss = $derived(
    phoneBelow === undefined || phoneBelow === PHONE_VIEWPORT_BREAKPOINT
      ? undefined
      : phoneFormStyle(phoneBelow),
  );

  const parent = $derived(items.length > 1 ? items[items.length - 2] : undefined);
  const backName = $derived(
    parent === undefined ? undefined : backLabel.replaceAll('{label}', parent.label),
  );

  // The trail's own width, which a container query cannot report to script. Unset until measured,
  // so server markup and the first paint show every ancestor.
  let trailWidth = $state<number | undefined>(undefined);
  // How many of the earliest ancestors the measured fit has folded away. A trail folds an ancestor
  // only when it does not fit: after each render the effect below checks whether a crumb's words
  // are cut and, if so, folds one more, so every crumb keeps its whole label while room remains.
  let measuredFold = $state(0);
  let list = $state<HTMLOListElement | null>(null);
  let fitKey = '';
  const hiddenCount = $derived.by(() => {
    const ancestors = items.length - 1;
    if (maxVisible !== undefined) {
      if (!Number.isInteger(maxVisible) || maxVisible < 0) {
        throw new Error('Breadcrumbs maxVisible must be a whole number of zero or more.');
      }
      // The ancestors that fold away are the earliest ones: the nearest keep their place.
      return Math.max(0, ancestors - Math.min(maxVisible, ancestors));
    }
    return overflow === 'wrap' ? 0 : Math.max(0, Math.min(measuredFold, ancestors));
  });
  const hiddenItems = $derived(items.slice(0, hiddenCount));
  const visibleItems = $derived(items.slice(hiddenCount));

  function cutWords(trail: HTMLOListElement, selector: string): boolean {
    const crumbs = trail.querySelectorAll<HTMLElement>(selector);
    return [...crumbs].some((crumb) => crumb.scrollWidth > crumb.clientWidth + 1);
  }

  $effect(() => {
    const trail = list;
    if (trail === null || maxVisible !== undefined || overflow === 'wrap') return;
    const key = `${trailWidth}:${items.map((item) => item.label).join('\u0000')}`;
    if (key !== fitKey) {
      fitKey = key;
      // A new trail or a new width starts again from the whole trail.
      if (untrack(() => measuredFold) !== 0) {
        measuredFold = 0;
        return;
      }
    }
    const folded = measuredFold;
    if (folded >= items.length - 1) return;
    // A cut current page folds the earlier ancestors, never its parent: it gives way before the
    // parent does (it ends in an ellipsis). Its popover trigger keeps one line by design.
    if (
      cutWords(trail, '.cinder-breadcrumbs__link-label, .cinder-breadcrumbs__link') ||
      (folded < items.length - 2 && cutWords(trail, 'span.cinder-breadcrumbs__current'))
    ) {
      measuredFold = folded + 1;
    }
  });
  let overflowOpen = $state(false);
  let overflowTrigger = $state<HTMLButtonElement | null>(null);
  let backLink = $state<HTMLAnchorElement | null>(null);
  let overflowList = $state<HTMLUListElement | null>(null);

  // The phone form hides the "…" item in CSS, and the menu it opens is portaled outside the trail,
  // so a menu left open when the viewport narrows would float over a trigger that is no longer
  // drawn. It closes once its trigger has no box. A trigger that turns `display: none` resizes to
  // nothing, which is what the observer reports.
  $effect(() => {
    const trigger = overflowTrigger;
    if (!overflowOpen || trigger === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (trigger.getClientRects().length > 0) return;
      // Popover hands focus back to its trigger as it closes, but a trigger that is not drawn
      // cannot take it, so focus would fall to the page. While focus is in the menu or on the
      // trigger, the phone form's back link takes it first; Popover's later attempt to focus the
      // hidden trigger then does nothing.
      const active = document.activeElement;
      const focusInMenu =
        active !== null &&
        overflowList !== null &&
        (overflowList.contains(active) || active.contains(overflowList));
      if (active === null || active === document.body || active === trigger || focusInMenu) {
        backLink?.focus();
      }
      overflowOpen = false;
    });
    observer.observe(trigger);
    return () => observer.disconnect();
  });

  // The current entry opens a popover when it asks for one, such as a long title's full text.
  let popoverOpen = $state(false);
  let triggerElement = $state<HTMLButtonElement | null>(null);
</script>

<nav
  {...rest}
  class={classNames('cinder-breadcrumbs', className)}
  aria-label={label}
  data-cinder-overflow={overflow === 'wrap' ? overflow : undefined}
  data-cinder-phone-below={phoneBelow}
  data-cinder-phone-layout={phoneLayout}
  bind:clientWidth={trailWidth}
>
  {#if phoneFormCss !== undefined}
    <svelte:element this={"style"}>{phoneFormCss}</svelte:element>
  {/if}
  {#if phoneBelow !== undefined && parent?.href !== undefined}
    <a
      bind:this={backLink}
      class="cinder-breadcrumbs__back"
      href={parent.href}
      aria-label={backName}
    >
      <ChevronLeft class="cinder-breadcrumbs__back-icon" aria-hidden="true" />
      <span
        class={classNames(
          'cinder-breadcrumbs__back-label',
          parent.monospace && 'cinder-breadcrumbs__monospace',
        )}
      >
        {parent.label}
      </span>
    </a>
    <!-- The inline phone form separates the back link and the current page as the full trail does. -->
    <span
      class="cinder-breadcrumbs__separator cinder-breadcrumbs__back-separator"
      aria-hidden="true"
    >
      {#if typeof separator === 'string'}
        {separator}
      {:else}
        {@render separator()}
      {/if}
    </span>
  {/if}
  <ol bind:this={list} class="cinder-breadcrumbs__list">
    <!--
      Key is `href`/`label` (the closest thing to a stable identity a breadcrumb
      has) with `index` always appended. `index` alone is already unique per
      render, so prefixing it — followed by a delimiter no numeral can contain —
      makes the whole key unique regardless of what `href`/`label` contain,
      including two entries that legitimately share an `href` (e.g. repeated
      section-landing links) or the href-less current-page entry.
    -->
    {#if hiddenItems.length > 0}
      <li class="cinder-breadcrumbs__item cinder-breadcrumbs__item--overflow">
        <button
          type="button"
          bind:this={overflowTrigger}
          class="cinder-breadcrumbs__overflow"
          aria-label={overflowLabel}
          aria-haspopup="true"
          aria-expanded={overflowOpen}
          onclick={() => (overflowOpen = !overflowOpen)}
        >
          <span aria-hidden="true">…</span>
        </button>
        <Popover bind:open={overflowOpen} triggerRef={overflowTrigger} label={overflowLabel}>
          <ul bind:this={overflowList} class="cinder-breadcrumbs__overflow-list">
            {#each hiddenItems as hidden (`${hidden.href ?? hidden.label}`)}
              <li>
                <a
                  class={classNames(
                    'cinder-breadcrumbs__overflow-link',
                    hidden.monospace && 'cinder-breadcrumbs__monospace',
                  )}
                  href={hidden.href}
                  onclick={(event) => {
                    overflowOpen = false;
                    onOverflowNavigate?.(hidden, event);
                  }}>{hidden.label}</a
                >
              </li>
            {/each}
          </ul>
        </Popover>
        <span class="cinder-breadcrumbs__separator" aria-hidden="true">
          {#if typeof separator === 'string'}
            {separator}
          {:else}
            {@render separator()}
          {/if}
        </span>
      </li>
    {/if}
    {#each visibleItems as item, index (`${hiddenCount + index}:${item.href ?? item.label}`)}
      {const isLast = $derived(index === visibleItems.length - 1)}
      <li class="cinder-breadcrumbs__item">
        {#if isLast && item.popover !== undefined}
          <!-- Current page with a popover: the full label is also available in the popover. -->
          <button
            type="button"
            bind:this={triggerElement}
            aria-current="page"
            class={classNames(
              'cinder-breadcrumbs__current cinder-breadcrumbs__trigger',
              item.monospace && 'cinder-breadcrumbs__monospace',
            )}
            onclick={() => (popoverOpen = !popoverOpen)}
          >
            <span class="cinder-breadcrumbs__trigger-label">{item.label}</span>
            <ChevronDown class="cinder-breadcrumbs__trigger-icon" aria-hidden="true" />
          </button>
          <Popover
            bind:open={popoverOpen}
            triggerRef={triggerElement}
            label={item.label}
            focusManagement="preserve"
          >
            {#if item.popover === true}
              <p
                class={classNames(
                  'cinder-breadcrumbs__popover-text',
                  item.monospace && 'cinder-breadcrumbs__monospace',
                )}
              >
                {item.label}
              </p>
            {:else}
              {@render item.popover()}
            {/if}
          </Popover>
        {:else if isLast}
          <!-- Current page: rendered as plain text, not a link. -->
          <span
            aria-current="page"
            class={classNames(
              'cinder-breadcrumbs__current',
              item.monospace && 'cinder-breadcrumbs__monospace',
            )}
          >
            {item.label}
          </span>
        {:else}
          <a
            class={classNames(
              'cinder-breadcrumbs__link',
              item.monospace && 'cinder-breadcrumbs__monospace',
            )}
            href={item.href}
          >
            <span class="cinder-breadcrumbs__link-label">{item.label}</span>
          </a>
          <span class="cinder-breadcrumbs__separator" aria-hidden="true">
            {#if typeof separator === 'string'}
              {separator}
            {:else}
              {@render separator()}
            {/if}
          </span>
        {/if}
      </li>
    {/each}
  </ol>
</nav>
