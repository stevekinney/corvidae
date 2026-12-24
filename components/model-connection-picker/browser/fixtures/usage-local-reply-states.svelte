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
    allowance: {
      percentLeft: '0',
      resetsAt: Date.UTC(2026, 0, 12, 14, 0),
      enforcement: 'enforced',
    },
  });
  const localModel: UsageRecord = {
    model: 'Example local model',
    billing: 'none',
    runtime: 'local',
    tokens: {
      input: { quality: 'estimated', value: '900' },
      output: { quality: 'unknown' },
    },
  };
  const unpriced: UsageRecord = {
    model: 'Example preview model',
    billing: 'api-key',
    runtime: 'customer-managed',
    charge: { kind: 'unpriced' },
  };
  // A person's own key, charged, against limits the harness keeps.
  const charged: UsageRecord = {
    model: 'Example model small',
    billing: 'api-key',
    runtime: 'customer-managed',
    tokens: {
      input: { quality: 'provider-reported', value: '2400' },
      output: { quality: 'provider-reported', value: '310' },
      total: { quality: 'provider-reported', value: '2710' },
    },
    charge: {
      kind: 'charged',
      amounts: [{ quality: 'provider-reported', value: '0.0042', currency: 'USD' }],
    },
    quotas: [
      {
        label: 'Daily requests',
        remaining: { quality: 'provider-reported', value: '120', unit: 'requests' },
        limit: { quality: 'provider-reported', value: '500', unit: 'requests' },
      },
      {
        label: 'Daily tokens',
        used: { quality: 'estimated', value: '2710', unit: 'tokens' },
        limit: { quality: 'unknown' },
      },
    ],
  };
  // A reply whose record did not parse: nothing is guessed.
  const malformed: UsageRecord = {
    billing: 'api-key',
    runtime: 'unknown',
    tokens: {
      input: { quality: 'provider-reported', value: '1e3' },
      output: { quality: 'provider-reported', value: '-1' },
    },
    charge: {
      kind: 'charged',
      amounts: [{ quality: 'provider-reported', value: 'free', currency: 'USD' }],
    },
  };

  // Still being counted, against a limit the harness only reports.
  const stillCounting = fromLocalReply({
    ...reply,
    inputTokens: '420',
    countedSoFar: 'the first 2 steps',
    allowance: {
      percentLeft: '74',
      resetsAt: Date.UTC(2026, 0, 12, 14, 0),
      enforcement: 'observed',
    },
  });

  let outputTokens = $state('1042');
  let corrected = $state(false);
</script>

<Container maxWidth="narrow" padded={false}>
  <Stack gap="var(--cinder-space-8)">
    <div data-testid="loading">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Loading</Text>
        <UsageBreakdown label="Reply usage, loading" status="loading" />
      </Stack>
    </div>
    <div data-testid="empty">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Nothing recorded</Text>
        <UsageBreakdown label="Reply usage, nothing recorded" />
      </Stack>
    </div>
    <div data-testid="delayed">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Delayed</Text>
        <UsageBreakdown label="Reply usage, delayed" status="delayed" />
      </Stack>
    </div>
    <div data-testid="failed">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Failed to load</Text>
        <UsageBreakdown label="Reply usage, failed to load" status="failed" />
      </Stack>
    </div>
    <div data-testid="charged">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Own key, charged</Text>
        <UsageBreakdown label="Reply usage, own key" usage={charged} />
      </Stack>
    </div>
    <div data-testid="malformed">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Malformed values</Text>
        <UsageBreakdown label="Reply usage, malformed" usage={malformed} />
      </Stack>
    </div>
    <div data-testid="corrected">
      <Stack gap="var(--cinder-space-4)">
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
      </Stack>
    </div>
    <div data-testid="partial">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Partial, limit only observed</Text>
        <UsageBreakdown label="Reply usage, partial" usage={stillCounting} />
      </Stack>
    </div>
    <div data-testid="exhausted">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Exhausted</Text>
        <UsageBreakdown label="Reply usage, exhausted" usage={exhausted} />
      </Stack>
    </div>
    <div data-testid="local-model">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Local model</Text>
        <UsageBreakdown label="Reply usage, local model" usage={localModel} />
      </Stack>
    </div>
    <div data-testid="unpriced">
      <Stack gap="var(--cinder-space-4)">
        <Text variant="h4" as="h2">Unpriced</Text>
        <UsageBreakdown label="Reply usage, unpriced" usage={unpriced} />
      </Stack>
    </div>
  </Stack>
</Container>
