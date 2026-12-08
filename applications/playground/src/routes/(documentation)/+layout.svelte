<script lang="ts">
  import { afterNavigate } from '@lostgradient/velveteen/navigation';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  afterNavigate(({ from, to, type }) => {
    if (type === 'popstate' || from.pathname === to.pathname || to.hash) return;
    const heading = document.querySelector<HTMLElement>('#app h1');
    if (heading === null) return;
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
</script>

{@render children()}
