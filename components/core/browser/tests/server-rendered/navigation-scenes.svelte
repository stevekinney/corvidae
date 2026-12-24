<!--
  The open-menu cases `unhydrated-navigation.playwright.ts` checks one at a time (COR-3468), each
  served alone as server HTML and hydrated by the same component.
-->
<script lang="ts">
  import {
    Button,
    Dropdown,
    DropdownItem,
    DropdownMenu,
    DropdownTrigger,
    MegaMenu,
    Navigation,
    NavigationItem,
  } from '@lostgradient/cinder';

  let { scene }: { scene: string } = $props();

  const SECTIONS = ['Product', 'Pricing', 'Documentation'];
  const MANY = Array.from({ length: 20 }, (_value, index) => `Section ${index + 1}`);
  const MEGA = [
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
  const anchor = (name: string): string => `#${name.toLowerCase().replaceAll(' ', '-')}`;
  const names = $derived(scene === 'long' ? MANY : SECTIONS);
</script>

<div
  dir={scene === 'right-to-left' ? 'rtl' : undefined}
  style={scene === 'flush' ? 'width: 100vw; margin-inline: calc(50% - 50vw);' : undefined}
>
  <Navigation
    label="Scene"
    menuTogglePlacement={scene === 'before-brand' ? 'before-brand' : 'after-brand'}
  >
    {#snippet brand()}<strong>Acme</strong>{/snippet}
    {#snippet menuToggle(attributes)}
      <Button {...attributes} variant="ghost" label="Menu" />
    {/snippet}
    {#snippet items({ variant })}
      {#each names as name (name)}
        <NavigationItem {variant} href={anchor(name)} active={name === 'Product'}
          >{name}</NavigationItem
        >
      {/each}
      {#if scene === 'dropdown'}
        <Dropdown id="scene-more">
          <DropdownTrigger>More</DropdownTrigger>
          <DropdownMenu>
            <DropdownItem>Settings</DropdownItem>
          </DropdownMenu>
        </Dropdown>
        <Dropdown>
          {#snippet trigger()}
            <Button label="Actions" />
          {/snippet}
          <DropdownItem>Archive</DropdownItem>
        </Dropdown>
      {/if}
      {#if scene === 'mega'}
        <MegaMenu
          items={MEGA}
          label="Products"
          viewportPlacement={variant === 'mobile' ? 'inline' : 'overlay'}
        />
      {/if}
    {/snippet}
  </Navigation>
</div>

{#if scene === 'dialog'}
  <dialog aria-label="Notice"><button type="button">Done</button></dialog>
{/if}

{#if scene === 'wrap-current'}
  <Navigation label="Chapters" overflow="wrap">
    {#snippet items({ variant })}
      {#each MANY.slice(0, 8) as name, index (name)}
        <NavigationItem {variant} href={anchor(name)} active={index === 4}>{name}</NavigationItem>
      {/each}
    {/snippet}
  </Navigation>
{/if}
