<script lang="ts" module>
  export type {
    ArticleCardAuthor,
    ArticleCardHeadingLevel,
    ArticleCardImage,
    ArticleCardLayout,
    ArticleCardProps,
  } from './article-card.types.ts';
</script>

<script lang="ts">
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatDate } from '@lostgradient/foundation/utilities/format-date.ts';
  import Avatar from '@lostgradient/avatar/components/avatar/avatar.svelte';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Image from '@lostgradient/image/components/image/image.svelte';
  import Link from '@lostgradient/link/components/link/link.svelte';

  import type { ArticleCardProps } from './article-card.types.ts';
  import './article-card.css';

  let {
    title,
    href,
    excerpt,
    image,
    category,
    date,
    locale,
    timeZone,
    readingTime,
    author,
    layout = 'stacked',
    headingLevel = 3,
    class: customClassName,
    ...rest
  }: ArticleCardProps = $props();

  const generatedId = $props.id();
  const titleId = `${generatedId}-title`;
  const localeContext = getLocaleContext();

  // An untyped caller's other values fall back, never <h7> or an unknown layout attribute.
  const level = $derived(headingLevel === 2 || headingLevel === 4 ? headingLevel : 3);
  const resolvedLayout = $derived(
    layout === 'horizontal' || layout === 'featured' || layout === 'plain' ? layout : 'stacked',
  );
  // `plain` draws no picture, and puts the date in a column of its own ahead of the body.
  const plain = $derived(resolvedLayout === 'plain');
  const media = $derived(plain ? undefined : image);
  const resolvedLocale = $derived(locale ?? localeContext?.locale ?? 'en-US');

  // A date that does not parse draws nothing, never the text "Invalid date". A date-only string
  // is read in UTC so the calendar day never shifts with the viewer's zone.
  const dateText = $derived.by(() => {
    if (date === undefined || !Number.isFinite(new Date(date).getTime())) return undefined;
    const zone = timeZone ?? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'UTC' : undefined);
    return formatDate(date, resolvedLocale, { dateStyle: 'medium', timeZone: zone });
  });
  // The date in the footer; `plain` draws it before the body instead.
  const footerDate = $derived(plain ? undefined : dateText);
  const hasMeta = $derived(
    author !== undefined ||
      footerDate !== undefined ||
      (readingTime !== undefined && readingTime !== ''),
  );
</script>

<article
  {...rest}
  class={classNames('cinder-article-card', customClassName)}
  aria-labelledby={titleId}
  data-cinder-layout={resolvedLayout === 'stacked' ? undefined : resolvedLayout}
  data-cinder-media={media ? '' : undefined}
  data-cinder-interactive={href ? '' : undefined}
>
  <div class="cinder-article-card__layout">
    {#if plain && dateText !== undefined && date !== undefined}
      <time class="cinder-article-card__date" datetime={date}>{dateText}</time>
    {/if}
    {#if media}
      <div class="cinder-article-card__media">
        <Image
          src={media.src}
          alt={media.alt}
          {...media.width === undefined ? {} : { width: media.width }}
          {...media.height === undefined ? {} : { height: media.height }}
          {...media.sources === undefined ? {} : { sources: media.sources }}
          {...media.srcset === undefined ? {} : { srcset: media.srcset }}
          {...media.sizes === undefined ? {} : { sizes: media.sizes }}
          ratio={resolvedLayout === 'featured' ? '3 / 2' : '16 / 9'}
          fit="cover"
        />
      </div>
    {/if}
    <div class="cinder-article-card__body">
      {#if category}
        <div class="cinder-article-card__category">
          <Badge variant="accent" size="sm">{category}</Badge>
        </div>
      {/if}
      <svelte:element this={`h${level}`} id={titleId} class="cinder-article-card__title">
        {#if href}
          <Link {href} underline="none" color="inherit" class="cinder-article-card__link"
            >{title}</Link
          >
        {:else}
          {title}
        {/if}
      </svelte:element>
      {#if excerpt}
        <p class="cinder-article-card__excerpt">{excerpt}</p>
      {/if}
      {#if hasMeta}
        <footer class="cinder-article-card__meta">
          {#if author}
            <span class="cinder-article-card__author">
              <!-- The name is printed beside the avatar, so the avatar adds nothing for assistive technology. -->
              <Avatar name={author.name} src={author.avatarSrc ?? ''} alt="" size="sm" />
              <span class="cinder-article-card__identity">
                <span class="cinder-article-card__name">{author.name}</span>
                {#if author.role}
                  <span class="cinder-article-card__role">{author.role}</span>
                {/if}
              </span>
            </span>
          {/if}
          <!-- The date and reading time travel as one unit, so the dot between them can never be
               left leading a wrapped line. -->
          {#if (footerDate !== undefined && date !== undefined) || readingTime}
            <span class="cinder-article-card__facts">
              {#if footerDate !== undefined && date !== undefined}
                <time class="cinder-article-card__item" datetime={date}>{footerDate}</time>
              {/if}
              {#if readingTime}
                <span class="cinder-article-card__item">{readingTime}</span>
              {/if}
            </span>
          {/if}
        </footer>
      {/if}
    </div>
  </div>
</article>
