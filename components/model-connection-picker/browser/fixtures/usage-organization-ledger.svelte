<script lang="ts">
  import { Container, Text } from '@lostgradient/cinder';
  import { UsageBreakdown } from '@lostgradient/model-connection-picker/usage';

  import { fromLedgerMonth } from './usage-organization-ledger-adapter.ts';

  // A hosted organization's month: two currencies, a list price, a budget that blocks, a provider's
  // request limit, and calls still to be counted. Every figure is made up.
  const month = fromLedgerMonth({
    inputTokens: '48201554',
    outputTokens: '2210087',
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
    requestLimit: { used: '12', perMinute: '60' },
    callsCounted: '1,180 of 1,204 calls',
  });
</script>

<Container maxWidth="narrow" padded={false}>
  <Text variant="h4" as="h2">January usage</Text>
  <UsageBreakdown label="Organization usage, January" usage={month} />
</Container>
