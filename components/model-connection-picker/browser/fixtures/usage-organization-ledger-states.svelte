<script lang="ts">
  import { Button, Container, Stack, Text } from '@lostgradient/cinder';
  import { UsageBreakdown, type UsageRecord } from '@lostgradient/model-connection-picker/usage';

  import { fromLedgerMonth, type LedgerMonth } from './usage-organization-ledger-adapter.ts';

  // The states the hosted consumer can be in. Every figure is made up.
  const month: LedgerMonth = {
    inputTokens: '9007199254740993',
    outputTokens: '12345678901234567890',
    charges: [{ currency: 'USD', amount: '1000' }],
    budget: {
      // Right-to-left text and a name with nowhere to break.
      name: `تحليل البيانات ${'very'.repeat(20)}longbudgetname`,
      currency: 'USD',
      spent: '1000',
      cap: '1000',
      mode: 'warn',
    },
  };
  const unpriced: UsageRecord = {
    billing: 'platform',
    ranOn: 'unknown',
    charge: { kind: 'unpriced' },
    budget: [{ id: 'none', label: 'Team budget' }],
  };

  let spent = $state('640');
  let corrected = $state(false);
</script>

<Container maxWidth="narrow" padded={false}>
  <Stack gap="var(--cinder-space-6)">
    <div data-testid="exhausted">
      <Text variant="h4" as="h2">Exhausted, large counts and a long name</Text>
      <UsageBreakdown label="Organization usage, exhausted" usage={fromLedgerMonth(month)} />
    </div>
    <div data-testid="corrected">
      <Text variant="h4" as="h2">Corrected</Text>
      <UsageBreakdown
        label="Organization usage, corrected"
        usage={{
          ...fromLedgerMonth({
            ...month,
            inputTokens: '1200',
            outputTokens: '80',
            charges: [{ currency: 'USD', amount: spent }],
            budget: { ...month.budget, name: 'Team budget', spent },
          }),
          corrected,
        }}
      />
      <Button
        variant="secondary"
        size="sm"
        onclick={() => {
          spent = '655';
          corrected = true;
        }}
      >
        Correct the charge
      </Button>
    </div>
    <div data-testid="unpriced">
      <Text variant="h4" as="h2">Unpriced</Text>
      <UsageBreakdown label="Organization usage, unpriced" usage={unpriced} />
    </div>
    <div data-testid="delayed">
      <Text variant="h4" as="h2">Delayed, earlier figures kept</Text>
      <UsageBreakdown label="Organization usage, delayed" status="delayed" usage={unpriced} />
    </div>
    <div data-testid="empty">
      <Text variant="h4" as="h2">Nothing recorded</Text>
      <UsageBreakdown label="Organization usage, nothing recorded" status="empty" />
    </div>
  </Stack>
</Container>
