<script lang="ts" module>
  export type { TabListProps } from './tab-list.types.ts';
</script>

<script lang="ts">
  import type { TabListProps } from './tab-list.types.ts';
  import type { HTMLAttributes } from 'svelte/elements';

  import { getTabsContext } from '../tabs/tabs-context.ts';
  import { overflowFadeEdges } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import '@lostgradient/foundation/components/_scroll-fade.css';
  import './tab-list.css';

  let { label, ariaLabelledby, class: className, children, ...rest }: TabListProps = $props();

  const tabs = getTabsContext();
  // The caller's attributes are typed for the `<div>` of a tab list; a `links` bar is a `<ul>`.
  const listAttributes = $derived(rest as unknown as HTMLAttributes<HTMLUListElement>);
</script>

{#if tabs.links}
  <ul
    {...listAttributes}
    class={classNames(
      'cinder-tab-list',
      tabs.orientation === 'horizontal' && 'cinder-_scroll-fade-inline-end',
      className,
    )}
    data-cinder-orientation={tabs.orientation}
    aria-label={label}
    aria-labelledby={ariaLabelledby}
    {@attach tabs.orientation === 'horizontal' ? overflowFadeEdges('inline') : undefined}
  >
    {@render children()}
  </ul>
{:else}
  <div
    {...rest}
    role="tablist"
    hidden={tabs.collapsed}
    class={classNames(
      'cinder-tab-list',
      tabs.orientation === 'horizontal' && 'cinder-_scroll-fade-inline-end',
      className,
    )}
    data-cinder-orientation={tabs.orientation}
    aria-label={label}
    aria-labelledby={ariaLabelledby}
    aria-orientation={tabs.orientation}
    {@attach tabs.orientation === 'horizontal' ? overflowFadeEdges('inline') : undefined}
  >
    {@render children()}
  </div>
{/if}
