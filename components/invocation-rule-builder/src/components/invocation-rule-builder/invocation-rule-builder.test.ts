/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { readComponentSchema } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import { setupHappyDom } from '@lostgradient/testing';
import Ajv2020 from 'ajv/dist/2020';
import type {
  InvocationRule,
  InvocationRuleAction,
  InvocationRuleBuilderProps,
  InvocationRuleBuilderSchemaProps,
  InvocationRuleCondition,
  InvocationRuleOption,
} from './invocation-rule-builder.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: InvocationRuleBuilder } = await import('./invocation-rule-builder.svelte');
const invocationRuleBuilderSchema = readComponentSchema('invocation-rule-builder');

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
  { value: 'security-review', label: 'Security Review' },
  { value: 'code-review', label: 'Code Review' },
];

function makeCondition(overrides?: Partial<InvocationRuleCondition>): InvocationRuleCondition {
  return {
    id: 'c1',
    field: 'path',
    operator: 'matches',
    value: 'src/**',
    ...overrides,
  };
}

function makeAction(overrides?: Partial<InvocationRuleAction>): InvocationRuleAction {
  return {
    id: 'a1',
    target: 'security-review',
    ...overrides,
  };
}

function makeRule(overrides?: Partial<InvocationRule>): InvocationRule {
  return {
    id: 'r1',
    label: 'PR Review Rule',
    conditions: [makeCondition()],
    actions: [makeAction()],
    ...overrides,
  };
}

function renderBuilder(rules: InvocationRule[] = [], overrides: Record<string, unknown> = {}) {
  const onValueChange = mock();
  const result = render(InvocationRuleBuilder, {
    rules,
    onValueChange,
    fieldOptions,
    operatorOptions,
    actionOptions,
    ...overrides,
  });
  return { ...result, onValueChange };
}

const typedFieldOptions: InvocationRuleOption[] = [
  { value: 'retries', label: 'Retries', type: 'number' },
  { value: 'enabled', label: 'Enabled', type: 'boolean' },
  {
    value: 'severity',
    label: 'Severity',
    type: 'enum',
    options: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
    ],
  },
  { value: 'label', label: 'Label' },
];

function renderConditionsOnlyBuilder(
  rules: InvocationRule[] = [],
  overrides: Record<string, unknown> = {},
) {
  const onValueChange = mock();
  const result = render(InvocationRuleBuilder, {
    rules,
    onValueChange,
    fieldOptions: typedFieldOptions,
    mode: 'conditions',
    ...overrides,
  });
  return { ...result, onValueChange };
}

function renderFlatConditionsBuilder(
  conditions: InvocationRuleCondition[] = [],
  overrides: Record<string, unknown> = {},
) {
  const onValueChange = mock();
  const result = render(InvocationRuleBuilder, {
    conditions,
    onValueChange,
    fieldOptions: typedFieldOptions,
    mode: 'flat-conditions',
    ...overrides,
  });
  return { ...result, onValueChange };
}

