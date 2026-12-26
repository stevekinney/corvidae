<script lang="ts">
  import {
    default as InvocationRuleBuilder,
    type InvocationRule,
    type InvocationRuleChange,
    type InvocationRuleOption,
  } from '@lostgradient/invocation-rule-builder/components/invocation-rule-builder/index.ts';

  const fieldOptions: InvocationRuleOption[] = [
    { value: 'path', label: 'Path' },
    { value: 'label', label: 'Label' },
    { value: 'author-role', label: 'Author role' },
    { value: 'event-type', label: 'Event type' },
    { value: 'check-status', label: 'Check status' },
  ];

  const operatorOptions: InvocationRuleOption[] = [
    { value: 'matches', label: 'matches' },
    { value: 'is', label: 'is' },
    { value: 'is-not', label: 'is not' },
    { value: 'contains', label: 'contains' },
    { value: 'failed', label: 'failed' },
  ];

  const actionOptions: InvocationRuleOption[] = [
    { value: 'security-reviewer', label: 'Security Reviewer' },
    { value: 'code-quality', label: 'Code Quality Agent' },
    { value: 'dependency-audit', label: 'Dependency Audit' },
    { value: 'performance-review', label: 'Performance Review' },
  ];

  let rules = $state<InvocationRule[]>([
    {
      id: 'rule-security',
      label: 'Security review for sensitive paths',
      conditions: [
        { id: 'c1', field: 'path', operator: 'matches', value: 'src/auth/**' },
        { id: 'c2', field: 'label', operator: 'is', value: 'security' },
      ],
      actions: [{ id: 'a1', target: 'security-reviewer' }],
    },
    {
      id: 'rule-deps',
      label: 'Dependency changes',
      conditions: [{ id: 'c3', field: 'path', operator: 'matches', value: 'package.json' }],
      actions: [{ id: 'a2', target: 'dependency-audit' }],
    },
  ]);

  function handleChange(nextRules: InvocationRule[], _change: InvocationRuleChange): void {
    rules = nextRules;
  }

  let numberRules = $state<InvocationRule[]>([
    {
      id: 'rule-retries',
      label: 'Many retries',
      conditions: [{ id: 'n1', field: 'retries', operator: 'gte', value: '3' }],
      actions: [],
    },
  ]);
</script>

<InvocationRuleBuilder
  {rules}
  onValueChange={handleChange}
  {fieldOptions}
  {operatorOptions}
  {actionOptions}
  label="Pull request rules"
/>

<!-- A number is edited in a NumberInput, inside the same editor. -->
<div data-testid="number-conditions" class="margin-block-start-4">
  <InvocationRuleBuilder
    rules={numberRules}
    onValueChange={(nextRules) => (numberRules = nextRules)}
    fieldOptions={[{ value: 'retries', label: 'Retry count', type: 'number' }]}
    mode="conditions"
    label="Alert conditions"
  />
</div>
