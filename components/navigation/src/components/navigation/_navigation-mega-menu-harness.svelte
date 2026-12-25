<script lang="ts">
  import MegaMenu from '@lostgradient/mega-menu/components/mega-menu/mega-menu.svelte';
  import type { MegaMenuItem } from '@lostgradient/mega-menu/components/mega-menu/mega-menu.types.ts';
  import Navigation from './navigation.svelte';

  const productItems: MegaMenuItem[] = [
    {
      id: 'products',
      label: 'Products',
      sections: [
        {
          id: 'platform',
          title: 'Platform',
          links: [{ id: 'components', label: 'Components', href: '#components' }],
        },
      ],
    },
  ];

  let { onkeydown }: { onkeydown?: (event: KeyboardEvent) => void } = $props();

  let mobileMenuOpen = $state(false);

  function closeOnLinkClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('a')) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    mobileMenuOpen = false;
  }
</script>

<Navigation bind:mobileMenuOpen label="Site" {onkeydown}>
  {#snippet menuToggle(attrs)}
    <button type="button" id="toggle-btn" {...attrs}>Menu</button>
  {/snippet}
  {#snippet items({ variant })}
    <MegaMenu
      items={productItems}
      label="Products"
      indicatorVisible={false}
      viewportPlacement={variant === 'mobile' ? 'inline' : 'overlay'}
      onclick={closeOnLinkClick}
    />
  {/snippet}
</Navigation>
