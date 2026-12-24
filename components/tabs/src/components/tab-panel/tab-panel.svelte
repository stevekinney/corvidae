<script lang="ts" module>
  export type { TabPanelProps } from './tab-panel.types.ts';
</script>

<script lang="ts">
  import type { TabPanelProps } from './tab-panel.types.ts';

  import { untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { getTabsContext } from '../tabs/tabs-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './tab-panel.css';

  let {
    value,
    ariaLabelledby,
    lazy = false,
    class: className,
    children,
    ...rest
  }: TabPanelProps = $props();

  const tabs = getTabsContext();

  const isActive = $derived(tabs.isActive(value));
  // Both ids are derived from the root's baseId and this panel's value so
  // that two Tabs instances sharing the same value produce distinct DOM ids.
  // This mirrors the pattern in tab.svelte; the root Tabs provides `baseId`
  // via context to namespace every Tab/TabPanel pair it owns.
  const panelId = $derived(`${tabs.baseId}-panel-${value}`);
  // Default to the context-derived Tab id. A consumer who overrode the paired
  // Tab's `id` can pass `ariaLabelledby` to re-point this at the real element,
  // closing the escape hatch the audit flagged.
  const labelledBy = $derived(ariaLabelledby ?? `${tabs.baseId}-tab-${value}`);

  // The server writes `hidden` and a mark saying it did. The client renders neither, so hydration
  // leaves the element as the browser has it: a panel a person revealed has lost `hidden`.
  const SERVED_HIDDEN = 'data-cinder-server-hidden';
  const served = $derived(
    typeof window !== 'undefined' || tabs.links || tabs.isActive(value)
      ? {}
      : { hidden: 'until-found' as const, [SERVED_HIDDEN]: '' },
  );

  // The id the address names, read as the browser reads a fragment: the raw text if an element has
  // that id, else the percent-decoded one. A malformed escape names nothing.
  function addressedId(): string {
    const fragment = window.location.hash.slice(1);
    if (document.getElementById(fragment)) return fragment;
    try {
      return decodeURIComponent(fragment);
    } catch {
      return '';
    }
  }

  const followsTabs: Attachment<HTMLDivElement> = (node) => {
    untrack(() => {
      const revealed = node.hasAttribute(SERVED_HIDDEN) && !node.hasAttribute('hidden');
      node.removeAttribute(SERVED_HIDDEN);
      // With several revealed, the panel the address names is the one the person followed last.
      const named = addressedId();
      const passedOver = named.startsWith(`${tabs.baseId}-panel-`) && named !== node.id;
      if (revealed && !passedOver) tabs.reveal(value);
    });

    $effect(() => {
      if (tabs.links) return;
      if (isActive) node.removeAttribute('hidden');
      else node.setAttribute('hidden', 'until-found');
    });

    // Find-in-page shows the panel itself once this returns, so a refusal is undone afterwards.
    let rehide: ReturnType<typeof setTimeout> | undefined;
    const found = (event: Event): void => {
      if (event.target !== node) return;
      tabs.reveal(value);
      rehide = setTimeout(() => {
        if (!isActive) node.setAttribute('hidden', 'until-found');
      }, 0);
    };
    node.addEventListener('beforematch', found);
    return () => {
      clearTimeout(rehide);
      node.removeEventListener('beforematch', found);
    };
  };
</script>

{#if !lazy || isActive}
  <div
    {...rest}
    {...served}
    {...tabs.links
      ? { hidden: !isActive }
      : { role: 'tabpanel', 'aria-labelledby': labelledBy, tabindex: isActive ? 0 : undefined }}
    id={panelId}
    class={classNames('cinder-tab-panel', className)}
    data-cinder-value={value}
    {@attach followsTabs}
  >
    {@render children()}
  </div>
{/if}
