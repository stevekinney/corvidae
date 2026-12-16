<script lang="ts" module>
  export const title = 'Overlay panel in a header';
  export const description =
    'viewportPlacement overlay drops the panel over the page instead of growing the container.';
</script>

<script lang="ts">
  import { MegaMenu } from '@lostgradient/cinder';
  import type { MegaMenuItem } from '@lostgradient/cinder';

  const items: MegaMenuItem[] = [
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
          ],
        },
      ],
    },
  ];
</script>

<div style="max-inline-size: 40rem;">
  <div
    style="display: flex; align-items: center; block-size: 3.5rem; padding-inline: 16px; border: 1px solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
  >
    <MegaMenu {items} label="Products" viewportPlacement="overlay" indicatorVisible={false} />
  </div>
  <p style="margin-block-start: 16px;">
    Page content below the header. Open Products and its panel paints over this text without moving
    it.
  </p>
</div>