/** The words of the builder, with the whitespace between its elements closed up. */
function sentence(container: HTMLElement): string {
  return (container.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Presses a condition or an action and returns the editor it opens. */
async function openPart(container: HTMLElement, id: string): Promise<HTMLElement> {
  await openRule(container);
  await fireEvent.click(container.querySelector<HTMLElement>(`[data-irb-part="${id}"]`)!);
  return document.querySelector<HTMLElement>('.cinder-invocation-rule-builder__editor')!;
}

async function openRule(container: HTMLElement): Promise<void> {
  const edit = container.querySelector<HTMLElement>('[data-irb-rule-edit]');
  if (edit?.getAttribute('aria-expanded') === 'false') await fireEvent.click(edit);
}

/** The controls in the first condition's editor. */
async function openCondition(container: HTMLElement) {
  const editor = await openPart(container, 'c1');
  return {
    editor,
    field: editor.querySelector<HTMLInputElement>('[id$="-editor-field"]')!,
    test: editor.querySelector<HTMLSelectElement>('[id$="-editor-test"]')!,
    value: editor.querySelector<HTMLInputElement>('[id$="-editor-value"]')!,
  };
}

/** A button of the editor by its words. */
function editorButton(editor: HTMLElement, name: string): HTMLButtonElement {
  return [...editor.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === name,
  )!;
}

/** A builder whose page keeps what it is told, as a real page does. */
function renderKept(initial: InvocationRule[], overrides: Record<string, unknown> = {}) {
  let rules = initial;
  const onValueChange = mock((next: InvocationRule[]) => {
    rules = next;
    void view.rerender({ rules: next });
  });
  const view = renderBuilder(initial, { ...overrides, onValueChange });
  return { ...view, onValueChange, rules: () => rules };
}

const editorIsOpen = (container: HTMLElement) =>
  container.querySelector('[data-irb-part][aria-expanded="true"]') !== null;

/** Presses the pencil and returns the name's field. */
async function startRename(container: HTMLElement): Promise<HTMLTextAreaElement> {
  await chooseRuleMenuItem(container, 'Rename');
  await waitFor(() => expect(container.querySelector('textarea')).not.toBeNull());
  return container.querySelector('textarea')!;
}

async function chooseRuleMenuItem(container: HTMLElement, name: string): Promise<void> {
  await fireEvent.click(container.querySelector<HTMLElement>('[data-irb-rule-menu]')!);
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
    element.textContent?.includes(name),
  )!;
  await fireEvent.click(item);
}

async function commitField(container: HTMLElement, value: string): Promise<void> {
  const { field: fieldInput } = await openCondition(container);
  await fireEvent.input(fieldInput, { target: { value } });
  await fireEvent.keyDown(fieldInput, { key: 'Enter' });
}

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

describe('InvocationRuleBuilder', () => {
  test('the menu of a narrow card names the rule it changes', async () => {
    const { container } = renderBuilder([
      makeRule({ id: 'first', label: 'Dependency changes' }),
      makeRule({ id: 'second', label: 'Security review' }),
    ]);
    const triggers = container.querySelectorAll<HTMLElement>('[data-irb-rule-menu]');
    await fireEvent.click(triggers[1]!);
    const menu = document.getElementById(triggers[1]!.getAttribute('aria-controls')!)!;
    expect(menu.textContent?.trim()).toStartWith('Security review');
  });

  describe('schema', () => {
    test('schema props require the controlled state selected by mode', () => {
      const grouped = {
        rules: [],
        fieldOptions,
        readonly: true,
      } satisfies InvocationRuleBuilderSchemaProps;
      const flat = {
        mode: 'flat-conditions',
        conditions: [],
        fieldOptions,
        readonly: true,
      } satisfies InvocationRuleBuilderSchemaProps;

      type MissingGroupedStateIsRejected = {
        fieldOptions: InvocationRuleOption[];
        readonly: true;
      } extends InvocationRuleBuilderSchemaProps
        ? false
        : true;
      type MissingFlatStateIsRejected = {
        mode: 'flat-conditions';
        fieldOptions: InvocationRuleOption[];
        readonly: true;
      } extends InvocationRuleBuilderSchemaProps
        ? false
        : true;
      type GroupedFlatStateIsRejected = {
        mode: 'conditions';
        conditions: InvocationRuleCondition[];
        fieldOptions: InvocationRuleOption[];
        readonly: true;
      } extends InvocationRuleBuilderSchemaProps
        ? false
        : true;
      type FlatGroupedStateIsRejected = {
        mode: 'flat-conditions';
        rules: InvocationRule[];
        fieldOptions: InvocationRuleOption[];
        readonly: true;
      } extends InvocationRuleBuilderSchemaProps
        ? false
        : true;

      const rejectedStates: [
        MissingGroupedStateIsRejected,
        MissingFlatStateIsRejected,
        GroupedFlatStateIsRejected,
        FlatGroupedStateIsRejected,
      ] = [true, true, true, true];

      expect(grouped.rules).toEqual([]);
      expect(flat.conditions).toEqual([]);
      expect(rejectedStates).toEqual([true, true, true, true]);
    });

    test('models readonly rules and selector options as supported input', () => {
      const ajv = new Ajv2020({ strict: false });
      const validate = ajv.compile(invocationRuleBuilderSchema);

      // `operatorOptions`/`actionOptions` are optional: they are ignored in
      // conditions-only mode, so a conditions-only configuration validates
      // without them. They remain declared properties for full-mode usage.
      // State is mode-specific: grouped modes provide `rules`, while flat mode
      // provides `conditions`, so neither state prop is globally required.
      expect(invocationRuleBuilderSchema.required).toEqual(['fieldOptions', 'readonly']);
      expect(invocationRuleBuilderSchema.properties).toHaveProperty('rules');
      expect(invocationRuleBuilderSchema.properties).toHaveProperty('conditions');
      expect(invocationRuleBuilderSchema.properties).toHaveProperty('fieldOptions');
      expect(invocationRuleBuilderSchema.properties).toHaveProperty('operatorOptions');
      expect(invocationRuleBuilderSchema.properties).toHaveProperty('actionOptions');
      expect(
        invocationRuleBuilderSchema.metadata?.unsupportedProps?.map((prop) => prop.name),
      ).toEqual(['onValueChange']);
      expect(invocationRuleBuilderSchema.metadata?.unsupportedProps?.[0]?.required).not.toBe(true);

      expect(
        validate({
          rules: [makeRule()],
          fieldOptions,
          operatorOptions,
          actionOptions,
          readonly: true,
        }),
      ).toBe(true);
      expect(validate.errors).toBeNull();
    });

    test('models a readonly flat conditions configuration without rule metadata', () => {
      const ajv = new Ajv2020({ strict: false });
      const validate = ajv.compile(invocationRuleBuilderSchema);

      expect(
        validate({
          conditions: [makeCondition({ operator: 'eq' })],
          fieldOptions: typedFieldOptions,
          mode: 'flat-conditions',
          readonly: true,
        }),
      ).toBe(true);
      expect(validate.errors).toBeNull();
    });

    test.each([
      {
        name: 'flat mode without conditions',
        configuration: { mode: 'flat-conditions' },
      },
      {
        name: 'flat mode with grouped rules',
        configuration: { mode: 'flat-conditions', conditions: [], rules: [makeRule()] },
      },
      {
        name: 'full mode with flat conditions',
        configuration: { mode: 'full', conditions: [] },
      },
      {
        name: 'conditions mode with flat conditions',
        configuration: { mode: 'conditions', conditions: [] },
      },
      {
        name: 'default full mode without rules',
        configuration: {},
      },
      {
        name: 'grouped mode with both state shapes',
        configuration: { rules: [], conditions: [] },
      },
    ])('rejects $name', ({ configuration }) => {
      const ajv = new Ajv2020({ strict: false });
      const validate = ajv.compile(invocationRuleBuilderSchema);

      expect(
        validate({
          ...configuration,
          fieldOptions: typedFieldOptions,
          readonly: true,
        }),
      ).toBe(false);
      expect(validate.errors).not.toBeNull();
    });

    test('rejects editable schema-driven configurations without onValueChange', () => {
      const ajv = new Ajv2020({ strict: false });
      const validate = ajv.compile(invocationRuleBuilderSchema);

      expect(
        validate({
          rules: [makeRule()],
          fieldOptions,
          operatorOptions,
          actionOptions,
        }),
      ).toBe(false);

      expect(
        validate({
          rules: [makeRule()],
          fieldOptions,
          operatorOptions,
          actionOptions,
          readonly: false,
        }),
      ).toBe(false);
    });
  });

  describe('structure', () => {
    test('renders root element with cinder-invocation-rule-builder class', () => {
      const { container } = renderBuilder();
      expect(container.querySelector('.cinder-invocation-rule-builder')).not.toBeNull();
    });

    test('renders as a section with aria-label', () => {
      const { container } = renderBuilder([], { label: 'My rules' });
      const section = container.querySelector('section.cinder-invocation-rule-builder');
      expect(section).not.toBeNull();
      expect(section?.getAttribute('aria-label')).toBe('My rules');
    });

    test('uses default aria-label when label prop is omitted', () => {
      const { container } = renderBuilder();
      const section = container.querySelector('.cinder-invocation-rule-builder');
      expect(section?.getAttribute('aria-label')).toBe('Invocation rules');
    });

    test('allows consumer aria-label when label prop is omitted', () => {
      const { container } = renderBuilder([], { 'aria-label': 'External rules' });
      const section = container.querySelector('.cinder-invocation-rule-builder');
      expect(section?.getAttribute('aria-label')).toBe('External rules');
    });

    test('allows consumer aria-labelledby to name the region', () => {
      const { container } = renderBuilder([], { 'aria-labelledby': 'rules-heading' });
      const section = container.querySelector('.cinder-invocation-rule-builder');
      expect(section?.getAttribute('aria-labelledby')).toBe('rules-heading');
      expect(section?.getAttribute('aria-label')).toBeNull();
    });

    test('renders add-rule button in editable mode', () => {
      const { container } = renderBuilder();
      expect(container.querySelector('[data-irb-add-rule]')).not.toBeNull();
    });

    test('does not render add-rule button in readonly mode', () => {
      const { container } = renderBuilder([makeRule()], { readonly: true });
      expect(container.querySelector('[data-irb-add-rule]')).toBeNull();
    });

    test('renders readonly summary when onValueChange is missing', () => {
      const { container } = renderBuilder([makeRule()], { onValueChange: undefined });

      expect(container.querySelector('[data-irb-add-rule]')).toBeNull();
      expect(
        container.querySelector('.cinder-invocation-rule-builder__rule-name-input'),
      ).toBeNull();
      expect(container.textContent).toContain('PR Review Rule');
      expect(sentence(container)).toContain('Path matches src/**');
      expect(container.textContent).toContain('Security Review');
    });

    test('shows empty message when rules list is empty and readonly', () => {
      const { container } = renderBuilder([], { readonly: true });
      expect(container.textContent).toContain('No rules configured.');
    });

    test('renders add-rule button when rules list is empty and editable', () => {
      const { container } = renderBuilder([]);
      const addBtn = container.querySelector<HTMLButtonElement>('[data-irb-add-rule]');
      expect(addBtn).not.toBeNull();
      expect(addBtn!.tagName).toBe('BUTTON');
    });

    test('add-rule button is functional when rules list is empty', async () => {
      const { container, onValueChange } = renderBuilder([]);
      const addBtn = container.querySelector<HTMLElement>('[data-irb-add-rule]')!;

      await fireEvent.click(addBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(Array.isArray(nextRules)).toBe(true);
      expect(nextRules.length).toBe(1);
      expect(change.type).toBe('add-rule');
    });

    test('merges a custom class onto the root element', () => {
      const { container } = renderBuilder([], { class: 'my-rules' });
      const root = container.querySelector('.cinder-invocation-rule-builder');
      expect(root?.classList.contains('my-rules')).toBe(true);
    });
  });

  describe('rendering rules', () => {
    test('renders a rule card for each rule', () => {
      const rules = [makeRule(), { ...makeRule(), id: 'r2', label: 'Second Rule' }];
      const { container } = renderBuilder(rules);
      expect(container.querySelectorAll('.cinder-invocation-rule-builder__rule').length).toBe(2);
    });

    test('condition field select reflects the current field value from props', async () => {
      // Verifies that <select value={condition.field}> correctly pre-selects the option
      // matching the incoming prop — not just that options are rendered.
      const rule = makeRule({ conditions: [makeCondition({ field: 'label' })] });
      const { container } = renderBuilder([rule]);
      const { field: fieldSelect } = await openCondition(container);
      expect(fieldSelect.value).toBe('label');
    });

    test('condition operator select reflects the current operator value from props', async () => {
      const rule = makeRule({ conditions: [makeCondition({ operator: 'is-not' })] });
      const { container } = renderBuilder([rule]);
      const { test: operatorSelect } = await openCondition(container);
      expect(operatorSelect.value).toBe('is-not');
    });

    test('action target select reflects the current target value from props', async () => {
      const rule = makeRule({ actions: [makeAction({ target: 'code-review' })] });
      const { container } = renderBuilder([rule]);
      const editor = await openPart(container, 'a1');
      const targetSelect = editor.querySelector<HTMLSelectElement>('select')!;
      expect(targetSelect.value).toBe('code-review');
    });
  });

  describe('behavior', () => {
    test('add-rule button calls onValueChange with add-rule change', async () => {
      const { container, onValueChange } = renderBuilder();
      const addBtn = container.querySelector<HTMLElement>('[data-irb-add-rule]')!;

      await fireEvent.click(addBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(Array.isArray(nextRules)).toBe(true);
      expect(nextRules.length).toBe(1);
      expect(change.type).toBe('add-rule');
      expect(typeof change.ruleId).toBe('string');
    });

    test('editing a rule name keeps the draft value until blur commits it', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const ruleNameInput = await startRename(container);

      await fireEvent.input(ruleNameInput, { target: { value: 'Security Rule' } });

      expect(ruleNameInput.value).toBe('Security Rule');
      expect(onValueChange).not.toHaveBeenCalled();

      await fireEvent.blur(ruleNameInput);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].label).toBe('Security Rule');
      expect(change.type).toBe('rename-rule');
      expect(change.ruleId).toBe('r1');
    });

    test('blurring an unchanged rule name does not emit a rename change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const ruleNameInput = await startRename(container);

      await fireEvent.blur(ruleNameInput);

      expect(onValueChange).not.toHaveBeenCalled();
    });

    test('external rule label updates clear stale in-progress drafts', async () => {
      const rule = makeRule();
      const { container, rerender } = renderBuilder([rule]);
      const ruleNameInput = await startRename(container);

      await fireEvent.input(ruleNameInput, { target: { value: 'Draft label' } });
      expect(ruleNameInput.value).toBe('Draft label');

      await rerender({
        rules: [{ ...rule, label: 'Server label' }],
        fieldOptions,
        operatorOptions,
        actionOptions,
        onValueChange: () => {},
      });

      const updatedInput = container.querySelector<HTMLInputElement>(
        '[aria-label="Rule name for Server label"]',
      )!;
      expect(updatedInput.value).toBe('Server label');
    });

    test('add-condition button calls onValueChange with add-condition change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      await openRule(container);
      const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

      await fireEvent.click(addCondBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions.length).toBe(2);
      expect(change.type).toBe('add-condition');
      expect(change.ruleId).toBe('r1');
    });

    test('remove-condition button calls onValueChange with remove-condition change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const removeCondBtn = editorButton(await openPart(container, 'c1'), 'Remove');

      await fireEvent.click(removeCondBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions.length).toBe(0);
      expect(change.type).toBe('remove-condition');
      expect(change.ruleId).toBe('r1');
      expect(change.conditionId).toBe('c1');
    });

    test('add-action button calls onValueChange with add-action change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      await openRule(container);
      const addActionBtn = container.querySelector<HTMLElement>('[data-irb-add="action"]')!;

      await fireEvent.click(addActionBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].actions.length).toBe(2);
      expect(change.type).toBe('add-action');
      expect(change.ruleId).toBe('r1');
    });

    test('remove-action button calls onValueChange with remove-action change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const removeActionBtn = editorButton(await openPart(container, 'a1'), 'Remove');

      await fireEvent.click(removeActionBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].actions.length).toBe(0);
      expect(change.type).toBe('remove-action');
      expect(change.ruleId).toBe('r1');
      expect(change.actionId).toBe('a1');
    });

    test('updating condition field calls onValueChange with update-condition change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const { field: fieldSelect } = await openCondition(container);

      await fireEvent.change(fieldSelect, { target: { value: 'label' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].field).toBe('label');
      expect(change.type).toBe('update-condition');
      expect(change.field).toBe('field');
    });

    test('updating condition operator calls onValueChange with update-condition change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const { test: operatorSelect } = await openCondition(container);

      await fireEvent.change(operatorSelect, { target: { value: 'is-not' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].operator).toBe('is-not');
      expect(change.field).toBe('operator');
    });

    test('updating condition value calls onValueChange with update-condition change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const { value: valueInput } = await openCondition(container);

      await fireEvent.input(valueInput, { target: { value: 'packages/**' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].value).toBe('packages/**');
      expect(change.field).toBe('value');
    });

    test('updating action target calls onValueChange with update-action change', async () => {
      const { container, onValueChange } = renderBuilder([makeRule()]);
      const editor = await openPart(container, 'a1');
      const targetSelect = editor.querySelector<HTMLSelectElement>('select')!;

      await fireEvent.change(targetSelect, { target: { value: 'code-review' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].actions[0].target).toBe('code-review');
      expect(change.type).toBe('update-action');
    });

    test('does not mutate the input rules array on add-condition', async () => {
      const originalRules = [makeRule()];
      const originalConditionsRef = originalRules[0]!.conditions;
      const { container, onValueChange } = renderBuilder(originalRules);

      await openRule(container);
      const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;
      await fireEvent.click(addCondBtn);

      const [nextRules] = onValueChange.mock.calls[0]!;
      expect(nextRules).not.toBe(originalRules);
      expect(nextRules[0]).not.toBe(originalRules[0]);
      expect(originalRules[0]!.conditions).toBe(originalConditionsRef);
      expect(originalRules[0]!.conditions.length).toBe(1);
    });
  });

  describe('readonly mode', () => {
    test('does not render any editable controls in readonly mode', () => {
      const { container } = renderBuilder([makeRule()], { readonly: true });
      expect(container.querySelector('select')).toBeNull();
      expect(container.querySelector('input')).toBeNull();
      expect(container.querySelector('[data-irb-condition-remove]')).toBeNull();
      expect(container.querySelector('[data-irb-action-remove]')).toBeNull();
    });
  });

  describe('accessibility', () => {
    test('empty condition value is not marked invalid by the builder', async () => {
      const rule = makeRule({ conditions: [makeCondition({ value: '' })] });
      const { container } = renderBuilder([rule]);
      const { value: valueInput } = await openCondition(container);
      expect(valueInput?.hasAttribute('aria-invalid')).toBe(false);
    });

    test('live region is present in the DOM', () => {
      renderBuilder([makeRule()]);
      // The live region is outside the component section so look in baseElement
      const liveRegion = document.querySelector('[role="status"][aria-live="polite"]');
      expect(liveRegion).not.toBeNull();
    });
  });

  describe('conditions-only mode', () => {
    test('defaults to full mode (conditions + actions) when the mode prop is omitted', async () => {
      const { container } = renderBuilder([makeRule()]);
      await openRule(container);
      expect(container.querySelector('[data-irb-add="action"]')).not.toBeNull();
      expect(sentence(container)).toContain('Run Security Review');
    });

    test('hides action controls entirely in editable conditions-only mode', () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      expect(container.querySelector('[data-irb-add="action"]')).toBeNull();
      expect(container.querySelector('[data-irb-action-remove]')).toBeNull();
      expect(container.querySelector('select[aria-label*="target"]')).toBeNull();
      expect(container.querySelector('.cinder-invocation-rule-builder__actions')).toBeNull();
      expect(container.textContent).not.toContain('Actions');
    });

    test('hides the action summary entirely in readonly conditions-only mode', () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label' })] });
      const { container } = renderConditionsOnlyBuilder([rule], {
        readonly: true,
        onValueChange: undefined,
      });
      expect(container.textContent).not.toContain('Actions');
      expect(container.textContent).not.toContain('No actions configured.');
    });

    test('constrains the operator select to the fixed eq/gt/lt/gte/lte set with default labels', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', operator: 'eq' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { test: operatorSelect } = await openCondition(container);
      const values = Array.from(operatorSelect.options).map((option) => option.value);
      expect(values).toEqual(['eq', 'gt', 'lt', 'gte', 'lte']);
      expect(operatorSelect.options[0]?.textContent).toBe('is');
    });

    test('ignores a consumer-supplied operatorOptions prop in conditions-only mode', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', operator: 'eq' })] });
      const { container } = renderConditionsOnlyBuilder([rule], {
        operatorOptions: [{ value: 'custom', label: 'Custom operator' }],
      });
      const { test: operatorSelect } = await openCondition(container);
      const values = Array.from(operatorSelect.options).map((option) => option.value);
      expect(values).toEqual(['eq', 'gt', 'lt', 'gte', 'lte']);
    });

    test('commits an arbitrary field value through the field combobox', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', operator: 'eq' })] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      const { field: fieldInput } = await openCondition(container);

      await fireEvent.input(fieldInput, { target: { value: 'custom.attribute' } });
      await fireEvent.keyDown(fieldInput, { key: 'Enter' });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].field).toBe('custom.attribute');
      expect(change).toMatchObject({ type: 'update-condition', field: 'field' });
    });

    test('shows a persisted custom field value in the combobox', async () => {
      const rule = makeRule({
        conditions: [makeCondition({ field: 'team.owner', operator: 'eq' })],
      });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { field: fieldInput } = await openCondition(container);
      expect(fieldInput.value).toBe('team.owner');
    });

    test('blur commits an exact suggested field label as its canonical field value', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', operator: 'eq' })] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      const { field: fieldInput } = await openCondition(container);

      await fireEvent.input(fieldInput, { target: { value: 'Enabled' } });
      await fireEvent.blur(fieldInput, { relatedTarget: null });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].field).toBe('enabled');
    });

    test('add-condition seeds the new condition with the fixed operator set default (eq)', async () => {
      const rule = makeRule({ conditions: [] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      await openRule(container);
      const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

      await fireEvent.click(addCondBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].operator).toBe('eq');
    });

    test('renders a numeric input for a number-typed field', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'retries', value: '3' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { value: valueInput } = await openCondition(container);
      expect(valueInput.getAttribute('role')).toBe('spinbutton');
      expect(valueInput.value).toBe('3');
    });

    test('a number reaches the page as typed, without rounding, and leaving reports nothing more', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'retries', value: '3' })] });
      const { container, onValueChange, rules } = renderKept([rule], {
        fieldOptions: typedFieldOptions,
        mode: 'conditions',
      });
      const { value: valueInput } = await openCondition(container);
      await fireEvent.focus(valueInput);
      await fireEvent.input(valueInput, { target: { value: '0.12345' } });
      await fireEvent.blur(valueInput);
      expect(rules()[0]?.conditions[0]?.value).toBe('0.12345');
      expect(onValueChange).toHaveBeenCalledTimes(1);
      expect(sentence(container)).toContain('0.12345');
    });

    test('a value that is not a number shows an empty field and is not changed by a visit', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'retries', value: '0x10' })] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      const { value: valueInput } = await openCondition(container);
      expect(valueInput.value).toBe('');
      expect(onValueChange).not.toHaveBeenCalled();
    });

    test('Enter in a number keeps the number and closes the editor', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'retries', value: '' })] });
      const { container, rules } = renderKept([rule], {
        fieldOptions: typedFieldOptions,
        mode: 'conditions',
      });
      const { value: valueInput } = await openCondition(container);
      valueInput.focus();
      await fireEvent.input(valueInput, { target: { value: '7' } });
      await fireEvent.keyDown(valueInput, { key: 'Enter' });
      await waitFor(() => expect(editorIsOpen(container)).toBe(false));
      expect(rules()[0]?.conditions[0]?.value).toBe('7');
    });

    test('a yes-or-no field offers Yes and No, and no test to choose', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'enabled', value: 'true' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      expect(sentence(container)).toContain('Enabled is yes');

      const { editor, test: operator } = await openCondition(container);

      expect(operator).toBeNull();
      const choices = [...editor.querySelectorAll('[role="radio"]')];
      expect(choices.map((choice) => choice.textContent?.trim())).toEqual(['Yes', 'No']);
      expect(choices.map((choice) => choice.getAttribute('aria-checked'))).toEqual([
        'true',
        'false',
      ]);
    });

    test('choosing Yes emits the value as a string, with its operator as eq', async () => {
      const rule = makeRule({
        conditions: [makeCondition({ field: 'enabled', operator: 'gt', value: 'false' })],
      });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);

      const { editor } = await openCondition(container);
      await fireEvent.click(editor.querySelector('[role="radio"]')!);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0]).toMatchObject({ value: 'true', operator: 'eq' });
      expect(change).toMatchObject({ type: 'update-condition', field: 'value' });
    });

    test('renders a select with declared options for an enum-typed field', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'severity', value: 'high' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { editor } = await openCondition(container);
      const valueSelect = editor.querySelector<HTMLSelectElement>('select[id$="-editor-value"]')!;
      expect(valueSelect.value).toBe('high');
      const optionValues = Array.from(valueSelect.options).map((option) => option.value);
      expect(optionValues).toEqual(['low', 'high']);
    });

    test('renders a text input for a string-typed (or untyped) field', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'foo' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { value: valueInput } = await openCondition(container);
      expect(valueInput.tagName).toBe('INPUT');
      expect(valueInput.type).toBe('text');
    });

    test('editing a numeric condition value emits update-condition with the raw string value', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'retries', value: '3' })] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      const { value: valueInput } = await openCondition(container);

      await fireEvent.input(valueInput, { target: { value: '5' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].value).toBe('5');
      expect(change.type).toBe('update-condition');
      expect(change.field).toBe('value');
    });

    test('selecting an enum condition value emits update-condition with the chosen option value', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'severity', value: 'low' })] });
      const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
      const { value: valueSelect } = await openCondition(container);

      await fireEvent.change(valueSelect, { target: { value: 'high' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].conditions[0].value).toBe('high');
      expect(change.type).toBe('update-condition');
      expect(change.field).toBe('value');
    });

    test('rules created in conditions-only mode start with an empty actions array and no action descriptors are ever emitted', async () => {
      const { container, onValueChange } = renderConditionsOnlyBuilder([]);
      const addRuleBtn = container.querySelector<HTMLElement>('[data-irb-add-rule]')!;

      await fireEvent.click(addRuleBtn);

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules[0].actions).toEqual([]);
      expect(['add-action', 'remove-action', 'update-action']).not.toContain(change.type);
    });

    test('readonly conditions-only summary shows condition text but never an actions section', () => {
      const rule = makeRule({
        conditions: [makeCondition({ field: 'label', value: 'foo' })],
      });
      const { container } = renderConditionsOnlyBuilder([rule], {
        readonly: true,
        onValueChange: undefined,
      });
      expect(container.textContent).toContain('Label');
      expect(container.textContent).toContain('foo');
      expect(container.textContent).not.toContain('Actions');
    });

    describe('typed default value on add', () => {
      test('seeds a boolean field with "false" (matches the unchecked checkbox)', async () => {
        const rule = makeRule({ conditions: [] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule], {
          fieldOptions: [{ value: 'enabled', label: 'Enabled', type: 'boolean' }],
        });
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('false');
      });

      test('seeds an enum field with its first choice (matches the pre-selected select option)', async () => {
        const rule = makeRule({ conditions: [] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule], {
          fieldOptions: [
            {
              value: 'severity',
              label: 'Severity',
              type: 'enum',
              options: [
                { value: 'low', label: 'Low' },
                { value: 'high', label: 'High' },
              ],
            },
          ],
        });
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('low');
      });

      test('seeds a number field with an empty value', async () => {
        const rule = makeRule({ conditions: [] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule], {
          fieldOptions: [{ value: 'retries', label: 'Retries', type: 'number' }],
        });
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('');
      });

      test('seeds a string (or untyped) field with an empty value', async () => {
        const rule = makeRule({ conditions: [] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule], {
          fieldOptions: [{ value: 'label', label: 'Label' }],
        });
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('');
      });
    });

    describe('typed value reset on field change', () => {
      test('resets a stale value to "false" when the field changes to boolean', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'foobar' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await commitField(container, 'enabled');

        expect(onValueChange).toHaveBeenCalledTimes(1);
        const [nextRules, change] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].field).toBe('enabled');
        expect(nextRules[0].conditions[0].value).toBe('false');
        expect(change.type).toBe('update-condition');
        expect(change.field).toBe('field');
      });

      test('resets a value outside the new choices to the first choice when the field changes to enum', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'foobar' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await commitField(container, 'severity');

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('low');
      });

      test('keeps the existing value when the field changes to an enum field whose choices already include it', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'high' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await commitField(container, 'severity');

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('high');
      });

      test('resets a non-numeric value to empty when the field changes to number', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'foobar' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await commitField(container, 'retries');

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('');
      });

      test('keeps an existing numeric-looking value when the field changes to number', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: '7' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await commitField(container, 'retries');

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('7');
      });

      test('keeps the existing value when the field changes between two fields of the same (string) type', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'label', value: 'foobar' })] });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule], {
          fieldOptions: [...typedFieldOptions, { value: 'owner', label: 'Owner' }],
        });
        await commitField(container, 'owner');

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('foobar');
      });

      test('full mode never resets the condition value when the field changes (conditions-only-only behavior)', async () => {
        const rule = makeRule({ conditions: [makeCondition({ field: 'path', value: 'src/**' })] });
        const { container, onValueChange } = renderBuilder([rule]);
        const { field: fieldSelect } = await openCondition(container);

        await fireEvent.change(fieldSelect, { target: { value: 'label' } });

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('src/**');
      });
    });

    describe('stripping hidden actions', () => {
      test('emits actions: [] for a rule that arrives with actions and is then edited in conditions-only mode', async () => {
        const ruleWithActions = makeRule({
          conditions: [makeCondition({ field: 'label', value: 'foo' })],
          actions: [makeAction()],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([ruleWithActions]);
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        expect(onValueChange).toHaveBeenCalledTimes(1);
        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].actions).toEqual([]);
      });

      test('strips actions from every rule in the emitted array, not only the edited one', async () => {
        const editedRule = makeRule({
          id: 'r1',
          conditions: [makeCondition({ field: 'label', value: 'foo' })],
          actions: [makeAction()],
        });
        const untouchedRule = makeRule({
          id: 'r2',
          label: 'Second Rule',
          conditions: [makeCondition({ id: 'c2', field: 'label', value: 'bar' })],
          actions: [makeAction({ id: 'a2' })],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([
          editedRule,
          untouchedRule,
        ]);
        await openRule(container);
        const addCondBtn = container.querySelectorAll<HTMLElement>(
          '[data-irb-add="condition"]',
        )[0]!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].actions).toEqual([]);
        expect(nextRules[1].actions).toEqual([]);
      });

      test('full mode still preserves actions on edit (does not strip them)', async () => {
        const rule = makeRule({ actions: [makeAction()] });
        const { container, onValueChange } = renderBuilder([rule]);
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].actions).toEqual([makeAction()]);
      });
    });

    describe('normalizing unsupported operators', () => {
      test('coerces a leftover full-mode operator to "eq" (and strips actions) when a rule carrying it is edited in conditions-only mode', async () => {
        const ruleWithLegacyOperator = makeRule({
          conditions: [makeCondition({ field: 'label', operator: 'matches', value: 'foo' })],
          actions: [makeAction()],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([ruleWithLegacyOperator]);
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        expect(onValueChange).toHaveBeenCalledTimes(1);
        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].operator).toBe('eq');
        expect(nextRules[0].actions).toEqual([]);
      });

      test('leaves an already-valid conditions-only operator untouched', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'label', operator: 'gte', value: 'foo' })],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].operator).toBe('gte');
      });

      test('full mode never coerces condition operators (conditions-only-only behavior)', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'path', operator: 'matches', value: 'src/**' })],
        });
        const { container, onValueChange } = renderBuilder([rule]);
        await openRule(container);
        const addCondBtn = container.querySelector<HTMLElement>('[data-irb-add="condition"]')!;

        await fireEvent.click(addCondBtn);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].operator).toBe('matches');
      });

      test('displays the "eq" label in the readonly summary for a legacy operator, before any edit', () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'label', operator: 'matches', value: 'foo' })],
        });
        const { container } = renderConditionsOnlyBuilder([rule], {
          readonly: true,
          onValueChange: undefined,
        });

        expect(container.textContent?.replace(/\s+/g, ' ')).toContain('Label is foo');
        expect(container.textContent).not.toContain('matches');
      });

      test('the editable operator select shows "eq" selected for a legacy operator, before any edit', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'label', operator: 'matches', value: 'foo' })],
        });
        const { container } = renderConditionsOnlyBuilder([rule]);
        const { test: operatorSelect } = await openCondition(container);

        expect(operatorSelect.value).toBe('eq');
        expect(operatorSelect.selectedOptions[0]?.value).toBe('eq');
      });

      test('full mode readonly summary displays the raw operator label unchanged, before any edit', () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'path', operator: 'matches', value: 'src/**' })],
        });
        const { container } = renderBuilder([rule], { readonly: true, onValueChange: undefined });

        expect(container.textContent).toContain('matches');
      });
    });

    describe('normalizing unsupported condition values', () => {
      test('coerces a value invalid for its field type when the rule is edited via an unrelated change (renaming the rule)', async () => {
        const rule = makeRule({
          conditions: [
            makeCondition({ id: 'c1', field: 'enabled', operator: 'matches', value: 'src/**' }),
          ],
          actions: [makeAction()],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        const ruleNameInput = await startRename(container);

        await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
        await fireEvent.blur(ruleNameInput);

        expect(onValueChange).toHaveBeenCalledTimes(1);
        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('false');
        expect(nextRules[0].conditions[0].operator).toBe('eq');
        expect(nextRules[0].actions).toEqual([]);
      });

      test('coerces an enum value outside the field choices when the rule is edited via an unrelated change', async () => {
        const rule = makeRule({
          conditions: [
            makeCondition({ id: 'c1', field: 'severity', operator: 'is', value: 'nonexistent' }),
          ],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        const ruleNameInput = await startRename(container);

        await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
        await fireEvent.blur(ruleNameInput);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('low');
      });

      test('leaves an already-valid condition value untouched on an unrelated edit', async () => {
        const rule = makeRule({
          conditions: [
            makeCondition({ id: 'c1', field: 'enabled', operator: 'eq', value: 'true' }),
          ],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        const ruleNameInput = await startRename(container);

        await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
        await fireEvent.blur(ruleNameInput);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('true');
      });

      test('full mode never coerces condition values (conditions-only-only behavior)', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ field: 'path', operator: 'matches', value: 'not-a-bool' })],
        });
        const { container, onValueChange } = renderBuilder([rule]);
        const ruleNameInput = await startRename(container);

        await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
        await fireEvent.blur(ruleNameInput);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('not-a-bool');
      });

      test.each(['e', '+e', 'e+', 'e5'])(
        'coerces an exponent-only fragment (%s) with no mantissa to empty on an unrelated edit',
        async (staleValue) => {
          const rule = makeRule({
            conditions: [
              makeCondition({ id: 'c1', field: 'retries', operator: 'is', value: staleValue }),
            ],
          });
          const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
          const ruleNameInput = await startRename(container);

          await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
          await fireEvent.blur(ruleNameInput);

          const [nextRules] = onValueChange.mock.calls[0]!;
          expect(nextRules[0].conditions[0].value).toBe('');
        },
      );

      test.each(['0x10', '5px'])(
        'coerces a non-canonical numeric value (%s) to empty on an unrelated edit — matches what the number input would blank',
        async (staleValue) => {
          const rule = makeRule({
            conditions: [
              makeCondition({ id: 'c1', field: 'retries', operator: 'is', value: staleValue }),
            ],
          });
          const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
          const ruleNameInput = await startRename(container);

          await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
          await fireEvent.blur(ruleNameInput);

          const [nextRules] = onValueChange.mock.calls[0]!;
          expect(nextRules[0].conditions[0].value).toBe('');
        },
      );

      test.each(['   ', '\t', '\n '])(
        'coerces a whitespace-only numeric value (%j) to empty on an unrelated edit — a blank number is not a valid number',
        async (whitespaceValue) => {
          const rule = makeRule({
            conditions: [
              makeCondition({
                id: 'c1',
                field: 'retries',
                operator: 'is',
                value: whitespaceValue,
              }),
            ],
          });
          const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
          const ruleNameInput = await startRename(container);

          await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
          await fireEvent.blur(ruleNameInput);

          const [nextRules] = onValueChange.mock.calls[0]!;
          expect(nextRules[0].conditions[0].value).toBe('');
        },
      );

      test('leaves a canonical numeric value untouched on an unrelated edit', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ id: 'c1', field: 'retries', operator: 'is', value: '42' })],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        const ruleNameInput = await startRename(container);

        await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
        await fireEvent.blur(ruleNameInput);

        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('42');
      });

      test.each(['-', '1.', '1e', '1e5', '-2.5'])(
        'treats the in-progress numeric typing state (%s) as valid — not coerced — on an unrelated edit',
        async (typedValue) => {
          const rule = makeRule({
            conditions: [
              makeCondition({ id: 'c1', field: 'retries', operator: 'is', value: typedValue }),
            ],
          });
          const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
          const ruleNameInput = await startRename(container);

          await fireEvent.input(ruleNameInput, { target: { value: 'Renamed Rule' } });
          await fireEvent.blur(ruleNameInput);

          const [nextRules] = onValueChange.mock.calls[0]!;
          expect(nextRules[0].conditions[0].value).toBe(typedValue);
        },
      );

      test('typing on from "1" to "1.5" never blanks the number on the way', async () => {
        const rule = makeRule({
          conditions: [makeCondition({ id: 'c1', field: 'retries', operator: 'is', value: '1' })],
        });
        const { container, onValueChange } = renderConditionsOnlyBuilder([rule]);
        const { value: valueInput } = await openCondition(container);

        await fireEvent.focus(valueInput);
        await fireEvent.input(valueInput, { target: { value: '1.' } });
        expect(onValueChange).not.toHaveBeenCalled();
        expect(valueInput.value).toBe('1.');

        await fireEvent.input(valueInput, { target: { value: '1.5' } });
        expect(onValueChange).toHaveBeenCalledTimes(1);
        const [nextRules] = onValueChange.mock.calls[0]!;
        expect(nextRules[0].conditions[0].value).toBe('1.5');
      });
    });
  });

  describe('flat-conditions mode', () => {
    test('accepts direct conditions and makes grouped rule state a type error', () => {
      const validProps = {
        mode: 'flat-conditions',
        conditions: [makeCondition({ operator: 'eq' })],
        fieldOptions: typedFieldOptions,
        onValueChange: () => {},
      } satisfies InvocationRuleBuilderProps;

      expect(validProps.conditions).toHaveLength(1);

      const invalidProps = {
        mode: 'flat-conditions',
        conditions: [],
        rules: [makeRule()],
        fieldOptions: typedFieldOptions,
        onValueChange: () => {},
      } as const;
      // @ts-expect-error flat-conditions mode cannot accept rule groups
      const invalidContract: InvocationRuleBuilderProps = invalidProps;
      expect(invalidProps.rules).toHaveLength(1);
    });

    test('reads as one line of filters, with no rule to name, move or remove', () => {
      const { container } = renderFlatConditionsBuilder([
        makeCondition({ field: 'label', operator: 'eq', value: 'security' }),
        makeCondition({ id: 'c2', field: 'retries', operator: 'gte', value: '3' }),
      ]);

      expect(sentence(container)).toBe('Conditions Label is security and Retries is at least 3');
      expect(container.querySelector('[data-irb-rule]')).toBeNull();
      expect(container.querySelector('[data-irb-add-rule]')).toBeNull();
      expect(container.querySelector('[data-irb-add]')?.getAttribute('aria-label')).toBe(
        'Add condition',
      );
    });

    test('keeps a semantic heading for screen-reader section navigation', () => {
      const { container } = renderFlatConditionsBuilder([]);
      const heading = container.querySelector('h3.cinder-sr-only');

      expect(heading?.textContent).toBe('Conditions');
    });

    test('emits the direct conditions array and a change without rule metadata', async () => {
      const { container, onValueChange } = renderFlatConditionsBuilder([
        makeCondition({ field: 'label', operator: 'eq', value: 'security' }),
      ]);
      const { value: valueInput } = await openCondition(container);

      await fireEvent.input(valueInput, { target: { value: 'backend' } });

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextConditions, change] = onValueChange.mock.calls[0]!;
      expect(nextConditions).toEqual([
        makeCondition({ field: 'label', operator: 'eq', value: 'backend' }),
      ]);
      expect(change).toEqual({
        type: 'update-condition',
        conditionId: 'c1',
        field: 'value',
      });
      expect(change).not.toHaveProperty('ruleId');
    });

    test('adds and removes conditions through the direct flat contract', async () => {
      const initialCondition = makeCondition({ field: 'label', operator: 'eq' });
      const added = renderFlatConditionsBuilder([]);

      await fireEvent.click(
        added.container.querySelector<HTMLElement>('[data-irb-add="condition"]')!,
      );

      const [addedConditions, addChange] = added.onValueChange.mock.calls[0]!;
      expect(addedConditions).toHaveLength(1);
      expect(addChange).toEqual({
        type: 'add-condition',
        conditionId: addedConditions[0].id,
      });

      cleanup();
      const removed = renderFlatConditionsBuilder([initialCondition]);
      await fireEvent.click(editorButton(await openPart(removed.container, 'c1'), 'Remove'));

      expect(removed.onValueChange.mock.calls[0]?.[0]).toEqual([]);
      expect(removed.onValueChange.mock.calls[0]?.[1]).toEqual({
        type: 'remove-condition',
        conditionId: 'c1',
      });
    });
  });

  describe('reading a rule', () => {
    test('a rule reads as a sentence: when these hold, run this', () => {
      const rule = makeRule({
        conditions: [
          makeCondition(),
          makeCondition({ id: 'c2', field: 'label', operator: 'is', value: 'security' }),
        ],
      });
      const { container } = renderBuilder([rule], { label: 'Pull request rules' });

      expect(sentence(container)).toEndWith(
        ' When Path matches src/** and Label is security Run Security Review',
      );
      expect(container.querySelector('h3')?.textContent).toBe('Pull request rules');
      expect(container.querySelector('h4')?.textContent).toBe('PR Review Rule');
    });

    test.each([
      ['src/auth/**', true],
      ['package.json', true],
      ['node_modules', true],
      ['security', false],
      ['needs review', false],
      ['1.5', false],
      ['Dr. Smith', false],
    ])('the value %s is set as code: %p', (value, code) => {
      const { container } = renderBuilder([makeRule({ conditions: [makeCondition({ value })] })]);
      expect(container.querySelector('.cinder-invocation-rule-builder__code') !== null).toBe(code);
    });

    test('an empty rule says in words what it can hold and that it always runs', async () => {
      const { container } = renderBuilder([makeRule({ conditions: [], actions: [] })]);
      await openRule(container);
      expect(sentence(container)).toContain(
        'When Add condition Without one, this rule always runs. Run Add action',
      );
    });

    test('read only is the sentence with nothing to press', () => {
      const { container } = renderBuilder(
        [makeRule(), makeRule({ id: 'r2', label: 'Catch-all', conditions: [], actions: [] })],
        { readonly: true },
      );
      const cards = [...container.querySelectorAll<HTMLElement>('[data-irb-rule]')];
      expect(cards.map(sentence)).toEqual([
        'PR Review Rule When Path matches src/** Run Security Review',
        'Catch-all Always Run Nothing',
      ]);
      expect(container.querySelector('button, input, select, textarea')).toBeNull();
    });
  });

  describe('the editor', () => {
    test('editing one rule keeps committed changes and returns focus on close', async () => {
      const { container, rules } = renderKept([makeRule(), makeRule({ id: 'r2', label: 'Other' })]);
      expect(container.querySelector('[data-irb-part]')).toBeNull();
      await openRule(container);
      expect(container.querySelector('[data-irb-rule="r2"] [data-irb-part]')).toBeNull();
      const { value } = await openCondition(container);
      await fireEvent.input(value, { target: { value: 'docs/**' } });
      await fireEvent.click(
        editorButton(document.querySelector('.cinder-invocation-rule-builder__editor')!, 'Done'),
      );
      const edit = container.querySelector<HTMLElement>('[data-irb-rule-edit]')!;
      await fireEvent.click(edit);
      await waitFor(() => expect(document.activeElement).toBe(edit));
      expect(rules()[0]?.conditions[0]?.value).toBe('docs/**');
      expect(container.querySelector('[data-irb-part]')).toBeNull();
      expect(sentence(container)).toContain('docs/**');
    });

    test('closing a rule removes an untouched provisional condition', async () => {
      const { container, rules } = renderKept([makeRule()]);
      await openRule(container);
      await fireEvent.click(container.querySelector('[data-irb-add="condition"]')!);
      await waitFor(() => expect(editorIsOpen(container)).toBe(true));
      await fireEvent.click(container.querySelector('[data-irb-rule-edit]')!);
      await waitFor(() => expect(rules()[0]?.conditions).toHaveLength(1));
    });

    test('closing a rule removes an untouched provisional action', async () => {
      const { container, rules } = renderKept([makeRule()]);
      await openRule(container);
      await fireEvent.click(container.querySelector('[data-irb-add="action"]')!);
      await waitFor(() => expect(editorIsOpen(container)).toBe(true));
      await fireEvent.click(container.querySelector('[data-irb-rule-edit]')!);
      await waitFor(() => expect(rules()[0]?.actions).toHaveLength(1));
    });

    test('pressing a condition opens its editor, and pressing it again closes it', async () => {
      const { container } = renderBuilder([makeRule()]);
      await openRule(container);
      const part = container.querySelector<HTMLElement>('[data-irb-part="c1"]')!;
      expect(part.getAttribute('aria-haspopup')).toBe('dialog');

      const editor = await openPart(container, 'c1');
      expect(part.getAttribute('aria-expanded')).toBe('true');
      expect(
        [...editor.querySelectorAll('label')].map((label) => label.textContent?.trim()),
      ).toEqual(['Field', 'Test', 'Value']);

      await fireEvent.click(part);
      expect(part.getAttribute('aria-expanded')).toBe('false');
    });

    test('backing out of a condition just added takes it away again', async () => {
      const { container, rules } = renderKept([makeRule()]);
      await openRule(container);
      await fireEvent.click(container.querySelector('[data-irb-add="condition"]')!);
      await waitFor(() => expect(editorIsOpen(container)).toBe(true));
      expect(rules()[0]?.conditions).toHaveLength(2);

      await fireEvent.keyDown(document, { key: 'Escape' });

      await waitFor(() => expect(rules()[0]?.conditions).toHaveLength(1));
      expect(editorIsOpen(container)).toBe(false);
    });

    test('pressing a condition just added backs out of it too', async () => {
      const { container, rules } = renderKept([makeRule()]);
      await openRule(container);
      await fireEvent.click(container.querySelector('[data-irb-add="condition"]')!);
      await waitFor(() => expect(editorIsOpen(container)).toBe(true));

      await fireEvent.click(container.querySelector('[data-irb-part][aria-expanded="true"]')!);

      await waitFor(() => expect(rules()[0]?.conditions).toHaveLength(1));
      expect(editorIsOpen(container)).toBe(false);
    });

    test('a condition just added stays once it is changed, or when Done is pressed', async () => {
      const { container, rules } = renderKept([makeRule()]);
      await openRule(container);
      for (const [index, keep] of ['change', 'done'].entries()) {
        await fireEvent.click(container.querySelector('[data-irb-add="condition"]')!);
        await waitFor(() => expect(editorIsOpen(container)).toBe(true));
        const editor = document.querySelector<HTMLElement>(
          '.cinder-invocation-rule-builder__editor',
        )!;
        if (keep === 'change') {
          await fireEvent.input(editor.querySelector('input')!, { target: { value: 'docs' } });
          await fireEvent.keyDown(document, { key: 'Escape' });
        } else {
          await fireEvent.click(editorButton(editor, 'Done'));
        }
        await waitFor(() => expect(editorIsOpen(container)).toBe(false));
        expect(rules()[0]?.conditions).toHaveLength(index + 2);
      }
    });

    test('removing a condition moves focus to the one before it, and the last one to Add', async () => {
      const { container, rules } = renderKept([
        makeRule({ conditions: [makeCondition(), makeCondition({ id: 'c2' })] }),
      ]);
      await fireEvent.click(editorButton(await openPart(container, 'c2'), 'Remove'));
      await waitFor(() => expect(document.activeElement?.getAttribute('data-irb-part')).toBe('c1'));
      await fireEvent.click(editorButton(await openPart(container, 'c1'), 'Remove'));
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-irb-add')).toBe('condition'),
      );
      expect(rules()[0]?.conditions).toEqual([]);
    });

    test('the editor closes when the page takes its condition away', async () => {
      const { container, rerender } = renderBuilder([makeRule()]);
      await openPart(container, 'c1');
      await rerender({ rules: [makeRule({ conditions: [] })] });
      await waitFor(() =>
        expect(document.querySelectorAll('.cinder-invocation-rule-builder__editor').length).toBe(0),
      );
    });

    test('the field list offers every field until something is typed', async () => {
      const rule = makeRule({ conditions: [makeCondition({ field: 'label', operator: 'eq' })] });
      const { container } = renderConditionsOnlyBuilder([rule]);
      const { field } = await openCondition(container);
      const listed = () =>
        [...document.querySelectorAll('[role="option"]')].map((option) =>
          option.textContent?.trim(),
        );

      await fireEvent.click(field);
      await waitFor(() => expect(listed()).toEqual(['Retries', 'Enabled', 'Severity', 'Label']));
      await fireEvent.input(field, { target: { value: 'sev' } });
      await waitFor(() => expect(listed()).toEqual(['Severity']));
    });
  });

  describe('naming, moving and removing a rule', () => {
    const second = () => makeRule({ id: 'r2', label: 'Second Rule' });

    test('Enter keeps a new name and Escape keeps the old one, both back on the pencil', async () => {
      const { container, rules } = renderKept([makeRule()]);
      for (const [key, name] of [
        ['Escape', 'PR Review Rule'],
        ['Enter', 'Renamed'],
      ] as const) {
        const field = await startRename(container);
        expect(document.activeElement).toBe(field);
        await fireEvent.input(field, { target: { value: 'Renamed' } });
        await fireEvent.keyDown(field, { key });
        expect(container.querySelector('textarea')).toBeNull();
        expect(rules()[0]?.label).toBe(name);
        await waitFor(() =>
          expect(document.activeElement?.getAttribute('aria-label')).toBe(`Edit ${name}`),
        );
      }
    });

    test('a rule name never holds a line break', async () => {
      const { container } = renderBuilder([makeRule()]);
      const field = await startRename(container);
      await fireEvent.input(field, { target: { value: 'Long\nname' } });
      expect(field.value).toBe('Long name');
    });

    test('a new rule opens its name for typing', async () => {
      const { container } = renderKept([]);
      await fireEvent.click(container.querySelector('[data-irb-add-rule]')!);
      await waitFor(() => expect(document.activeElement?.tagName).toBe('TEXTAREA'));
    });

    test('pressing the grip without dragging offers Move up and Move down', async () => {
      const { container, onValueChange } = renderBuilder([makeRule(), second()]);
      const grip = container.querySelector<HTMLElement>('[aria-label="Move PR Review Rule"]')!;
      await fireEvent.pointerDown(grip, { clientX: 5, clientY: 5 });
      await fireEvent.pointerUp(grip, { clientX: 5, clientY: 5 });
      await fireEvent.click(grip, { clientX: 5, clientY: 5 });

      const panel = document.querySelector<HTMLElement>(
        '.cinder-invocation-rule-builder__move-panel',
      )!;
      expect(editorButton(panel, 'Move up').disabled).toBe(true);
      await fireEvent.click(editorButton(panel, 'Move down'));

      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules.map((rule: InvocationRule) => rule.id)).toEqual(['r2', 'r1']);
      expect(change).toEqual({ type: 'move-rule', ruleId: 'r1', fromIndex: 0, toIndex: 1 });
    });

    test('parts that share an id across rules and kinds are edited apart', async () => {
      const shared = [
        makeRule({
          conditions: [{ ...makeCondition(), id: 'x', value: 'one' }],
          actions: [{ ...makeAction(), id: 'x' }],
        }),
        makeRule({
          id: 'r2',
          label: 'Second rule',
          conditions: [{ ...makeCondition(), id: 'x', value: 'two' }],
          actions: [],
        }),
      ];
      const { container, onValueChange } = renderBuilder(shared);
      await openRule(container);
      const [first, action] = [...container.querySelectorAll<HTMLElement>('[data-irb-part="x"]')];
      const editor = () =>
        document.querySelector<HTMLElement>('.cinder-invocation-rule-builder__editor')!;

      await fireEvent.click(first!);
      expect(first?.getAttribute('aria-expanded')).toBe('true');

      await fireEvent.click(action!);
      expect(action?.getAttribute('aria-expanded')).toBe('true');
      expect(editor().querySelector('[id$="-editor-action"]')).not.toBeNull();

      await fireEvent.click(container.querySelectorAll<HTMLElement>('[data-irb-rule-edit]')[1]!);
      const other = container.querySelector<HTMLElement>(
        '[data-irb-rule="r2"] [data-irb-part="x"]',
      )!;
      await fireEvent.click(other!);
      expect(other.getAttribute('aria-expanded')).toBe('true');
      expect(editor().querySelector<HTMLInputElement>('[id$="-editor-value"]')!.value).toBe('two');

      await fireEvent.click(editorButton(editor(), 'Remove'));
      const [, change] = onValueChange.mock.calls[0]!;
      expect(change).toEqual({ type: 'remove-condition', ruleId: 'r2', conditionId: 'x' });
    });

    test('one rule alone has no grip', () => {
      const { container } = renderBuilder([makeRule()]);
      expect(container.querySelector('.cinder-sortable-handle')).toBeNull();
    });

    test('removing a rule that holds something asks first', async () => {
      const { container, onValueChange } = renderBuilder([makeRule(), second()]);
      await chooseRuleMenuItem(container, 'Remove');
      expect(onValueChange).not.toHaveBeenCalled();
      const dialog = document.querySelector<HTMLElement>('[role="alertdialog"], dialog')!;
      expect(dialog.textContent).toContain('Remove “PR Review Rule”?');

      await fireEvent.click(editorButton(dialog, 'Remove rule'));

      expect(onValueChange).toHaveBeenCalledTimes(1);
      const [nextRules, change] = onValueChange.mock.calls[0]!;
      expect(nextRules).toHaveLength(1);
      expect(change).toEqual({ type: 'remove-rule', ruleId: 'r1' });
    });

    test('an empty rule is removed at once', async () => {
      const { container, onValueChange } = renderBuilder([
        makeRule({ conditions: [], actions: [] }),
      ]);
      await chooseRuleMenuItem(container, 'Remove');
      expect(onValueChange).toHaveBeenCalledTimes(1);
    });
  });
});
