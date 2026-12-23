<script lang="ts">
  /*
   * The frame of the two pages that document no component: the landing page (`/`) and the guide
   * (`/guide`).
   *
   * A thin wrapper around the SAME component every documentation page renders, so all of them are
   * one layout with different content. The only thing it adds is the color-token entry point,
   * which is a plain link into the theme builder's catalogue editor filtered to colors. The
   * documentation routes always show shipped Cinder: no color override is ever applied to them,
   * and the builder's draft never styles these pages.
   */
  import { Button, Tooltip } from '@lostgradient/cinder';
  import Palette from '@lucide/svelte/icons/palette';
  import type { Snippet } from 'svelte';

  import ComponentPage from '../component-page.svelte';
  import type { ComponentCategory } from '../native-document-data.ts';

  type Props = {
    components: string[];
    categories: ComponentCategory[];
    /** The landing page's content. */
    landing?: Snippet;
    /** The guide's rendered Markdown. */
    readmeHtml?: string;
  };

  let { components, categories, landing, readmeHtml }: Props = $props();

  /** The color-token entry point: the theme builder's catalogue editor, filtered to colors. */
  const COLOR_TOKEN_ENTRY_HREF = '/theme-builder?filter=color';
</script>

<ComponentPage {landing} {readmeHtml} sidebarComponents={components} sidebarCategories={categories}>
  {#snippet toolbarActions()}
    <Tooltip text="Edit color tokens" placement="bottom"
      ><Button
        variant="ghost"
        size="sm"
        iconOnly
        href={COLOR_TOKEN_ENTRY_HREF}
        data-velveteen-reload
        aria-label="Edit color tokens"
        data-testid="color-token-panel-link"
      >
        <Palette size={17} strokeWidth={1.5} aria-hidden="true" />
      </Button></Tooltip
    >
  {/snippet}
</ComponentPage>
