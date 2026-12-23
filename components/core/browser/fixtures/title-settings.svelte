<!--
  Hero, ArticleHeader, ArticleCard and FeatureList with their title settings, ArticleCard's `plain`
  layout and FeatureList's links (COR-3498, COR-3499, COR-3500).
-->
<script lang="ts">
  import { ArticleCard, ArticleHeader, FeatureList, Hero } from '@lostgradient/cinder';

  const size = 'clamp(2.125rem, calc(-0.244rem + 9.714cqi), 5rem)';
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

<Hero
  headingLevel={2}
  title="Engineering that ships"
  description="A short standfirst."
  style="--cinder-hero-title-font-size: {size}; --cinder-hero-title-max-inline-size: 100%; --cinder-hero-title-font-weight: 400;"
/>
<ArticleHeader
  headingLevel={2}
  title="Shipping with confidence"
  description="A short standfirst."
  date="2026-12-05"
  style="--cinder-article-header-title-font-size: {size}; --cinder-article-header-title-max-inline-size: 100%; --cinder-article-header-title-font-weight: 400;"
/>
<ArticleCard
  layout="plain"
  href="#post"
  title="Shipping a design system"
  excerpt="What we kept."
  date="2026-12-05"
  style="--cinder-article-card-title-font-size: 1.875rem; --cinder-article-card-title-font-weight: 400;"
/>
<FeatureList
  {items}
  headingLevel={2}
  style="--cinder-feature-list-title-font-size: 1.875rem; --cinder-feature-list-title-font-weight: 400;"
/>
