<script lang="ts" module>
  export type {
    FooterGroup,
    FooterLayout,
    FooterLink,
    FooterProps,
    FooterSocialLink,
  } from './footer.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { FooterProps } from './footer.types.ts';
  import '@lostgradient/foundation/components/_label-value.css';
  import './footer.css';

  let {
    brand,
    description,
    groups = [],
    legalLinks = [],
    copyright,
    label = 'Footer',
    logo,
    social = [],
    aside,
    layout = 'columns',
    divided = true,
    class: className,
    ...rest
  }: FooterProps = $props();

  // The centred layout draws one row: every group's links in order, then the legal links.
  const centeredLinks = $derived([
    ...groups.flatMap((group) =>
      group.links.map((link) => ({ ...link, key: `${group.id}:${link.id}` })),
    ),
    ...legalLinks.map((link) => ({ ...link, key: `legal:${link.id}` })),
  ]);
</script>

{#snippet brandRegion()}
  <section class="cinder-footer__brand">
    {#if logo}
      <div class="cinder-footer__logo">{@render logo()}</div>
    {/if}
    {#if brand}
      <h2 class="cinder-footer__brand-title">{brand}</h2>
    {/if}
    {#if description}
      <p class="cinder-footer__brand-description cinder-_value-text">{description}</p>
    {/if}
  </section>
{/snippet}

{#snippet socialLinks()}
  <ul class="cinder-footer__social">
    {#each social as link (link.id)}
      {const Icon = $derived(link.icon)}
      <li>
        <a class="cinder-footer__social-link" href={link.href} aria-label={link.label}>
          <Icon size={20} aria-hidden="true" />
        </a>
      </li>
    {/each}
  </ul>
{/snippet}

<footer
  {...rest}
  class={classNames('cinder-footer', className)}
  aria-label={label}
  data-cinder-layout={layout === 'centered' ? 'centered' : undefined}
  data-cinder-divided={divided ? undefined : 'false'}
>
  {#if layout === 'centered'}
    <div class="cinder-footer__centered">
      {#if logo || brand || description}
        {@render brandRegion()}
      {/if}

      {#if centeredLinks.length > 0}
        <nav aria-label={label}>
          <ul class="cinder-footer__center-links">
            {#each centeredLinks as link (link.key)}
              <li>
                <a class="cinder-footer__link cinder-_value-text" href={link.href}>{link.label}</a>
              </li>
            {/each}
          </ul>
        </nav>
      {/if}

      {#if aside}
        <div class="cinder-footer__aside">{@render aside()}</div>
      {/if}

      {#if social.length > 0}
        {@render socialLinks()}
      {/if}

      {#if copyright}
        <span class="cinder-footer__copyright">{copyright}</span>
      {/if}
    </div>
  {:else}
    <!--
    Every main-region prop is optional, so a footer carrying only `copyright` or
    `legalLinks` is valid. An unconditional wrapper would still be a grid item in that
    case, and the root's main-to-legal gap would open blank space above the legal row
    with no main region to separate it from. Render the wrapper only when it has content.
  -->
    {#if brand || description || logo || groups.length > 0 || aside}
      <div class="cinder-footer__main" data-cinder-aside={aside ? '' : undefined}>
        {#if brand || description || logo}
          {@render brandRegion()}
        {/if}

        {#if groups.length > 0}
          <div class="cinder-footer__groups">
            {#each groups as group (group.id)}
              <nav aria-label={group.title}>
                <h3 class="cinder-footer__group-title cinder-_label-text">{group.title}</h3>
                <ul class="cinder-footer__list">
                  {#each group.links as link (link.id)}
                    <li>
                      <a class="cinder-footer__link cinder-_value-text" href={link.href}
                        >{link.label}</a
                      >
                    </li>
                  {/each}
                </ul>
              </nav>
            {/each}
          </div>
        {/if}

        {#if aside}
          <div class="cinder-footer__aside">{@render aside()}</div>
        {/if}
      </div>
    {/if}

    {#if copyright || legalLinks.length > 0 || social.length > 0}
      <div class="cinder-footer__legal">
        {#if copyright}
          <span class="cinder-footer__copyright">{copyright}</span>
        {/if}

        {#if legalLinks.length > 0}
          <ul class="cinder-footer__legal-links">
            {#each legalLinks as link (link.id)}
              <li>
                <a class="cinder-footer__link cinder-_value-text" href={link.href}>{link.label}</a>
              </li>
            {/each}
          </ul>
        {/if}

        {#if social.length > 0}
          {@render socialLinks()}
        {/if}
      </div>
    {/if}
  {/if}
</footer>
