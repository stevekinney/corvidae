<script lang="ts">
  import RequiredMarker from './required-marker.svelte';
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import {
    ariaInvalid,
    composeDescribedBy,
    describeId,
    errorId as buildErrorId,
  } from './field-control.ts';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Lock from '@lucide/svelte/icons/lock';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { FormFieldContext } from './form-field-context.ts';
  import FormFieldProvider from './form-field-provider.svelte';
  import { classNames } from '../utilities/class-names.ts';
  import '@lostgradient/foundation/components/_field-label.css';
  import '@lostgradient/foundation/components/_form-field-error.css';

  let {
    id,
    label,
    labelVisible = true,
    labelAsCaption,
    description,
    descriptionAction,
    warning,
    warningAction,
    error,
    errorGlyph = 'warning',
    errorAction,
    note,
    managed,
    required = false,
    optional = false,
    disabled = false,
    class: className,
    controlClass,
    labelClass,
    descriptionClass,
    warningClass,
    errorClass,
    descriptionId: descriptionIdOverride,
    errorId: errorIdOverride,
    controlLeading = false,
    controlTrailing = false,
    controlNativeDate = false,
    controlDisabled = false,
    controlInvalid = false,
    fullWidth = false,
    errorMountedOnDemand = false,
    errorBeforeDescription = false,
    control,
    before,
    after,
    message,
    labelSuffix,
    ...rest
  }: {
    id: string;
    label?: string | undefined;
    labelVisible?: boolean | undefined;
    /**
     * Draw the label as a caption tied to the control by `aria-labelledby` instead of a
     * `<label for>`. Left unset, the frame decides: once mounted it looks up the element carrying
     * `id` and draws a caption when that element is missing or cannot be labelled (a
     * `role="slider"` div, a group), so the label never points at nothing.
     */
    labelAsCaption?: boolean | undefined;
    description?: string | undefined;
    /** Rendered after the helper text inside the same paragraph, so it joins `aria-describedby`: a quiet link such as "Where do I get one?". Shown only with `description`. */
    descriptionAction?: Snippet | undefined;
    warning?: string | undefined;
    /** Rendered after the warning inside the same paragraph, such as a link to fix what it says ("Connect a provider"). */
    warningAction?: Snippet | undefined;
    error?: string | undefined;
    /** The glyph drawn before the error message: a triangle for a value that needs fixing, a circle for a conflict. */
    errorGlyph?: 'warning' | 'error' | undefined;
    /** Rendered after the error message inside the same live region, such as a link to the conflicting record. */
    errorAction?: Snippet | undefined;
    /** Neutral explanation drawn under the description, wired into `aria-describedby`. */
    note?: string | undefined;
    managed?:
      | { by?: string | undefined; reason?: string | undefined; message?: string | undefined }
      | undefined;
    required?: boolean | undefined;
    optional?: boolean | undefined;
    disabled?: boolean | undefined;
    class?: string | undefined;
    controlClass?: string | undefined;
    labelClass?: string | undefined;
    descriptionClass?: string | undefined;
    warningClass?: string | undefined;
    errorClass?: string | undefined;
    descriptionId?: string | undefined;
    errorId?: string | undefined;
    controlLeading?: boolean | undefined;
    controlTrailing?: boolean | undefined;
    controlNativeDate?: boolean | undefined;
    controlDisabled?: boolean | undefined;
    controlInvalid?: boolean | undefined;
    fullWidth?: boolean | undefined;
    /**
     * Opt out of the default always-mounted error live region, and only
     * mount the error node once `error` is actually set — so when this flag
     * is `true`, there is no errorless node in the DOM to hide, and no
     * pre-mounted `aria-live` region ready for an announcement.
     *
     * In the default (`false`) mode, the node is always present, and
     * `data-cinder-error` reflects whether `error` is currently set so CSS
     * can hide the errorless node visually without unmounting it — e.g.
     * `.foo__error:not([data-cinder-error])` (see the shared
     * `_form-field-error.css` partial). The node is pre-mounted as an empty
     * `aria-live` region by default because a freshly-mounted live region is
     * not reliably announced by NVDA/JAWS — the node has to exist before an
     * error string is ever assigned into it. Only opt into on-demand
     * mounting when a consumer has a specific reason not to pre-mount.
     */
    errorMountedOnDemand?: boolean | undefined;
    /** Render the error immediately after the control rather than after the field's supporting content. */
    errorBeforeDescription?: boolean | undefined;
    control: Snippet;
    before?: Snippet | undefined;
    after?: Snippet | undefined;
    /** Extra content rendered between description and error, such as a live character counter or a non-error status message. */
    message?: Snippet | undefined;
    /** Rendered beside the label, outside it, so it never joins the control's accessible name: the raw key of a setting, for instance. */
    labelSuffix?: Snippet | undefined;
  } & Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> = $props();

  const labelId = $derived(label ? `${id}-label` : undefined);

  let root: HTMLDivElement | undefined = $state();
  let controlCannotBeLabelled = $state(false);
  const asCaption = $derived(labelAsCaption ?? controlCannotBeLabelled);

  $effect(() => {
    if (labelAsCaption !== undefined || !root || !label) return;
    const field = root;
    const labelIdentifier = `${id}-label`;
    const inspect = () => {
      const target = field.ownerDocument.getElementById(id);
      controlCannotBeLabelled = target ? !isLabelable(target) : holdsOnlyWidgetRoles(field);
      // A control that cannot be labelled by `for` is named by the caption through
      // `aria-labelledby`, unless it already carries its own name.
      if (target && controlCannotBeLabelled && !hasOwnName(target)) {
        target.setAttribute('aria-labelledby', labelIdentifier);
      }
    };
    inspect();
    const observer = new MutationObserver(inspect);
    observer.observe(field, { childList: true, subtree: true });
    return () => observer.disconnect();
  });

  /** Elements a `<label for>` can name: the labelable elements of the HTML specification. */
  function isLabelable(element: Element): boolean {
    const tag = element.localName;
    if (tag === 'input') return (element as HTMLInputElement).type !== 'hidden';
    return ['button', 'meter', 'output', 'progress', 'select', 'textarea'].includes(tag);
  }

  /**
   * With no element carrying `id` (a Slider names its thumbs itself), the label can only be
   * dangling when the field holds an ARIA widget and no labelable element for `for` to find.
   */
  function holdsOnlyWidgetRoles(field: Element): boolean {
    const widget = field.querySelector(
      '[role]:not(svg):not([role="presentation"]):not([role="none"])',
    );
    if (!widget) return false;
    return !Array.from(
      field.querySelectorAll('input, select, textarea, button, meter, output, progress'),
    ).some(isLabelable);
  }

  function hasOwnName(element: Element): boolean {
    return element.hasAttribute('aria-labelledby') || element.hasAttribute('aria-label');
  }
  const descriptionId = $derived(descriptionIdOverride ?? describeId(id, !!description));
  const warningId = $derived(warning ? `${id}-warning` : undefined);
  const managedId = $derived(managed ? `${id}-managed` : undefined);
  const noteId = $derived(note ? `${id}-note` : undefined);
  const errorId = $derived(errorIdOverride ?? buildErrorId(id, !!error));
  const describedBy = $derived(
    composeDescribedBy(descriptionId, noteId, warningId, managedId, errorId),
  );
  const invalid = $derived(ariaInvalid(!!error));
  const needsControlWrapper = $derived(!!controlClass || !!before || !!after);
  const context: FormFieldContext = {
    get controlId() {
      return id;
    },
    get labelId() {
      return labelId;
    },
    get describedBy() {
      return describedBy;
    },
    get descriptionId() {
      return descriptionId;
    },
    get warningId() {
      return warningId;
    },
    get managedId() {
      return managedId;
    },
    get errorId() {
      return errorId;
    },
    get invalid() {
      return invalid;
    },
    get required() {
      return required;
    },
    get disabled() {
      return disabled;
    },
  };
