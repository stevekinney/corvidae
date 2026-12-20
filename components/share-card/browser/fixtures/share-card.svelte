<script lang="ts">
  import { default as ShareCard } from '@lostgradient/share-card/components/share-card/index.ts';
</script>

<div class="example-frame">
  <ShareCard
    value="https://app.example.com/invite/abc123xyz"
    title="Invite a teammate"
    description="Share this link to invite someone to your workspace."
    copyLinkLabel="Copy invite link"
    copiedLabel="Copied!"
  />
</div>

<style>
  .example-frame {
    max-width: 22rem;
  }
</style>
