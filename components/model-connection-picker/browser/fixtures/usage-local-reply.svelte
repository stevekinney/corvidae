<script lang="ts">
  import { Container, Stack, Text } from '@lostgradient/cinder';
  import { UsageBreakdown } from '@lostgradient/model-connection-picker/usage';

  import { fromLocalReply, type LocalReply } from './usage-local-reply-adapter.ts';

  // A local app's reply on a subscription: once with an allowance nobody reports, once with a share
  // the provider states.
  const reply: LocalReply = {
    model: 'Example model large',
    inputTokens: '18250',
    cachedTokens: '16000',
    outputTokens: '1042',
    thinkingTokens: '600',
  };
  const resetsAt = Date.UTC(2026, 0, 12, 14, 0);
</script>

<Container maxWidth="narrow" padded={false}>
  <Stack gap="var(--cinder-space-6)">
    <div data-testid="allowance-unknown">
      <Text variant="h4" as="h2">Allowance not reported</Text>
      <UsageBreakdown label="Reply usage, allowance not reported" usage={fromLocalReply(reply)} />
    </div>
    <div data-testid="share-left">
      <Text variant="h4" as="h2">38 percent left</Text>
      <UsageBreakdown
        label="Reply usage, 38 percent left"
        usage={fromLocalReply({ ...reply, allowance: { percentLeft: '38', resetsAt } })}
      />
    </div>
  </Stack>
</Container>
