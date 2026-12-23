<script lang="ts">
  import { Container, Stack, Text } from '@lostgradient/cinder';
  import { UsageBreakdown } from '@lostgradient/model-connection-picker/usage';

  import { fromLocalReply, type LocalReply } from './usage-local-reply-adapter.ts';

  // A local app's reply on a subscription: once with an allowance nobody reports, once with the
  // five-hour and weekly shares the provider states.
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
  <Stack gap="var(--cinder-space-8)">
    <div data-testid="allowance-unknown">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Allowance not reported</Text>
        <UsageBreakdown label="Reply usage, allowance not reported" usage={fromLocalReply(reply)} />
      </Stack>
    </div>
    <div data-testid="share-left">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Two allowances</Text>
        <UsageBreakdown
          label="Reply usage, two allowances"
          usage={fromLocalReply({
            ...reply,
            allowance: { percentLeft: '38', resetsAt, enforcement: 'enforced' },
            weeklyAllowance: { percentLeft: '81.50', resetsAt: Date.UTC(2026, 0, 19, 9, 0) },
          })}
        />
      </Stack>
    </div>
  </Stack>
</Container>
