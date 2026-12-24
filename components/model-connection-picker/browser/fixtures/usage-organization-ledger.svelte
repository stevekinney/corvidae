<script lang="ts">
  import { Container, Stack, Text } from '@lostgradient/cinder';
  import { UsageBreakdown } from '@lostgradient/model-connection-picker/usage';

  import { fromLedgerMonth } from './usage-organization-ledger-adapter.ts';

  // A hosted organization's month, kept in UTC: two currencies, a list price, a budget that blocks,
  // a provider's request and credit limits, and calls still to be counted. Every figure is made up.
  const month = fromLedgerMonth({
    inputTokens: '48201554',
    outputTokens: '2210087',
    totalTokens: '50411641',
    charges: [
      { currency: 'USD', amount: '412.55' },
      { currency: 'EUR', amount: '38.20' },
    ],
    listPrice: { currency: 'USD', amount: '690.10' },
    budget: {
      name: 'Engineering monthly budget',
      currency: 'USD',
      spent: '412.55',
      cap: '1000',
      mode: 'block',
    },
    requestLimit: { used: '12', perMinute: '60', observedAt: Date.UTC(2026, 0, 31, 23, 59) },
    credits: { left: '38.50', granted: '100' },
    callsCounted: '1,180 of 1,204 calls',
  });
</script>

<Container maxWidth="narrow" padded={false}>
  <Stack gap="var(--cinder-space-4)">
    <Text variant="h4" as="h2">January usage</Text>
    <UsageBreakdown label="Organization usage, January" timeZone="UTC" usage={month} />
  </Stack>
</Container>
