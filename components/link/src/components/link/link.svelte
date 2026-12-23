<script lang="ts" module>
  export type { LinkProps, LinkColor, LinkUnderline, LinkVariant } from './link.types.ts';
</script>

<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import type { HTMLAttributes } from 'svelte/elements';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { LinkProps } from './link.types.ts';
  import './link.css';

  let {
    href,
    underline,
    color = 'primary',
    variant = 'inline',
    touchTarget = false,
    external = false,
    newTabLabel = '(opens in a new tab)',
    disabled = false,
    target,
    rel,
    // Pulled out of `rest` so a consumer-supplied tabindex never lands on the disabled
    // <span> (which would make a "disabled" link focusable). Applied only to the enabled <a>.
    tabindex,
    class: className,
    children,
    ...rest
  }: LinkProps = $props();

  // The disabled branch renders a <span>. The per-branch cast mirrors the pattern
  // used in navigation-item.svelte (anchorAttributes / buttonAttributes): once the
  // template discriminant has chosen the element, this cast is safe and keeps
  // svelte-check clean by matching the element's expected attribute type.
  const spanAttributes = $derived(
    rest as Omit<HTMLAttributes<HTMLSpanElement>, 'class' | 'aria-disabled'>,
  );

  // Consumer target takes precedence; `external` only supplies "_blank" when the consumer
  // did not pass a target.
  const resolvedTarget = $derived(disabled ? undefined : external && !target ? '_blank' : target);

  // Merge "noopener noreferrer" into rel whenever the link opens in a NEW TAB —
  // either via `external` or any resolved target of "_blank" (case-insensitively, since
  // HTML target keywords are case-insensitive) — so a `target="_blank"` passed without
  // `external` can't open a reverse-tabnabbing window. The whole rel is de-duplicated
  // case-insensitively: a consumer rel of "noopener noopener" or "NoOpener" collapses to
  // a single token and the safe tokens aren't re-added.
  const resolvedRel = $derived.by(() => {
    if (disabled) return undefined;
    const needsSafeRel = external || resolvedTarget?.toLowerCase() === '_blank';
    const consumerParts = (rel ?? '').split(/\s+/).filter(Boolean);
    const seen = new Set<string>();
    const merged: string[] = [];
    // De-dupe consumer-provided tokens too (keep first occurrence, original casing).
    for (const part of consumerParts) {
      const key = part.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(part);
      }
    }
    if (needsSafeRel) {
      for (const part of ['noopener', 'noreferrer']) {
        if (!seen.has(part)) {
          seen.add(part);
          merged.push(part);
        }
      }
    }
    return merged.length > 0 ? merged.join(' ') : undefined;
  });

  // An external link that opens a new tab says so in its accessible name (WCAG technique G201).
  const saysNewTab = $derived(external && resolvedTarget?.toLowerCase() === '_blank');

  const resolvedClass = $derived(classNames('cinder-link', className));
  // An unknown variant behaves as an inline link rather than a root attribute no rule matches.
  const more = $derived(variant === 'more');
  // A link is underlined unless a page asks otherwise: colour alone does not mark a link (WCAG
  // 1.4.1), so the resting default carries a non-colour cue. The `more` form has its chevron as
  // that cue and keeps the quieter underline-on-hover.
  const resolvedUnderline = $derived(underline ?? (more ? 'hover' : 'always'));
</script>

<!-- The "more" form ends in a chevron, which says the link leads on to a page of its own. It has
     branches of its own, so an inline link renders exactly what it always did: its children and
     nothing else, with no whitespace, chevron or block anchor beside them (COR-2329). The chevron
     follows the words with no whitespace between them, so the text is the words alone. -->
{#if more && disabled}
  <span
    {...spanAttributes}
    class={resolvedClass}
    aria-disabled="true"
    data-cinder-link
    data-underline={resolvedUnderline}
    data-color={color}
    data-variant="more"
    data-cinder-touch-target={undefined}
    data-disabled
    ><span class="cinder-link__label">{@render children()}</span><ChevronRight
      class="cinder-link__chevron"
      aria-hidden="true"
    /></span
  >
{:else if more}
  <a
    {...rest}
    {href}
    {tabindex}
    target={resolvedTarget}
    rel={resolvedRel}
    class={resolvedClass}
    data-cinder-link
    data-underline={resolvedUnderline}
    data-color={color}
    data-variant="more"
    data-cinder-touch-target={undefined}
    ><span class="cinder-link__label">{@render children()}</span>{#if saysNewTab}<span
        class="cinder-sr-only">{` ${newTabLabel}`}</span
      >{/if}<ChevronRight class="cinder-link__chevron" aria-hidden="true" /></a
  >
{:else if disabled}
  <!--
    Disabled link: rendered as <span> with aria-disabled="true" so assistive technology
    understands the element is not interactive. The href is intentionally withheld — a
    disabled link in prose represents content the user cannot access right now.
  -->
  <span
    {...spanAttributes}
    class={resolvedClass}
    aria-disabled="true"
    data-cinder-link
    data-underline={resolvedUnderline}
    data-color={color}
    data-cinder-touch-target={touchTarget === true ? '' : undefined}
    data-disabled
  >
    {@render children()}
  </span>
{:else if saysNewTab}
  <!-- A branch of its own, so an ordinary link renders its children and nothing else. -->
  <a
    {...rest}
    {href}
    {tabindex}
    target={resolvedTarget}
    rel={resolvedRel}
    class={resolvedClass}
    data-cinder-link
    data-underline={resolvedUnderline}
    data-color={color}
    data-cinder-touch-target={touchTarget === true ? '' : undefined}
    >{@render children()}<span class="cinder-sr-only">{` ${newTabLabel}`}</span></a
  >
{:else}
  <a
    {...rest}
    {href}
    {tabindex}
    target={resolvedTarget}
    rel={resolvedRel}
    class={resolvedClass}
    data-cinder-link
    data-underline={resolvedUnderline}
    data-color={color}
    data-cinder-touch-target={touchTarget === true ? '' : undefined}
  >
    {@render children()}
  </a>
{/if}
