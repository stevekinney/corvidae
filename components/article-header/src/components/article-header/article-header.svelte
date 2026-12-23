<script lang="ts" module>
  export type {
    ArticleHeaderAlign,
    ArticleHeaderAuthor,
    ArticleHeaderHeadingLevel,
    ArticleHeaderImage,
    ArticleHeaderProps,
    ArticleHeaderTag,
  } from './article-header.types.ts';
</script>

<script lang="ts">
  import { getLocaleContext } from '@lostgradient/foundation/_internal/locale-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { formatDate } from '@lostgradient/foundation/utilities/format-date.ts';
  import Avatar from '@lostgradient/avatar/components/avatar/avatar.svelte';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Image from '@lostgradient/image/components/image/image.svelte';
  import Link from '@lostgradient/link/components/link/link.svelte';

  import type { ArticleHeaderProps } from './article-header.types.ts';
  import './article-header.css';

  let {
    title,
    headingLevel = 1,
    eyebrow,
    description,
    date,
    locale,
    timeZone,
    readingTime,
    author,
    tags,
    image,
    align = 'center',
    class: customClassName,
    ...rest
  }: ArticleHeaderProps = $props();

  const localeContext = getLocaleContext();

  // Only 1 and 2 are typed; an untyped caller's other value falls back to 1, never <h0> or <h9>.
  const level = $derived(headingLevel === 2 ? 2 : 1);
  const resolvedLocale = $derived(locale ?? localeContext?.locale ?? 'en-US');

  // A date that does not parse draws nothing, never the text "Invalid date". A date-only string
  // is read in UTC so the calendar day never shifts with the viewer's zone.
  const dateText = $derived.by(() => {
    if (date === undefined || !Number.isFinite(new Date(date).getTime())) return undefined;
    const zone = timeZone ?? (/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'UTC' : undefined);
    return formatDate(date, resolvedLocale, { dateStyle: 'medium', timeZone: zone });
  });
  const hasMeta = $derived(author !== undefined || dateText !== undefined || !!readingTime);
</script>

{#snippet heading()}
  <svelte:element this={`h${level}`} class="cinder-article-header__title">{title}</svelte:element>
{/snippet}

<header
  {...rest}
  class={classNames('cinder-article-header', customClassName)}
  data-cinder-align={align === 'start' ? 'start' : undefined}
>
  <div class="cinder-article-header__inner">
    {#if eyebrow || description}
      <hgroup class="cinder-article-header__hgroup">
        {#if eyebrow}
          <p class="cinder-article-header__eyebrow">{eyebrow}</p>
        {/if}
        {@render heading()}
        {#if description}
          <p class="cinder-article-header__description">{description}</p>
        {/if}
      </hgroup>
    {:else}
      {@render heading()}
    {/if}
    {#if hasMeta}
      <div class="cinder-article-header__meta">
        {#if author}
          <span class="cinder-article-header__author">
            <!-- The name is printed beside the avatar, so the avatar adds nothing for assistive technology. -->
            <Avatar name={author.name} src={author.avatarSrc ?? ''} alt="" size="md" />
            <span class="cinder-article-header__identity">
              <span class="cinder-article-header__name">{author.name}</span>
              {#if author.role}
                <span class="cinder-article-header__role">{author.role}</span>
              {/if}
            </span>
          </span>
        {/if}
        <!-- The date and reading time travel as one unit, so the dot between them can never be left
             leading a wrapped line. -->
        {#if (dateText !== undefined && date !== undefined) || readingTime}
          <span class="cinder-article-header__facts">
            {#if dateText !== undefined && date !== undefined}
              <time class="cinder-article-header__item" datetime={date}>{dateText}</time>
            {/if}
            {#if readingTime}
              <span class="cinder-article-header__item">{readingTime}</span>
            {/if}
          </span>
        {/if}
      </div>
    {/if}
    {#if tags && tags.length > 0}
      <ul class="cinder-article-header__tags" role="list" aria-label="Tags">
        {#each tags as tag (tag.id)}
          <li>
            {#if tag.href}
              <Link href={tag.href} underline="none" color="inherit">
                <Badge variant="neutral" size="md">{tag.label}</Badge>
              </Link>
            {:else}
              <Badge variant="neutral" size="md">{tag.label}</Badge>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if image}
      <figure class="cinder-article-header__figure">
        <Image
          src={image.src}
          alt={image.alt}
          {...image.sources === undefined ? {} : { sources: image.sources }}
          {...image.srcset === undefined ? {} : { srcset: image.srcset }}
          {...image.sizes === undefined ? {} : { sizes: image.sizes }}
          ratio="16 / 9"
          fit="cover"
          loading="eager"
          fetchpriority="high"
        />
        {#if image.caption}
          <figcaption class="cinder-article-header__caption">{image.caption}</figcaption>
        {/if}
      </figure>
    {/if}
  </div>
</header>
