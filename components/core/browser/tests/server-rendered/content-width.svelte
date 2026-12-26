<!--
  Navigation and Footer over a page's column, for `navigation-content-width.playwright.ts`
  (COR-3630). `bounded` sets the content width both components publish.
-->
<script lang="ts">
  import { Button, Footer, Navigation, NavigationItem } from '@lostgradient/cinder';

  const { direction = 'ltr' }: { direction?: 'ltr' | 'rtl' } = $props();
  const LINKS = ['Product', 'Pricing', 'Documentation'];
</script>

{@html '<style>body { padding: 0; }</style>'}

<div dir={direction}>
  <div
    data-testid="bounded"
    style="--cinder-navigation-content-max-inline-size: 72.5rem; --cinder-footer-content-max-inline-size: 72.5rem"
  >
    <Navigation label="Bounded">
      {#snippet brand()}<strong>Acme</strong>{/snippet}
      {#snippet menuToggle(attributes)}
        <Button {...attributes} variant="ghost" label="Menu" />
      {/snippet}
      {#snippet items({ variant })}
        {#each LINKS as name (name)}
          <NavigationItem {variant} href="#{name}">{name}</NavigationItem>
        {/each}
      {/snippet}
      {#snippet actions()}<Button size="sm" label="Sign up" />{/snippet}
    </Navigation>
    <Footer
      brand="Acme"
      copyright="Acme, Inc."
      legalLinks={[{ id: 'a', label: 'Privacy', href: '#' }]}
    />
  </div>

  <div
    data-testid="column"
    style="max-inline-size: 72.5rem; margin-inline: auto; padding-inline: 1rem"
  >
    <p data-testid="column-text">Content</p>
  </div>

  <div data-testid="narrow-column" style="--cinder-navigation-content-max-inline-size: 40rem">
    <Navigation label="Narrow column">
      {#snippet brand()}<strong>Acme</strong>{/snippet}
      {#snippet menuToggle(attributes)}
        <Button {...attributes} variant="ghost" label="Menu" />
      {/snippet}
      {#snippet items({ variant })}<NavigationItem {variant} href="#a">Product</NavigationItem
        >{/snippet}
    </Navigation>
  </div>

  <!-- A bar narrower than the window, as beside a sidebar. -->
  <div
    data-testid="constrained"
    style="inline-size: 1000px; --cinder-navigation-content-max-inline-size: 40rem"
  >
    <Navigation label="Constrained">
      {#snippet brand()}<strong>Acme</strong>{/snippet}
      {#snippet menuToggle(attributes)}
        <Button {...attributes} variant="ghost" label="Menu" />
      {/snippet}
      {#snippet items({ variant })}<NavigationItem {variant} href="#a">Product</NavigationItem
        >{/snippet}
    </Navigation>
  </div>

  <div data-testid="default">
    <Navigation label="Default">
      {#snippet brand()}<strong>Acme</strong>{/snippet}
      {#snippet items({ variant })}<NavigationItem {variant} href="#a">Product</NavigationItem
        >{/snippet}
      {#snippet actions()}<Button size="sm" label="Sign up" />{/snippet}
    </Navigation>
    <Footer brand="Acme" copyright="Acme, Inc." />
  </div>
</div>
