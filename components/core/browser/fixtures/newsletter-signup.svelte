<script lang="ts">
  import { NewsletterSignup } from '@lostgradient/cinder';
</script>

<div class="newsletter-fixture">
  <NewsletterSignup placeholder="you@example.com" onSubmit={() => Promise.resolve()} />
</div>

<style>
  .newsletter-fixture {
    padding: var(--cinder-space-4);
  }
</style>
