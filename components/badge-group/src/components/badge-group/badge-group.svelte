<script lang="ts" module>
  export type {
    BadgeGroupPlacement,
    BadgeGroupProps,
    BadgeGroupSize,
    BadgeGroupTone,
  } from './badge-group.types.ts';
</script>

<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import type { HTMLAnchorAttributes, HTMLAttributes } from 'svelte/elements';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';

  import type { BadgeGroupProps } from './badge-group.types.ts';
  import './badge-group.css';

  let {
    badge,
    message,
    href,
    tone = 'accent',
    badgePlacement = 'start',
    size = 'md',
    class: customClassName,
    ...rest
  }: BadgeGroupProps = $props();

  // A value outside the allow-list falls back to the default, never to an attribute no rule matches.
  const safeTone = $derived(
    tone === 'neutral' || tone === 'success' || tone === 'warning' || tone === 'danger'
      ? tone
      : 'accent',
  );
  const safeSize = $derived(size === 'sm' ? 'sm' : 'md');
  const safePlacement = $derived(badgePlacement === 'end' ? 'end' : 'start');
  // An empty href is no link: an anchor with no destination is not focusable.
  const linkHref = $derived(typeof href === 'string' && href !== '' ? href : undefined);

  const anchorAttributes = $derived(rest as Omit<HTMLAnchorAttributes, 'class' | 'children'>);
  const spanAttributes = $derived(
    rest as Omit<HTMLAttributes<HTMLSpanElement>, 'class' | 'children'>,
  );

  // A link that opens a new tab cannot reach back to this page through `window.opener`.
  const rel = $derived.by(() => {
    if (anchorAttributes.target?.toLowerCase() !== '_blank') return anchorAttributes.rel;
    const tokens = (anchorAttributes.rel ?? '').split(/\s+/).filter(Boolean);
    for (const token of ['noopener', 'noreferrer']) {
      if (!tokens.some((existing) => existing.toLowerCase() === token)) tokens.push(token);
    }
    return tokens.join(' ');
  });
</script>

<!-- The badge is a plain span, so nothing interactive nests in the link and it keeps one tab stop
     and one name. A space between the two keeps the name "New We just shipped…", not "NewWe". -->
{#snippet content()}
  <Badge variant={safeTone} size={safeSize}>{badge}</Badge>{' '}<span
    class="cinder-badge-group__message"
    >{message}{#if linkHref}<ArrowRight
        class="cinder-badge-group__arrow"
        aria-hidden="true"
      />{/if}</span
  >
{/snippet}

{#if linkHref}
  <a
    {...anchorAttributes}
    href={linkHref}
    {rel}
    class={classNames('cinder-badge-group', customClassName)}
    data-cinder-tone={safeTone}
    data-cinder-size={safeSize}
    data-cinder-badge-placement={safePlacement}
    data-cinder-interactive=""
  >
    {@render content()}
  </a>
{:else}
  <span
    {...spanAttributes}
    class={classNames('cinder-badge-group', customClassName)}
    data-cinder-tone={safeTone}
    data-cinder-size={safeSize}
    data-cinder-badge-placement={safePlacement}
  >
    {@render content()}
  </span>
{/if}
