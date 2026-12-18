<script lang="ts" module>
  export const title = 'Stacked with a privacy note';
  export const description =
    'The button under the field, and a privacy line linked to the field for assistive technology.';
</script>

<script lang="ts">
  import { NewsletterSignup } from '@lostgradient/cinder';

  function subscribe(): Promise<void> {
    return Promise.resolve();
  }
</script>

<NewsletterSignup
  layout="stacked"
  label="Work email"
  placeholder="you@example.com"
  submitLabel="Join the list"
  successMessage="You are on the list. We will write once a month."
  onSubmit={subscribe}
>
  {#snippet note()}
    We send one email a month. Unsubscribe at any time.
  {/snippet}
</NewsletterSignup>
