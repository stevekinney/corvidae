<!--
  Navigation for `unhydrated-navigation.playwright.ts` (COR-3468): a collapsible top bar, and a bar
  with no toggle that wraps its links. The spec serves this as server HTML that is never hydrated,
  and again as server HTML that the same component then hydrates.
-->
<script lang="ts">
  import { Button, Navigation, NavigationItem } from '@lostgradient/cinder';

  const SECTIONS = ['Product', 'Pricing', 'Documentation'];
  const CHAPTERS = [
    'Getting started',
    'Components',
    'Design tokens',
    'Accessibility',
    'Release notes',
    'Community',
  ];
  const anchor = (name: string): string => `#${name.toLowerCase().replaceAll(' ', '-')}`;
</script>

<div data-testid="collapsible">
  <Navigation label="Site">
    {#snippet brand()}<strong>Acme</strong>{/snippet}
    {#snippet menuToggle(attributes)}
      <Button {...attributes} variant="ghost" label="Menu" />
    {/snippet}
    {#snippet items({ variant })}
      {#each SECTIONS as name (name)}
        <NavigationItem {variant} href={anchor(name)} active={name === 'Product'}
          >{name}</NavigationItem
        >
      {/each}
    {/snippet}
  </Navigation>
</div>

<div data-testid="wrapping">
  <Navigation label="Chapters" overflow="wrap">
    {#snippet items({ variant })}
      {#each CHAPTERS as name (name)}
        <NavigationItem {variant} href={anchor(name)}>{name}</NavigationItem>
      {/each}
    {/snippet}
  </Navigation>
</div>

<p data-testid="outside">Text outside both bars.</p>
