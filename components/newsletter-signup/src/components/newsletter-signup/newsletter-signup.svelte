<script lang="ts" module>
  export type { NewsletterSignupLayout, NewsletterSignupProps } from './newsletter-signup.types.ts';
</script>

<script lang="ts">
  import { tick } from 'svelte';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import { Check } from '@lostgradient/foundation/components/icons/index.ts';
  import Input from '@lostgradient/input/components/input/input.svelte';

  import type { NewsletterSignupProps } from './newsletter-signup.types.ts';
  import './newsletter-signup.css';

  let {
    onSubmit,
    action,
    method = 'post',
    emailName = 'email',
    hiddenFields = {},
    label = 'Email address',
    labelVisible = true,
    placeholder,
    submitLabel = 'Subscribe',
    note,
    layout = 'inline',
    successMessage = 'Thanks for subscribing. Check your inbox to confirm.',
    errorMessage = 'Something went wrong. Try again.',
    class: customClassName,
    ...rest
  }: NewsletterSignupProps = $props();

  const generatedId = $props.id();
  const inputId = `${generatedId}-email`;
  const noteId = `${generatedId}-note`;

  let email = $state('');
  let pending = $state(false);
  let succeeded = $state(false);
  let failed = $state(false);
  let successElement: HTMLParagraphElement | undefined = $state();

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    // With somewhere to send it and no callback, the browser sends it, as it does unhydrated.
    if (action !== undefined && onSubmit === undefined) return;
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (pending) return;
    // Native email validation: an invalid address shows the browser's own message and sends nothing.
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    pending = true;
    failed = false;
    try {
      await onSubmit?.(email.trim());
      // The form is about to be removed; focus inside it would fall to the page body.
      const focusWasInForm = form.contains(document.activeElement);
      succeeded = true;
      if (focusWasInForm) {
        await tick();
        successElement?.focus();
      }
    } catch {
      failed = true;
    } finally {
      pending = false;
    }
  }
</script>

<div
  {...rest}
  class={classNames('cinder-newsletter-signup', customClassName)}
  data-cinder-layout={layout}
>
  {#if !succeeded}
    <form class="cinder-newsletter-signup__form" {action} {method} onsubmit={handleSubmit}>
      {#each Object.entries(hiddenFields) as [name, value] (name)}
        <input type="hidden" {name} {value} />
      {/each}
      <div class="cinder-newsletter-signup__field">
        <Input
          id={inputId}
          bind:value={email}
          type="email"
          name={emailName}
          autocomplete="email"
          required
          {label}
          {labelVisible}
          {placeholder}
          aria-describedby={note ? noteId : undefined}
        />
      </div>
      <Button
        type="submit"
        variant="primary"
        touchFace
        label={submitLabel}
        loading={pending}
        loadingStatus="Subscribing…"
      />
    </form>
    {#if note}
      <p id={noteId} class="cinder-newsletter-signup__note">{@render note()}</p>
    {/if}
    {#if failed}
      <p class="cinder-newsletter-signup__error" role="alert">{errorMessage}</p>
    {/if}
  {/if}
  <!-- Mounted from the start so the success message is announced when it appears. -->
  <div class="cinder-newsletter-signup__status" role="status">
    {#if succeeded}
      <p bind:this={successElement} class="cinder-newsletter-signup__success" tabindex="-1">
        <Check size={16} aria-hidden="true" class="cinder-newsletter-signup__success-icon" />
        <span>{successMessage}</span>
      </p>
    {/if}
  </div>
</div>
