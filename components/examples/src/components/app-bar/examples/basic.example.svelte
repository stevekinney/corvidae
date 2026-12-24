<script lang="ts" module>
  export const title = 'A phone detail page';
  export const description =
    'Back, the page title at 20px bold, then icon actions with tooltips, pinned over the content as it scrolls. The bar is translucent and draws no rule. titleWrap shows a long name in full.';
</script>

<script lang="ts">
  import { AppBar } from '@lostgradient/cinder';
  import Share from '@lucide/svelte/icons/share';
  import Star from '@lucide/svelte/icons/star';
</script>

{#snippet shareIcon()}<Share class="cinder-icon-md" aria-hidden="true" />{/snippet}
{#snippet saveIcon()}<Star class="cinder-icon-md" aria-hidden="true" />{/snippet}

<div
  style="max-inline-size: 375px; block-size: 20rem; overflow: auto; margin-inline: auto; border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-lg);"
>
  <AppBar
    title="Death & Co on East Sixth Street"
    titleWrap
    headingLevel={2}
    back={{ onclick: () => {} }}
    actions={[
      { label: 'Share', icon: shareIcon, onclick: () => {} },
      { label: 'Save', icon: saveIcon, onclick: () => {} },
    ]}
  />
  {#each ['Hours', 'Menu', 'Happy hour', 'Getting there', 'Reservations', 'Reviews'] as heading (heading)}
    <section style="padding: 1rem;">
      <h3 style="margin: 0 0 0.5rem;">{heading}</h3>
      <p style="margin: 0;">
        Cocktail bar in LoDo. Happy hour runs from four to six on weekdays, with half-price classics
        and a short bar menu. The bar below the title stays pinned while this page moves under it.
      </p>
    </section>
  {/each}
</div>
