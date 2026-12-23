<!--
  A column of `plain` article cards, server-renderable, for `article-card-plain.playwright.ts`
  (COR-3499): short dates, a long date in Portuguese (Brazil), no date, a category badge and a long
  title. `style` sets the title's custom properties on the column.
-->
<script lang="ts">
  import { ArticleCard } from '@lostgradient/cinder';

  let { style = '' }: { style?: string } = $props();
</script>

<div class="plain-cards" {style}>
  <ArticleCard
    layout="plain"
    href="#short"
    title="Shipping a design system"
    excerpt="What we cut and what we kept."
    date="2026-12-05"
    data-testid="short"
  />
  <ArticleCard
    layout="plain"
    href="#badged"
    title="Why every release ships behind a switch"
    excerpt="A bad deploy should be one click from gone."
    category="Process"
    date="2026-12-28"
    data-testid="badged"
  />
  <ArticleCard
    layout="plain"
    title="Reading a dashboard"
    excerpt="Design notes on the incident view."
    date="2026-12-05"
    locale="pt-BR"
    data-testid="portuguese"
  />
  <ArticleCard
    layout="plain"
    title="Extraordinarily uncharacteristic configurations"
    excerpt="A post with no date."
    data-testid="undated"
  />
  <!-- `featured` sizes its own title, so the size setting has to reach that rule too. -->
  <ArticleCard
    layout="featured"
    title="A featured post"
    excerpt="It keeps the setting."
    data-testid="featured"
  />
  <!-- A bare heading, which only the foundation styles give a letter spacing. -->
  <h3 data-testid="base-heading">Base heading</h3>
</div>
