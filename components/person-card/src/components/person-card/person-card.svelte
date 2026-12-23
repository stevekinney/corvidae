<script lang="ts" module>
  export type {
    PersonCardAlign,
    PersonCardHeadingLevel,
    PersonCardLayout,
    PersonCardLink,
    PersonCardMedia,
    PersonCardProps,
  } from './person-card.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import Avatar from '@lostgradient/avatar/components/avatar/avatar.svelte';
  import Image from '@lostgradient/image/components/image/image.svelte';

  import type { PersonCardLink, PersonCardProps } from './person-card.types.ts';
  import './person-card.css';

  let {
    name,
    role,
    bio,
    avatarSrc,
    media = 'avatar',
    links,
    layout = 'stacked',
    align,
    headingLevel = 3,
    class: customClassName,
    ...rest
  }: PersonCardProps = $props();

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const tag = $derived(
    `h${Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3}`,
  );

  const resolvedMedia = $derived(media === 'portrait' ? 'portrait' : 'avatar');
  const resolvedLayout = $derived(layout === 'horizontal' ? 'horizontal' : 'stacked');
  // A stacked avatar card centres by default; everything else starts. A horizontal card always starts.
  const resolvedAlign = $derived(
    resolvedLayout === 'horizontal'
      ? 'start'
      : align === 'center' || align === 'start'
        ? align
        : resolvedMedia === 'avatar'
          ? 'center'
          : 'start',
  );

  // Keyed lists throw on a repeated key, so a repeated id keeps only its first link.
  const renderableLinks = $derived.by(() => {
    const seen = new Set<string>();
    const result: PersonCardLink[] = [];
    let hasDuplicates = false;
    for (const link of Array.isArray(links) ? links : []) {
      if (seen.has(link.id)) {
        hasDuplicates = true;
      } else {
        seen.add(link.id);
        result.push(link);
      }
    }
    if (hasDuplicates) {
      devWarn(
        '[cinder/PersonCard] Duplicate link ids detected. Each id must be unique. Duplicates were removed; only the first link with each id is shown.',
      );
    }
    return result;
  });
</script>

{#snippet placeholder()}
  <Avatar class="cinder-person-card__placeholder" shape="square" {name} alt="" />
{/snippet}

<article
  {...rest}
  class={classNames('cinder-person-card', customClassName)}
  data-cinder-media={resolvedMedia}
  data-cinder-layout={resolvedLayout}
  data-cinder-align={resolvedAlign}
>
  <div class="cinder-person-card__layout">
    <div class="cinder-person-card__media">
      {#if resolvedMedia === 'avatar'}
        <Avatar
          class="cinder-person-card__avatar"
          {...avatarSrc ? { src: avatarSrc } : {}}
          {name}
          alt=""
          size="xl"
        />
      {:else if avatarSrc}
        <Image
          class="cinder-person-card__portrait"
          src={avatarSrc}
          alt=""
          ratio="4 / 5"
          fit="cover"
          fallback={placeholder}
        />
      {:else}
        <div class="cinder-person-card__portrait">
          {@render placeholder()}
        </div>
      {/if}
    </div>
    <div class="cinder-person-card__body">
      <svelte:element this={tag} class="cinder-person-card__name">{name}</svelte:element>
      {#if role}
        <p class="cinder-person-card__role">{role}</p>
      {/if}
      {#if bio}
        <p class="cinder-person-card__bio">{bio}</p>
      {/if}
      {#if renderableLinks.length > 0}
        <ul class="cinder-person-card__links">
          {#each renderableLinks as link (link.id)}
            {const Icon = $derived(link.icon)}
            <li>
              <a
                class="cinder-person-card__link"
                href={link.href}
                aria-label={link.label}
                title={link.label}
              >
                <Icon size={20} aria-hidden="true" />
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</article>
