# InvocationRuleBuilder

A presentation component for building and reviewing conditional automation rules. Each rule reads as a sentence, such as "When Path matches `src/auth/**` and Label is security, Run Security Reviewer". Pressing a condition or an action opens a small editor beside it, or a sheet on a phone. Each rule is composed of one or more conditions (field / operator / value) and one or more actions (a target agent or service). Cinder renders the UI and reports every edit through a callback — it owns no rule execution, persistence, or validation semantics.

## Ownership boundary

Cinder does not execute, validate, or persist rules. The consumer provides the complete rule model through the `rules` prop and handles every change emitted by `onValueChange`. Cinder is responsible only for rendering the controls with correct accessible names and emitting pure (non-mutating) change descriptors.

## Usage

```svelte
<script lang="ts">
  import { InvocationRuleBuilder } from '@lostgradient/cinder';
  import type {
    InvocationRule,
    InvocationRuleChange,
    InvocationRuleOption,
  } from '@lostgradient/cinder';

  let rules = $state<InvocationRule[]>([]);

  const fieldOptions: InvocationRuleOption[] = [
    { value: 'path', label: 'Path' },
    { value: 'label', label: 'Label' },
    { value: 'author', label: 'Author' },
  ];

  const operatorOptions: InvocationRuleOption[] = [
    { value: 'matches', label: 'matches' },
    { value: 'is', label: 'is' },
    { value: 'is-not', label: 'is not' },
  ];

  const actionOptions: InvocationRuleOption[] = [
    { value: 'security-review', label: 'Security Review Agent' },
    { value: 'code-review', label: 'Code Review Agent' },
  ];

  function handleChange(nextRules: InvocationRule[], change: InvocationRuleChange): void {
    rules = nextRules;
    // Persist or validate here — cinder does not do this for you.
  }
</script>

<InvocationRuleBuilder
  {rules}
  onValueChange={handleChange}
  {fieldOptions}
  {operatorOptions}
  {actionOptions}
  label="Pull request rules"
/>
```

## Data model

```ts
type InvocationRule = {
  id: string;
  label: string;
  conditions: InvocationRuleCondition[];
  actions: InvocationRuleAction[];
};

type InvocationRuleCondition = {
  id: string;
  field: string; // consumer-defined, e.g. "path"
  operator: string; // consumer-defined, e.g. "matches"
  value: string; // consumer-defined, e.g. "src/**"
};

type InvocationRuleAction = {
  id: string;
  target: string; // consumer-defined, e.g. "security-review"
};
```

A rule fires when ALL of its conditions match (implicit AND). Boolean grouping, OR logic, and nested condition trees are out of scope for this component.

## Editing

- **Conditions and actions**: pressing one opens its editor. Every change is reported as it is made, so Done only closes the editor. Remove takes the condition or action out.
- **Adding**: the plus after the last condition or action adds one and opens its editor. Closing that editor with Escape or a press outside, before changing anything, takes the new one out again.
- **The rule's name**: the pencil turns the name into a field. Enter or leaving the field keeps the new name, and Escape keeps the old one. A new rule opens its name straight away.
- **Order**: drag a rule by its grip, or press the grip to choose Move up or Move down. One rule alone has no grip.
- **Removing a rule**: a rule that holds a condition or an action asks first. An empty rule goes at once.

In a card narrower than 32rem, conditions stack one to a line and renaming, moving and removing share one menu. A value or an unlisted field that looks like a path, a glob or an identifier is set in monospace.

## Modes

Pass `readonly={true}` to render a read-only summary instead of editable controls. Schema-driven usage is read-only because callbacks are not representable in JSON Schema. Runtime consumers can render editable controls by passing `onValueChange` and leaving `readonly` false.

### Conditions-only mode

Pass `mode="conditions"` to render conditions without actions — for example, a saved-search or alert-filter builder that has nothing to invoke. In this mode:

- Action controls are hidden entirely. Rules never render or emit action descriptors (`add-action`, `remove-action`, `update-action`), and any actions on incoming rules are stripped from emitted rules. In the TypeScript props, `operatorOptions`, `actionOptions`, and `addActionLabel` are typed `never` in conditions-only mode, so passing them is a compile-time error. (The schema-driven surface and the runtime are more lenient — they treat those props as optional and simply ignore them in conditions-only mode, which is why the generated props table below lists them as optional.)
- The operator set is fixed to `eq`, `gt`, `lt`, `gte` and `lte`, which read "is", "is more than", "is less than", "is at least" and "is at most".
- The field control is a free-text combobox. `fieldOptions` remain typeahead suggestions and provide type metadata, but a user can press Enter or leave the field after typing a key that is not in the list.
- The value control for each condition is inferred from the matching `fieldOptions` entry's optional `type`: a numeric text input for `'number'`, Yes and No for `'boolean'` (with no test to choose), a `<select>` populated from that option's `options` for `'enum'`, and a plain text input for `'string'` or an omitted `type`.

