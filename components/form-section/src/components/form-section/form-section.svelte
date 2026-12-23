<script lang="ts" module>
  const headingTags: Record<FormSectionHeadingLevel, string> = {
    2: 'h2',
    3: 'h3',
    4: 'h4',
    5: 'h5',
    6: 'h6',
  };

  export type { FormSectionHeadingLevel, FormSectionProps } from './form-section.types.ts';
</script>

<script lang="ts">
  import type { FormSectionHeadingLevel, FormSectionProps } from './form-section.types.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './form-section.css';

  let {
    as = 'section',
    heading,
    headingLevel = 2,
    description,
    descriptionContent,
    meta,
    metaAlign = 'inline',
    columns = 2,
    gap = 'default',
    grouped = false,
    borderTone = 'default',
    class: className,
    children,
  }: FormSectionProps = $props();

  // Re-check reactively: `as` and `heading` are ordinary (non-bindable) props
  // that a parent can change on re-render, so the warning must fire whenever the
  // combination becomes invalid, not only at mount. devWarn self-gates on DEV.
  $effect(() => {
    if (as === 'fieldset' && !heading) {
      devWarn(
        '[cinder/FormSection] `as="fieldset"` requires a `heading` prop — a fieldset without a legend has no accessible group name.',
      );
    }
  });

  const headingTag = $derived(headingTags[headingLevel] ?? 'h2');
  const columnCount = $derived(grouped ? 1 : columns);
</script>

{#if as === 'fieldset'}
  <fieldset
    class={classNames('cinder-form-section', className)}
    data-columns={columnCount}
    data-meta-align={metaAlign === 'end' ? metaAlign : undefined}
    data-gap={gap}
    data-grouped={grouped ? 'true' : undefined}
    data-cinder-border-tone={grouped ? borderTone : undefined}
  >
    {#if heading}
      <legend class="cinder-form-section__legend"
        >{heading}{#if meta}<span class="cinder-form-section__meta">{meta}</span>{/if}</legend
      >
    {/if}
    {#if descriptionContent}
      <p class="cinder-form-section__description">{@render descriptionContent()}</p>
    {:else if description}
      <p class="cinder-form-section__description">{description}</p>
    {/if}
    {#if children}
      <div class="cinder-form-section__grid">
        {@render children()}
      </div>
    {/if}
  </fieldset>
{:else}
  <section
    class={classNames('cinder-form-section', className)}
    data-columns={columnCount}
    data-meta-align={metaAlign === 'end' ? metaAlign : undefined}
    data-gap={gap}
    data-grouped={grouped ? 'true' : undefined}
    data-cinder-border-tone={grouped ? borderTone : undefined}
  >
    {#if heading && meta}
      <div class="cinder-form-section__title">
        <svelte:element
          this={headingTag}
          class="cinder-form-section__heading"
          data-level={headingLevel}
        >
          {heading}
        </svelte:element>
        <span class="cinder-form-section__meta">{meta}</span>
      </div>
    {:else if heading}
      <svelte:element
        this={headingTag}
        class="cinder-form-section__heading"
        data-level={headingLevel}
      >
        {heading}
      </svelte:element>
    {/if}
    {#if descriptionContent}
      <p class="cinder-form-section__description">{@render descriptionContent()}</p>
    {:else if description}
      <p class="cinder-form-section__description">{description}</p>
    {/if}
    {#if children}
      <div class="cinder-form-section__grid">
        {@render children()}
      </div>
    {/if}
  </section>
{/if}
