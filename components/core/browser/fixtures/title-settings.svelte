<!--
  Hero, ArticleHeader, ArticleCard and FeatureList with their title settings, ArticleCard's `plain`
  layout and FeatureList's links (COR-3498, COR-3499, COR-3500).
-->
<script lang="ts">
  import { ArticleCard, ArticleHeader, FeatureList, Hero } from '@lostgradient/cinder';

  const items = [
    {
      id: 'linked',
      title: 'Cinder',
      titleHref: '#cinder',
      description: 'A Svelte component library.',
      links: [
        { label: 'GitHub', href: '#github' },
        { label: 'npm', href: '#npm' },
      ],
    },
  ];
</script>

<div class="title-settings">
  <Hero headingLevel={2} title="Engineering that ships" description="A short standfirst." />
  <ArticleHeader
    headingLevel={2}
    title="Shipping with confidence"
    description="A short standfirst."
    date="2026-12-05"
  />
  <ArticleCard
    layout="plain"
    href="#post"
    title="Shipping a design system"
    excerpt="What we kept."
    date="2026-12-05"
  />
  <FeatureList {items} headingLevel={2} />
</div>

<style>
  .title-settings {
    display: contents;
    --large-title: clamp(
      var(--cinder-text-page-title),
      9.714cqi,
      calc(var(--cinder-text-page-title) * 3)
    );
    --cinder-hero-title-font-size: var(--large-title);
    --cinder-hero-title-max-inline-size: 100%;
    --cinder-hero-title-font-weight: 400;
    --cinder-article-header-title-font-size: var(--large-title);
    --cinder-article-header-title-max-inline-size: 100%;
    --cinder-article-header-title-font-weight: 400;
    --cinder-article-card-title-font-size: var(--cinder-text-page-title);
    --cinder-article-card-title-font-weight: 400;
    --cinder-feature-list-title-font-size: var(--cinder-text-page-title);
    --cinder-feature-list-title-font-weight: 400;
  }
</style>
