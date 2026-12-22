<script lang="ts">
  /**
   * The native control behind a field whose own surface a form cannot read, such as a rich-text
   * `contenteditable`. A hidden input carries the value, so form association (including `form`),
   * a disabled fieldset, duplicate names and submission before hydration all behave natively.
   *
   * A hidden input takes no constraint validation, so a required field also gets a proxy: a text
   * input no one can see or tab to, empty exactly while the value is empty. Its `invalid` event is
   * the form refusing to submit.
   */
  import { untrack } from 'svelte';

  let {
    value: initialValue,
    name,
    form,
    disabled = false,
    required = false,
    oninvalid,
    onreset,
  }: {
    /** The value rendered before anything calls `write`. Later values arrive through `write`. */
    value: string;
    name?: string | undefined;
    /** Id of the form the value belongs to, when the field is not inside it. */
    form?: string | undefined;
    disabled?: boolean | undefined;
    /** Whether an empty value blocks the form. */
    required?: boolean | undefined;
    /** The form refused an empty value. The browser's own bubble is suppressed. */
    oninvalid?: ((message: string) => void) | undefined;
    /**
     * The form is being reset. Called as the event fires, so the owner can note what it holds; the
     * returned function writes its initial value back, unless the reset is prevented.
     */
    onreset?: (() => () => void) | undefined;
  } = $props();

  let current = $state(untrack(() => initialValue));
  let input: HTMLInputElement | undefined = $state();
  let proxy: HTMLInputElement | undefined = $state();

  /** Sets the submitted value at once, so form data built in the same task carries it. */
  export function write(next: string): void {
    current = next;
    if (input) input.value = next;
    if (proxy) proxy.value = next === '' ? '' : 'filled';
  }

  $effect(() => {
    void form;
    const owner = input?.form;
    if (!owner) return;
    const reset = (event: Event): void => {
      const apply = onreset?.();
      // Deferred, because a later listener may still prevent the reset.
      setTimeout(() => {
        if (!event.defaultPrevented) apply?.();
      }, 0);
    };
    owner.addEventListener('reset', reset);
    return () => owner.removeEventListener('reset', reset);
  });
</script>

<input bind:this={input} type="hidden" {name} {form} value={current} {disabled} />
{#if required}
  <input
    bind:this={proxy}
    type="text"
    tabindex="-1"
    aria-hidden="true"
    class="cinder-_form-value-proxy"
    {form}
    value={current === '' ? '' : 'filled'}
    required
    {disabled}
    oninvalid={(event) => {
      event.preventDefault();
      oninvalid?.(event.currentTarget.validationMessage || 'Please fill out this field.');
    }}
  />
{/if}

<style>
  .cinder-_form-value-proxy {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    opacity: 0;
    pointer-events: none;
  }
</style>
