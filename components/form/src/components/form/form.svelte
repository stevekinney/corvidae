<script lang="ts" module>
  export type { FormProps, FormSubmitContext } from './form.types.ts';
</script>

<script lang="ts">
  import { tick } from 'svelte';

  import type { FormProps } from './form.types.ts';
  import { focusFirstProblem, PROBLEM_SELECTOR } from './focus-first-problem.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import VisuallyHiddenLiveRegion from '@lostgradient/foundation/components/_visually-hidden-live-region.svelte';
  import './form.css';

  let {
    onSubmit,
    children,
    class: className,
    readingColumn = true,
    focusProblemOnSubmit = true,
    ...rest
  }: FormProps = $props();
  let submitting = $state(false);
  let formElement: HTMLFormElement | undefined = $state();
  // What the live region says after a failed submit: how many fields have a problem.
  let problemSummary = $state('');
  let problemAnnouncement = $state(0);

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    if (!onSubmit) return;
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    try {
      await onSubmit(event);
    } finally {
      submitting = false;
      // A press on a Save that stays enabled is how an invalid form is told about its problems:
      // once the handler has put its messages at the fields, focus goes to the first of them.
      if (focusProblemOnSubmit) {
        await tick();
        if (formElement && focusFirstProblem(formElement)) {
          // Focus lands on one field, so say how many there are before the person tabs on.
          const count = formElement.querySelectorAll(PROBLEM_SELECTOR).length;
          problemSummary = count === 1 ? '1 problem to fix' : `${count} problems to fix`;
          problemAnnouncement += 1;
        } else {
          problemSummary = '';
        }
      }
    }
  }
</script>

<form
  {...rest}
  bind:this={formElement}
  class={classNames('cinder-form', className)}
  data-cinder-reading-column={readingColumn ? '' : undefined}
  data-cinder-submitting={submitting ? '' : undefined}
  onsubmit={handleSubmit}
>
  {@render children?.({ submitting })}
  {#if focusProblemOnSubmit}
    <VisuallyHiddenLiveRegion message={problemSummary} announcementSequence={problemAnnouncement} />
  {/if}
</form>
