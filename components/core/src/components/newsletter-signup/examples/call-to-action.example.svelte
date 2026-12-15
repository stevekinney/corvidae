<script lang="ts" module>
  export const title = 'In a justified CallToAction';
  export const description =
    'The sign-up as the actions of a justified CallToAction on a faint accent tint.';
</script>

<script lang="ts">
  import { CallToAction, NewsletterSignup } from '@lostgradient/cinder';

  function subscribe(): Promise<void> {
    return Promise.resolve();
  }
</script>

<CallToAction
  layout="justified"
  tone="tint"
  title="Get the changelog in your inbox"
  description="One email a month: what shipped, what changed, and what is next."
>
  {#snippet actions()}
    <NewsletterSignup placeholder="you@example.com" onSubmit={subscribe}>
      {#snippet note()}
        We never share your address.
      {/snippet}
    </NewsletterSignup>
  {/snippet}
</CallToAction>