</script>

<div
  {...rest}
  bind:this={root}
  class={classNames('cinder-form-field', className)}
  data-cinder-full-width={fullWidth ? '' : undefined}
  data-cinder-managed={managed ? '' : undefined}
  data-cinder-managed-by={managed?.by || undefined}
>
  {#snippet labelElement()}
    <svelte:element
      this={asCaption ? 'span' : 'label'}
      id={labelId}
      for={asCaption ? undefined : id}
      class={classNames('cinder-form-field__label', labelClass, !labelVisible && 'cinder-sr-only')}
      data-disabled={disabled || undefined}
    >
      {label}
      {#if required}
        <RequiredMarker />
      {:else if optional}
        <span class="cinder-_optional-marker">Optional</span>
      {/if}
    </svelte:element>
  {/snippet}
  {#if label}
    {#if labelSuffix}
      <div class="cinder-form-field__label-row">
        {@render labelElement()}
        {@render labelSuffix()}
      </div>
    {:else}
      {@render labelElement()}
    {/if}
  {/if}

  <!-- `data-cinder-full-width` mirrors the frame's own marker onto the wrapper:
       ancestors that detect a full-width control by direct child (access-gate.css's
       `:has(> .cinder-form-field > [data-cinder-full-width])`) keep matching when
       the control sits inside this wrapper instead of directly in the frame. -->
  {#if needsControlWrapper}<div
      class={classNames('cinder-form-field__control', controlClass)}
      data-cinder-full-width={fullWidth ? '' : undefined}
      data-leading={controlLeading ? '' : undefined}
      data-trailing={controlTrailing ? '' : undefined}
      data-native-date={controlNativeDate ? '' : undefined}
      data-disabled={controlDisabled ? '' : undefined}
      data-invalid={controlInvalid ? '' : undefined}
    >
      {#if before}{@render before()}{/if}
      <FormFieldProvider {context}>{@render control()}</FormFieldProvider>
      {#if after}{@render after()}{/if}
    </div>{:else}<FormFieldProvider {context}>{@render control()}</FormFieldProvider>{/if}

  {#snippet errorElement()}
    {#if error || !errorMountedOnDemand}
      <p
        id={errorId}
        class={classNames('cinder-form-field__error', errorClass)}
        aria-live="polite"
        data-cinder-error={error ? '' : undefined}
      >
        {#if error}{#if errorGlyph === 'error'}<CircleAlert
              size={14}
              aria-hidden="true"
              class="cinder-form-field__glyph"
            />{:else}<TriangleAlert
              size={14}
              aria-hidden="true"
              class="cinder-form-field__glyph"
            />{/if}<span class="cinder-form-field__error-body"
            ><span class="cinder-form-field__error-text">{error}</span
            >{#if errorAction}{' '}{@render errorAction()}{/if}</span
          >{/if}
      </p>
    {/if}
  {/snippet}
  {#if errorBeforeDescription}{@render errorElement()}{/if}
  {#if description}
    <p id={descriptionId} class={classNames('cinder-form-field__description', descriptionClass)}>
      {description}{#if descriptionAction}{' '}{@render descriptionAction()}{/if}
    </p>
  {/if}
  {#if note}
    <p id={noteId} class="cinder-form-field__note">{note}</p>
  {/if}
  {#if warning}
    <p id={warningId} class={classNames('cinder-form-field__warning', warningClass)}>
      {warning}{#if warningAction}{' '}{@render warningAction()}{/if}
    </p>
  {/if}
  {#if managed}
    <p id={managedId} class="cinder-form-field__managed">
      <Lock size={14} aria-hidden="true" class="cinder-form-field__glyph" />
      <span>
        {managed.message ??
          `${managed.by ? `Managed by ${managed.by}` : 'Managed by policy'}${
            managed.reason ? `: ${managed.reason}` : ''
          }`}
      </span>
    </p>
  {/if}
  {#if message}{@render message()}{/if}
  {#if !errorBeforeDescription}{@render errorElement()}{/if}
</div>