```svelte
<script lang="ts">
  import { InvocationRuleBuilder } from '@lostgradient/cinder';
  import type {
    InvocationRule,
    InvocationRuleChange,
    InvocationRuleOption,
  } from '@lostgradient/cinder';

  let rules = $state<InvocationRule[]>([]);

  const fieldOptions: InvocationRuleOption[] = [
    { value: 'retry-count', label: 'Retry count', type: 'number' },
    { value: 'is-flaky', label: 'Flaky', type: 'boolean' },
    {
      value: 'severity',
      label: 'Severity',
      type: 'enum',
      options: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' },
      ],
    },
  ];

  function handleChange(nextRules: InvocationRule[], _change: InvocationRuleChange): void {
    rules = nextRules;
  }
</script>

<InvocationRuleBuilder
  {rules}
  onValueChange={handleChange}
  {fieldOptions}
  mode="conditions"
  label="Alert filter conditions"
/>
```

A rule created in this mode still has an `actions` array on its data shape (so `InvocationRule` stays a single type across modes), but it is always empty and the UI provides no way to populate it.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `actionOptions` | ({ label: `string`; options?: { label: `string`; value: `string` }[]; type?: `"string"` \| `"number"` \| `"boolean"` \| `"enum"`; value: `string` })[] | no | — | Options for the action target selector. Consumer-provided list of targets, e.g. review-agent slugs or step identifiers. Required in full mode; optional (and ignored) in both constrained conditions modes, where actions are not rendered. |
| `addActionLabel` | `string` | no | — | Label for the "Add action" button. Defaults to "Add action". |
| `addConditionLabel` | `string` | no | — | Label for the "Add condition" button. Defaults to "Add condition". |
| `addRuleLabel` | `string` | no | — | Label for the "Add rule" button. Defaults to "Add rule". |
| `class` | `string` | no | — | Additional CSS classes applied to the root element. |
| `conditions` | { field: `string`; id: `string`; operator: `string`; value: `string` }[] | no | — | The direct controlled conditions list for `mode="flat-conditions"`. This shape contains no rule-group metadata. |
| `fieldOptions` | ({ label: `string`; options?: { label: `string`; value: `string` }[]; type?: `"string"` \| `"number"` \| `"boolean"` \| `"enum"`; value: `string` })[] | yes | — | Options for the condition field selector. Consumer-provided list of fields that a condition can test, e.g. "path", "label", "author". |
| `label` | `string` | no | — | Accessible label for the entire rule builder region. |
| `mode` | `"full"` \| `"conditions"` \| `"flat-conditions"` | no | — | Rendering mode. Omit or pass `'full'` for the original conditions + actions behavior; pass `'conditions'` for grouped conditions only, or `'flat-conditions'` for one direct conditions list. The schema requires `conditions` only in flat mode and `rules` in both grouped modes; runtime component types additionally reject mode-inapplicable option props. |
| `operatorOptions` | ({ label: `string`; options?: { label: `string`; value: `string` }[]; type?: `"string"` \| `"number"` \| `"boolean"` \| `"enum"`; value: `string` })[] | no | — | Options for the condition operator selector. Consumer-provided list of operators, e.g. "matches", "is", "is-not", "contains". Required in full mode; optional (and ignored) in both constrained conditions modes, where cinder supplies a fixed operator set. |
| `readonly` | `true` | yes | — | Must be true for schema-driven usage because editable mode requires the unsupported `onValueChange` callback. Runtime consumers may omit this when passing `onValueChange` directly. |
| `rules` | { actions: { id: `string`; target: `string` }[]; conditions: { field: `string`; id: `string`; operator: `string`; value: `string` }[]; id: `string`; label: `string` }[] | no | — | The current list of automation rules. Controlled — pass the updated list returned from `onValueChange` back into this prop to commit a change. |
| `onValueChange` | `(opaque)` | no | — | Called whenever the user makes any edit. Required for editable runtime usage because editable controls must commit controlled state changes. Receives the next controlled state (pure, not mutated) and a change descriptor. Consumer owns persistence, validation, and execution. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->

## Accessibility

Edit reveals one rule's condition and action buttons, named by their own words, such as "Path matches src/auth/**". Each opens a dialog labeled "Condition" or "Action". The add buttons name their rule ("Add condition to Dependency changes"), and the rule menu offers Rename, Move up, Move down and Remove. The grip is named for its rule ("Move Dependency changes"). A live region announces what was added, removed or moved.

The `label` is the heading of the region, and each rule's name is a heading below it. Conditions and actions are lists named after their rule.

When a condition or an action is removed, focus moves to the one before it, then to the next, then to the add button. Closing an editor returns focus to the button that opened it.

In readonly mode the same sentence is plain text with nothing to press.
