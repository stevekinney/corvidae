<script lang="ts" module>
  export const title = 'Marketing site header';
  export const description =
    'Brand, primary links, a Products mega menu, a Log in link, a Sign up button and the collapsed mobile menu.';
</script>

<script lang="ts">
  import { Button, Link, MegaMenu, NavigationBar, NavigationItem } from '@lostgradient/cinder';
  import type { MegaMenuItem } from '@lostgradient/cinder';
  import Menu from '@lucide/svelte/icons/menu';
  import X from '@lucide/svelte/icons/x';

  let mobileMenuOpen = $state(false);

  const productItems: MegaMenuItem[] = [
    {
      id: 'products',
      label: 'Products',
      sections: [
        {
          id: 'platform',
          title: 'Platform',
          links: [
            {
              id: 'components',
              label: 'Components',
              href: '/components',
              description: 'Accessible building blocks for app UIs.',
            },
            {
              id: 'tokens',
              label: 'Design tokens',
              href: '/tokens',
              description: 'Color, type, spacing and motion.',
            },
            {
              id: 'icons',
              label: 'Icons',
              href: '/icons',
              description: 'A consistent glyph set.',
            },
          ],
        },
        {
          id: 'solutions',
          title: 'Solutions',
          links: [
            {
              id: 'startups',
              label: 'For startups',
              href: '/solutions/startups',
              description: 'Ship a polished interface quickly.',
            },
            {
              id: 'enterprise',
              label: 'For enterprise',
              href: '/solutions/enterprise',
              description: 'Governance, support and scale.',
            },
            {
              id: 'agencies',
              label: 'For agencies',
              href: '/solutions/agencies',
              description: 'Reusable systems for client work.',
            },
          ],
        },
      ],
    },
  ];

  // MegaMenu links are plain anchors, so NavigationBar's auto-close does not see them. Close the
  // collapsed menu when an unmodified link inside the mega menu is clicked.
  function closeOnLinkClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('a')) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    mobileMenuOpen = false;
  }
</script>

<div style="max-inline-size: 64rem;">
  <NavigationBar bind:mobileMenuOpen>
    {#snippet brand()}
      <a
        href="/"
        aria-label="Acme home"
        style="display: inline-flex; align-items: center; gap: var(--cinder-space-2); color: inherit; text-decoration: none; font-weight: var(--cinder-font-semibold);"
      >
        <svg aria-hidden="true" focusable="false" width="24" height="24" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10" fill="currentColor" />
          <path d="M7 16 12 7l5 9z" fill="var(--cinder-surface)" />
        </svg>
        <span>Acme</span>
      </a>
    {/snippet}
    {#snippet menuToggle(attrs)}
      <Button
        {...attrs}
        variant="secondary"
        iconOnly
        label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
      >
        {#snippet leadingIcon()}
          {#if mobileMenuOpen}<X size={16} aria-hidden="true" />{:else}<Menu
              size={16}
              aria-hidden="true"
            />{/if}
        {/snippet}
      </Button>
    {/snippet}
    {#snippet items({ variant })}
      <MegaMenu
        items={productItems}
        label="Products"
        indicatorVisible={false}
        viewportPlacement={variant === 'mobile' ? 'inline' : 'overlay'}
        onclick={closeOnLinkClick}
      />
      <NavigationItem {variant} href="/pricing">Pricing</NavigationItem>
      <NavigationItem {variant} href="/customers">Customers</NavigationItem>
      <NavigationItem {variant} href="/docs">Docs</NavigationItem>
    {/snippet}
    {#snippet actions()}
      <Link href="/login" underline="none">Log in</Link>
      <Button variant="primary" size="sm" label="Sign up" />
    {/snippet}
  </NavigationBar>
  <p style="padding: 16px;">
    Page content below the bar. On wide screens the Products panel opens over it.
  </p>
</div>
