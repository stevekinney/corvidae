<script lang="ts" module>
  export const title = 'Inline';
  export const description =
    'The field and the button on one row when there is room; the button wraps below a narrow field. The callback here resolves after a pause, so the pending and success states show.';
</script>

<script lang="ts">
  import { NewsletterSignup } from '@lostgradient/cinder';

  function subscribe(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 800));
  }
</script>

<NewsletterSignup placeholder="you@example.com" onSubmit={subscribe} />
