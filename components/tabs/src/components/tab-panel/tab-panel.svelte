<script lang="ts" module>
  export type { TabPanelProps } from './tab-panel.types.ts';
</script>

<script lang="ts">
  import type { TabPanelProps } from './tab-panel.types.ts';

  import { getTabsContext } from '../tabs/tabs-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './tab-panel.css';

  let { value, ariaLabelledby, class: className, children, ...rest }: TabPanelProps = $props();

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
</script>

{#if isActive}
  <div
    {...rest}
    id={panelId}
    role="tabpanel"
    class={classNames('cinder-tab-panel', className)}
    data-cinder-value={value}
    aria-labelledby={labelledBy}
    tabindex="0"
  >
    {@render children()}
  </div>
{/if}
