<!--
  The four places Cinder draws a picture through `Image`, server-rendered by
  `unhydrated-image.playwright.ts` and never hydrated (COR-3458). PersonCard draws an `Image` only
  as a portrait.
-->
<script lang="ts">
  import { ArticleCard, ArticleHeader, Image, PersonCard } from '@lostgradient/cinder';

  const picture =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='600' height='338' viewBox='0 0 600 338'%3E%3Crect width='600' height='338' fill='%23f1f5f9'/%3E%3Cpath d='M0 260 150 120l100 90 90-70 260 198H0Z' fill='%230f172a'/%3E%3Ccircle cx='455' cy='92' r='34' fill='%230f172a'/%3E%3C/svg%3E";
</script>

<section data-testid="image">
  <Image src={picture} alt="Mountains beneath a sun" width={600} height={338} />
</section>
<section data-testid="article-header">
  <ArticleHeader
    title="Pictures before any script"
    image={{ src: picture, alt: 'Mountains beneath a sun', caption: 'The cover picture' }}
  />
</section>
<section data-testid="article-card">
  <ArticleCard
    title="A card with a picture"
    image={{ src: picture, alt: 'Mountains beneath a sun' }}
  />
</section>
<section data-testid="article-card-horizontal">
  <ArticleCard
    title="A card with its picture at the side"
    layout="horizontal"
    image={{ src: picture, alt: 'Mountains beneath a sun' }}
  />
</section>
<section data-testid="person-card">
  <PersonCard name="Ada Quill" role="Founder" media="portrait" avatarSrc={picture} />
</section>
