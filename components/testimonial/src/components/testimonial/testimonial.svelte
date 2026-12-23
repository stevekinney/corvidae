<script lang="ts" module>
  export type {
    TestimonialAlign,
    TestimonialAuthor,
    TestimonialProps,
    TestimonialSize,
    TestimonialSurface,
  } from './testimonial.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Avatar from '@lostgradient/avatar/components/avatar/avatar.svelte';
  import Rating from '@lostgradient/rating/components/rating/rating.svelte';

  import type { TestimonialProps } from './testimonial.types.ts';
  import './testimonial.css';

  let {
    quote,
    author,
    logo,
    rating,
    size = 'default',
    align = 'start',
    surface = 'none',
    class: customClassName,
    ...rest
  }: TestimonialProps = $props();

  const generatedId = $props.id();

  // An untyped caller's value is clamped into 0–5 and a non-number draws no rating at all.
  const ratingValue = $derived(
    typeof rating === 'number' && Number.isFinite(rating)
      ? Math.min(5, Math.max(0, rating))
      : undefined,
  );
</script>

<figure
  {...rest}
  class={classNames('cinder-testimonial', customClassName)}
  data-cinder-size={size === 'featured' ? 'featured' : undefined}
  data-cinder-align={align === 'center' ? 'center' : undefined}
  data-cinder-surface={surface === 'card' ? 'card' : undefined}
>
  {#if logo}
    <div class="cinder-testimonial__logo">{@render logo()}</div>
  {/if}
  {#if ratingValue !== undefined}
    <Rating
      id={`${generatedId}-rating`}
      class="cinder-testimonial__rating"
      value={ratingValue}
      precision={Number.isInteger(ratingValue) ? 'whole' : 'half'}
      aria-label="Rating"
      readonly
    />
  {/if}
  <blockquote class="cinder-testimonial__quote"><p>{quote}</p></blockquote>
  <figcaption class="cinder-testimonial__author">
    <!-- The name is printed beside the avatar, so the avatar adds nothing for assistive technology. -->
    <Avatar
      name={author.name}
      src={author.avatarSrc ?? ''}
      alt=""
      size={size === 'featured' ? 'lg' : 'md'}
    />
    <span class="cinder-testimonial__identity">
      <span class="cinder-testimonial__name">{author.name}</span>
      {#if author.role}
        <span class="cinder-testimonial__role">{author.role}</span>
      {/if}
    </span>
  </figcaption>
</figure>
