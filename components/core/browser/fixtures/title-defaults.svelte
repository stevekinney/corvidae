<!--
  Hero, ArticleHeader, ArticleCard and FeatureList with none of their title settings, so a visual
  comparison shows a change to what an application gets by default (COR-3498, COR-3499, COR-3500).
-->
<script lang="ts">
  import { ArticleCard, ArticleHeader, FeatureList, Hero } from '@lostgradient/cinder';

  const items = [
    { id: 'first', title: 'Typed queries', description: 'Every row has a type.' },
    { id: 'second', title: 'Live previews', description: 'Every branch gets a link.' },
  ];
</script>

<Hero headingLevel={2} title="Engineering that ships" description="A short standfirst." />
<ArticleHeader
  headingLevel={2}
  title="Shipping with confidence"
  description="A short standfirst."
  date="2026-12-05"
/>
<ArticleCard title="Shipping a design system" excerpt="What we kept." date="2026-12-05" />
<FeatureList {items} presentation="list" headingLevel={2} />
