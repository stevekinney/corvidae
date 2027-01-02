<script lang="ts">
  import { NewsletterSignup } from '@lostgradient/cinder';
</script>

<div style="padding: var(--cinder-space-4);">
  <NewsletterSignup placeholder="you@example.com" onSubmit={() => Promise.resolve()} />
</div>
