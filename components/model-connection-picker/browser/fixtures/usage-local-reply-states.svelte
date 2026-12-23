<script lang="ts">
  import { Button, Container, Stack, Text } from '@lostgradient/cinder';
  import { UsageBreakdown, type UsageRecord } from '@lostgradient/model-connection-picker/usage';

  import { fromLocalReply, type LocalReply } from './usage-local-reply-adapter.ts';

  // The states the local consumer can be in. Every figure is made up.
  const reply: LocalReply = {
    model: 'Example model large',
    inputTokens: '0',
    cachedTokens: '0',
    thinkingTokens: '0',
  };
  const exhausted = fromLocalReply({
    ...reply,
    allowance: { percentLeft: '0', resetsAt: Date.UTC(2026, 0, 12, 14, 0) },
  });
  const localModel: UsageRecord = {
    model: 'Example local model',
    billing: 'none',
    ranOn: 'worker',
    tokens: {
      input: { quality: 'estimated', value: '900' },
      output: { quality: 'unknown' },
    },
  };
  const unpriced: UsageRecord = {
    model: 'Example preview model',
    billing: 'api-key',
    ranOn: 'worker',
    charge: { kind: 'unpriced' },
  };

  // Still being counted, against a limit the harness only reports.
  const stillCounting = fromLocalReply({
    ...reply,
    inputTokens: '420',
    countedSoFar: 'the first 2 steps',
    allowance: {
      percentLeft: '74',
      resetsAt: Date.UTC(2026, 0, 12, 14, 0),
      reportedOnly: true,
    },
  });

  let outputTokens = $state('1042');
  let corrected = $state(false);
</script>

<Container maxWidth="narrow" padded={false}>
  <Stack gap="var(--cinder-space-6)">
    <div data-testid="empty">
      <Text variant="h4" as="h2">Nothing recorded</Text>
      <UsageBreakdown label="Reply usage, nothing recorded" />
    </div>
    <div data-testid="delayed">
      <Text variant="h4" as="h2">Delayed</Text>
      <UsageBreakdown label="Reply usage, delayed" status="delayed" />
    </div>
    <div data-testid="failed">
      <Text variant="h4" as="h2">Failed to load</Text>
      <UsageBreakdown label="Reply usage, failed to load" status="failed" />
    </div>
    <div data-testid="corrected">
      <Text variant="h4" as="h2">Corrected</Text>
      <UsageBreakdown
        label="Reply usage, corrected"
        usage={{ ...fromLocalReply({ ...reply, outputTokens }), corrected }}
      />
      <Button
        variant="secondary"
        size="sm"
        onclick={() => {
          outputTokens = '1057';
          corrected = true;
        }}
      >
        Correct the count
      </Button>
    </div>
    <div data-testid="partial">
      <Text variant="h4" as="h2">Partial, limit only observed</Text>
      <UsageBreakdown label="Reply usage, partial" usage={stillCounting} />
    </div>
    <div data-testid="exhausted">
      <Text variant="h4" as="h2">Exhausted</Text>
      <UsageBreakdown label="Reply usage, exhausted" usage={exhausted} />
    </div>
    <div data-testid="local-model">
      <Text variant="h4" as="h2">Local model</Text>
      <UsageBreakdown label="Reply usage, local model" usage={localModel} />
    </div>
    <div data-testid="unpriced">
      <Text variant="h4" as="h2">Unpriced</Text>
      <UsageBreakdown label="Reply usage, unpriced" usage={unpriced} />
    </div>
  </Stack>
</Container>
