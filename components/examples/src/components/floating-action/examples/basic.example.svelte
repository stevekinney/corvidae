<script lang="ts" module>
  export const title = 'Floating Action Button';
  export const description =
    'A circular primary-action button. Always provide aria-label for icon-only (filled) usage. Wrap in a fixed/sticky container to position it on the page. Each button is captioned with the prop that makes it look the way it does.';
</script>

<script lang="ts">
  import { FloatingAction, Text } from '@lostgradient/cinder';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import Share2 from '@lucide/svelte/icons/share-2';
</script>

<div class="floating-action-examples">
  <figure class="floating-action-examples__item">
    <FloatingAction aria-label="Add item">
      <Plus size={24} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">primary</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction variant="secondary" aria-label="Edit">
      <Pencil size={24} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">secondary</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction variant="surface" aria-label="Share">
      <Share2 size={24} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">surface</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction shape="extended" aria-label="Compose new message">
      <Plus size={20} aria-hidden="true" />
      Compose
    </FloatingAction>
    <Text as="figcaption" variant="caption">extended</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction size="sm" aria-label="Add small">
      <Plus size={16} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">size sm</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction size="lg" aria-label="Add large">
      <Plus size={32} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">size lg</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction href="/new" aria-label="Create new item">
      <Plus size={24} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">href</Text>
  </figure>

  <figure class="floating-action-examples__item">
    <FloatingAction disabled aria-label="Add (unavailable)">
      <Plus size={24} aria-hidden="true" />
    </FloatingAction>
    <Text as="figcaption" variant="caption">disabled</Text>
  </figure>
</div>

<style>
  .floating-action-examples {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--cinder-space-6);
  }

  .floating-action-examples__item {
    display: grid;
    justify-items: center;
    gap: var(--cinder-space-2);
    margin: 0;
  }
</style>
