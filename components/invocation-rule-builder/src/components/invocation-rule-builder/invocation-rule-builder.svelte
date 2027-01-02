<script lang="ts" module>
  export type {
    InvocationRule,
    InvocationRuleAction,
    InvocationRuleBuilderMode,
    InvocationRuleBuilderProps,
    InvocationRuleBuilderSchemaProps,
    InvocationRuleChange,
    InvocationRuleCondition,
    InvocationRuleConditionChange,
    InvocationRuleConditionsOnlyOperator,
    InvocationRuleFieldType,
    InvocationRuleOption,
  } from './invocation-rule-builder.types.ts';
</script>

<script lang="ts">
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import Trash from '@lucide/svelte/icons/trash-2';
  import { tick, type Snippet } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Combobox from '@lostgradient/combobox/components/combobox/combobox.svelte';
  import ConfirmDialog from '@lostgradient/confirm-dialog/components/confirm-dialog/confirm-dialog.svelte';
  import Dropdown from '@lostgradient/dropdown/components/dropdown/dropdown.svelte';
  import DropdownItem from '@lostgradient/dropdown/components/dropdown-item/dropdown-item.svelte';
  import DropdownLabel from '@lostgradient/dropdown/components/dropdown-label/dropdown-label.svelte';
  import DropdownMenu from '@lostgradient/dropdown/components/dropdown-menu/dropdown-menu.svelte';
  import DropdownTrigger from '@lostgradient/dropdown/components/dropdown-trigger/dropdown-trigger.svelte';
  import Input from '@lostgradient/input/components/input/input.svelte';
  import NumberInput from '@lostgradient/number-input/components/number-input/number-input.svelte';
  import Popover from '@lostgradient/popover/components/popover/popover.svelte';
  import Segment from '@lostgradient/segmented-control/components/segment/segment.svelte';
  import SegmentedControl from '@lostgradient/segmented-control/components/segmented-control/segmented-control.svelte';
  import Select from '@lostgradient/select/components/select/select.svelte';
  import SortableList from '@lostgradient/sortable-list/components/sortable-list/sortable-list.svelte';
  import type {
    InvocationRule,
    InvocationRuleBuilderProps,
    InvocationRuleChange,
    InvocationRuleCondition,
    InvocationRuleConditionChange,
    InvocationRuleFieldType,
    InvocationRuleOption,
    InvocationRuleValueChoice,
  } from './invocation-rule-builder.types.ts';
  import './invocation-rule-builder.css';

  /**
   * Fixed operator vocabulary for conditions-only mode (`mode="conditions"`).
   * Cinder supplies these with default labels; the `operatorOptions` prop is
   * not accepted in this mode. Each label reads on from the field's name: "Retries is at least 3".
   */
  const CONDITIONS_ONLY_OPERATOR_OPTIONS: InvocationRuleOption[] = [
    { value: 'eq', label: 'is' },
    { value: 'gt', label: 'is more than' },
    { value: 'lt', label: 'is less than' },
    { value: 'gte', label: 'is at least' },
    { value: 'lte', label: 'is at most' },
  ];

  let {
    rules = [],
    conditions = [],
    onValueChange,
    fieldOptions,
    operatorOptions,
    actionOptions,
    mode = 'full',
    readonly = false,
    addRuleLabel = 'Add rule',
    addConditionLabel = 'Add condition',
    addActionLabel = 'Add action',
    label,
    class: className,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledby,
    ...rest
  }: InvocationRuleBuilderProps = $props();

  const baseId = $props.id();
  const sectionAriaLabel = $derived(
    ariaLabelledby ? undefined : (ariaLabel ?? label ?? 'Invocation rules'),
  );
  const effectiveReadonly = $derived(readonly || onValueChange === undefined);
  const conditionsOnly = $derived(mode === 'conditions' || mode === 'flat-conditions');
  const flatConditions = $derived(mode === 'flat-conditions');
  const renderedRules = $derived(
    flatConditions
      ? [{ id: `${baseId}-flat`, label: 'Conditions', conditions, actions: [] }]
      : rules,
  );

  /** The builder's name is drawn as its heading, with Add rule beside it. */
  const headingVisible = $derived(!flatConditions && label !== undefined && label !== '');

  /**
   * The operator options actually rendered and used for new conditions.
   * Fixed in conditions-only mode; consumer-supplied in full mode.
   */
  const resolvedOperatorOptions = $derived(
    conditionsOnly ? CONDITIONS_ONLY_OPERATOR_OPTIONS : (operatorOptions ?? []),
  );
  const resolvedActionOptions = $derived(actionOptions ?? []);

  /** The declared value type for a field, defaulting to `'string'`. */
  function fieldValueType(fieldValue: string): InvocationRuleFieldType {
    return fieldOptions.find((option) => option.value === fieldValue)?.type ?? 'string';
  }

  /** Enum choices declared on a field option, or an empty list. */
  function fieldEnumOptions(fieldValue: string): InvocationRuleValueChoice[] {
    return fieldOptions.find((option) => option.value === fieldValue)?.options ?? [];
  }

  /**
   * The type-appropriate default `value` for a field in conditions-only mode —
   * used both when a condition is first added and when its `field` changes to
   * one of a different (or enum-incompatible) type, so the stored value always
   * matches what the typed control actually renders.
   */
  function defaultConditionValue(fieldValue: string): string {
    const type = fieldValueType(fieldValue);
    switch (type) {
      case 'boolean':
        // Matches the value the Yes and No control reads: anything but 'true' is No.
        return 'false';
      case 'enum':
        return fieldEnumOptions(fieldValue)[0]?.value ?? '';
      case 'number':
      case 'string':
        return '';
    }
  }

  /**
   * A number-LIKE string — permissive enough to accept every intermediate
   * state a user legitimately passes through while typing into a native
   * `<input type="number">` (a lone `-`, a trailing `.` as in `'1.'`, a
   * partial exponent like `'1e'` or `'1e5'`, `'-2.5'`, and so on), so
   * `emitChange` — which runs on every value edit, not just field changes —
   * never fights live typing by blanking a value mid-keystroke.
   *
   * It still rejects strings a number input would never produce and that
   * only arrive as stale prop data: hex (`'0x10'`), units (`'5px'`), plain
   * words (`'foo'`), exponent-only fragments with no mantissa (`'e'`, `'+e'`,
   * `'e+'`), or whitespace mixed with letters. The first alternative covers a
   * digit-bearing number with an optional exponent; the second covers the bare
   * sign/decimal intermediates (`''`, `'-'`, `'+'`, `'.'`, `'-.'`) that a number
   * input surfaces mid-typing — an exponent is only ever valid glued to a
   * mantissa, never on its own.
   */
  const NUMBER_LIKE_VALUE_PATTERN = /^([+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d*)?|[+-]?\.?)$/i;

  /**
   * Whether a stored condition value is still a faithful representation of
   * what the typed control for `type` would render — i.e. whether it's safe
   * to keep across a field change instead of resetting to the type's default.
   */
  function isValueValidForFieldType(
    value: string,
    type: InvocationRuleFieldType,
    fieldValue: string,
  ): boolean {
    switch (type) {
      case 'boolean':
        return value === 'true' || value === 'false';
      case 'enum':
        return fieldEnumOptions(fieldValue).some((option) => option.value === value);
      case 'number':
        // Blank is allowed; otherwise a number-like string is valid — lenient
        // enough to not fight live typing, strict enough to still reject stale
        // non-numeric data like hex or unit-suffixed strings. A whitespace-only
        // value renders blank in the number input, so it is treated as invalid
        // (normalized to '') rather than persisting the hidden spaces.
        return (
          value === '' || (value.trim() !== '' && NUMBER_LIKE_VALUE_PATTERN.test(value.trim()))
        );
      case 'string':
        return true;
    }
  }

  /** Whether `operator` is one of the fixed conditions-only mode operators. */
  function isConditionsOnlyOperator(operator: string): boolean {
    return CONDITIONS_ONLY_OPERATOR_OPTIONS.some((option) => option.value === operator);
  }

  /**
   * The operator to display for a condition — in the readonly summary label
   * and as the selected value of the editable operator `<select>`. In full
   * mode this is always the raw stored operator. In conditions-only mode, a
   * rule can arrive carrying a legacy operator outside the fixed
   * eq/gt/lt/gte/lte set (e.g. a leftover `'matches'` from full mode); this
   * displays `'eq'` in that case instead of an operator the mode forbids —
   * matching what `emitChange` would coerce it to on the next edit, and
   * keeping the operator `<select>` always showing a valid selected option.
   */
  function displayOperator(operator: string): string {
    return conditionsOnly && !isConditionsOnlyOperator(operator) ? 'eq' : operator;
  }

  /**
   * Emits `onValueChange`. In conditions-only mode, normalizes every emitted rule
   * first so it's internally consistent regardless of what the incoming
   * `rules` prop originally carried (e.g. a consumer switching existing
   * full-mode rules into conditions-only mode):
   *
   * - Strips `actions` — conditions-only rules never carry an action target.
   * - Coerces any condition `operator` outside the fixed eq/gt/lt/gte/lte set
   *   to `'eq'` (e.g. a leftover full-mode operator like `'matches'`).
   * - Coerces any condition `value` that isn't valid for its field's
   *   inferred type to that type's default (e.g. a boolean field whose value
   *   is an arbitrary string, or an enum field whose value isn't one of its
   *   choices) — the same check and defaults used for field-type changes.
   *
   * Full mode passes rules through unchanged.
   */
  function emitChange(nextRules: InvocationRule[], change: InvocationRuleChange): void {
    const rulesToEmit = conditionsOnly
      ? nextRules.map((rule) => ({
          ...rule,
          actions: [],
          conditions: rule.conditions.map((condition) => {
            const type = fieldValueType(condition.field);
            // A boolean's operator is said as "is", never chosen, so it is always `eq`.
            const operator =
              type !== 'boolean' && isConditionsOnlyOperator(condition.operator)
                ? condition.operator
                : 'eq';
            const value = isValueValidForFieldType(condition.value, type, condition.field)
              ? condition.value
              : defaultConditionValue(condition.field);
            return operator === condition.operator && value === condition.value
              ? condition
              : { ...condition, operator, value };
          }),
        }))
      : nextRules;
    if (flatConditions) {
      if (
        change.type !== 'add-condition' &&
        change.type !== 'remove-condition' &&
        change.type !== 'update-condition'
      ) {
        return;
      }
      const { ruleId: _ruleId, ...conditionChange } = change;
      const conditionChangeHandler = onValueChange as
        | ((
            nextConditions: InvocationRuleCondition[],
            conditionChange: InvocationRuleConditionChange,
          ) => void)
        | undefined;
      conditionChangeHandler?.(rulesToEmit[0]?.conditions ?? [], conditionChange);
      return;
    }
    const ruleChangeHandler = onValueChange as
      ((nextRules: InvocationRule[], ruleChange: InvocationRuleChange) => void) | undefined;
    ruleChangeHandler?.(rulesToEmit, change);
  }

  /** Announcement text for the live region. */
  let announcement = $state('');
  let ruleLabelDrafts = $state<Record<string, { baseLabel: string; value: string }>>({});

  function announce(message: string): void {
    announcement = '';
    // Reset then set on the next tick so repeated identical messages re-trigger
    // the live region update.
    void tick().then(() => {
      announcement = message;
      return undefined;
    });
  }

  // ---------------------------------------------------------------------------
  // Pure rule-mutation helpers (never mutate input; always return new arrays)
  // ---------------------------------------------------------------------------

  function generateId(): string {
    return `${Math.random().toString(36).slice(2)}-${Date.now()}`;
  }

  function updateRules(
    ruleId: string,
    updater: (rule: InvocationRule) => InvocationRule,
  ): InvocationRule[] {
    return renderedRules.map((rule) => (rule.id === ruleId ? updater(rule) : rule));
  }

  // ---------------------------------------------------------------------------
  // Rule-level handlers
  // ---------------------------------------------------------------------------

  function handleAddRule(): void {
    const ruleId = generateId();
    const nextRules: InvocationRule[] = [
      ...renderedRules,
      { id: ruleId, label: `Rule ${renderedRules.length + 1}`, conditions: [], actions: [] },
    ];
    const change: InvocationRuleChange = { type: 'add-rule', ruleId };
    emitChange(nextRules, change);
    announce('Rule added.');
    renamingRuleId = ruleId;
    void tick().then(() => revealRule(ruleId));
  }

  /** Focusing a new rule's name brings only its line into view, not the buttons under it. The last
      button is scrolled to, not the card: a page with a fixed bar sets its scroll margin on controls. */
  function revealRule(ruleId: string): void {
    const adds = ruleElement(ruleId)?.querySelectorAll('[data-irb-add]');
    adds?.item(adds.length - 1)?.scrollIntoView({ block: 'nearest' });
  }

  /** The rule the dialog asks about, and its name, which the closing dialog still shows. */
  let removingRule = $state.raw<InvocationRule | null>(null);
  let removingName = $state('');
  let confirmingRuleId = '';

  /** A rule that holds something is lost whole with no undo, so it asks. An empty one goes at once. */
  function handleRemoveRule(rule: InvocationRule, ruleIndex: number): void {
    if (rule.conditions.length > 0 || rule.actions.length > 0) {
      removingName = rule.label;
      confirmingRuleId = rule.id;
      removingRule = rule;
      return;
    }
    removeRule(rule.id, rule.label, ruleIndex);
    void tick().then(settleFocus);
  }

  function confirmRemoveRule(): void {
    const ruleIndex = renderedRules.findIndex((rule) => rule.id === confirmingRuleId);
    if (ruleIndex >= 0) removeRule(confirmingRuleId, removingName, ruleIndex);
  }

  function removeRule(ruleId: string, ruleLabel: string, ruleIndex: number): void {
    const neighbour = renderedRules[ruleIndex > 0 ? ruleIndex - 1 : 1];
    const nextRules = renderedRules.filter((rule) => rule.id !== ruleId);
    const change: InvocationRuleChange = { type: 'remove-rule', ruleId };
    emitChange(nextRules, change);
    announce(`${ruleLabel} removed.`);
    focusNext = () => [
      ...(neighbour ? ruleButtons(neighbour.id) : []),
      region?.querySelector<HTMLElement>('[data-irb-add-rule]'),
    ];
  }

  function handleMoveRule(ruleId: string, fromIndex: number, direction: -1 | 1): void {
    const toIndex = fromIndex + direction;
    if (toIndex < 0 || toIndex >= renderedRules.length) return;
    const nextRules = [...renderedRules];
    const [moved] = nextRules.splice(fromIndex, 1);
    nextRules.splice(toIndex, 0, moved!);
    const change: InvocationRuleChange = { type: 'move-rule', ruleId, fromIndex, toIndex };
    emitChange(nextRules, change);
    announce(`${moved!.label} moved to position ${toIndex + 1} of ${nextRules.length}.`);
  }

  function handleRenameRule(ruleId: string, nextLabelValue: string): void {
    const nextLabel = nextLabelValue.trim() || 'Untitled rule';
    const { [ruleId]: _removedDraft, ...remainingDrafts } = ruleLabelDrafts;
    ruleLabelDrafts = remainingDrafts;
    const currentLabel = renderedRules.find((rule) => rule.id === ruleId)?.label;
    if (currentLabel === nextLabel) return;
    const nextRules = updateRules(ruleId, (rule) => ({ ...rule, label: nextLabel }));
    const change: InvocationRuleChange = { type: 'rename-rule', ruleId };
    emitChange(nextRules, change);
  }

  /** The rule whose name is a field right now. */
  let renamingRuleId = $state<string | null>(null);

  function finishRename(rule: InvocationRule, nextLabel: string, returnFocus: boolean): void {
    renamingRuleId = null;
    handleRenameRule(rule.id, nextLabel);
    if (!returnFocus) return;
    focusNext = () => ruleButtons(rule.id);
    void tick().then(settleFocus);
  }

  /** The menu gives focus back to its button as it closes; the name field opens after that. */
  function renameAfterMenu(ruleId: string): void {
    setTimeout(() => (renamingRuleId = ruleId));
  }

  const focusAndSelect: Attachment<HTMLTextAreaElement> = (field) => {
    field.focus();
    field.select();
  };

  function ruleLabelDraft(rule: InvocationRule): string {
    const draft = ruleLabelDrafts[rule.id];
    return draft?.baseLabel === rule.label ? draft.value : rule.label;
  }

  // ---------------------------------------------------------------------------
  // Condition handlers
  // ---------------------------------------------------------------------------

  function handleAddCondition(ruleId: string): string {
    const conditionId = generateId();
    const firstField = fieldOptions[0]?.value ?? '';
    const firstOperator = resolvedOperatorOptions[0]?.value ?? '';
    // In conditions-only mode, seed a type-appropriate default (e.g. 'false'
    // for a boolean field, the first choice for an enum field) so the stored
    // value matches what the typed control renders immediately on add.
    const initialValue = conditionsOnly ? defaultConditionValue(firstField) : '';
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      conditions: [
        ...rule.conditions,
        { id: conditionId, field: firstField, operator: firstOperator, value: initialValue },
      ],
    }));
    const change: InvocationRuleChange = { type: 'add-condition', ruleId, conditionId };
    emitChange(nextRules, change);
    announce('Condition added.');
    return conditionId;
  }

  function handleRemoveCondition(ruleId: string, conditionId: string): void {
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      conditions: rule.conditions.filter((condition) => condition.id !== conditionId),
    }));
    const change: InvocationRuleChange = { type: 'remove-condition', ruleId, conditionId };
    emitChange(nextRules, change);
    announce('Condition removed.');
  }

  function handleUpdateCondition(
    ruleId: string,
    conditionId: string,
    field: keyof InvocationRuleCondition,
    value: string,
  ): void {
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      conditions: rule.conditions.map((condition) => {
        if (condition.id !== conditionId) return condition;
        // Changing which field a condition tests, in conditions-only mode: if
        // the current value is no longer a faithful representation of the new
        // field's type (e.g. an arbitrary string against a field that's now
        // boolean, or a value outside a new enum field's choices), reset it to
        // that type's default so the stored value matches the typed control
        // that's about to render. Same-type (and enum-with-matching-value)
        // field changes keep the value the user already entered.
        if (field === 'field' && conditionsOnly) {
          const nextType = fieldValueType(value);
          const nextValue = isValueValidForFieldType(condition.value, nextType, value)
            ? condition.value
            : defaultConditionValue(value);
          return { ...condition, field: value, value: nextValue };
        }
        return { ...condition, [field]: value };
      }),
    }));
    const change: InvocationRuleChange = {
      type: 'update-condition',
      ruleId,
      conditionId,
      field,
    };
    emitChange(nextRules, change);
  }

  // ---------------------------------------------------------------------------
  // Action handlers
  // ---------------------------------------------------------------------------

  function handleAddAction(ruleId: string): string {
    const actionId = generateId();
    const firstTarget = resolvedActionOptions[0]?.value ?? '';
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      actions: [...rule.actions, { id: actionId, target: firstTarget }],
    }));
    const change: InvocationRuleChange = { type: 'add-action', ruleId, actionId };
    emitChange(nextRules, change);
    announce('Action added.');
    return actionId;
  }

  function handleRemoveAction(ruleId: string, actionId: string): void {
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      actions: rule.actions.filter((action) => action.id !== actionId),
    }));
    const change: InvocationRuleChange = { type: 'remove-action', ruleId, actionId };
    emitChange(nextRules, change);
    announce('Action removed.');
  }

  function handleUpdateAction(ruleId: string, actionId: string, target: string): void {
    const nextRules = updateRules(ruleId, (rule) => ({
      ...rule,
      actions: rule.actions.map((action) =>
        action.id === actionId ? { ...action, target } : action,
      ),
    }));
    const change: InvocationRuleChange = { type: 'update-action', ruleId, actionId };
    emitChange(nextRules, change);
  }

  // ---------------------------------------------------------------------------
  // Label helpers
  // ---------------------------------------------------------------------------

  function fieldLabel(value: string): string {
    return fieldOptions.find((option) => option.value === value)?.label ?? value;
  }

  function operatorLabel(value: string): string {
    const displayValue = displayOperator(value);
    return (
      resolvedOperatorOptions.find((option) => option.value === displayValue)?.label ?? displayValue
    );
  }

  function actionTargetLabel(value: string): string {
    return resolvedActionOptions.find((option) => option.value === value)?.label ?? value;
  }

  /** What a stored value reads as in the sentence. */
  function conditionValueLabel(condition: InvocationRuleCondition): string {
    if (!conditionsOnly) return condition.value;
    switch (fieldValueType(condition.field)) {
      case 'boolean':
        return condition.value === 'true' ? 'yes' : 'no';
      case 'enum':
        return (
          fieldEnumOptions(condition.field).find((option) => option.value === condition.value)
            ?.label ?? condition.value
        );
      case 'number':
      case 'string':
        return condition.value;
    }
  }

  /** The field already chosen is the text in the box, so until it is changed the list shows every
      field rather than that one alone. */
  function fieldMatches(option: InvocationRuleOption, query: string): boolean {
    const typed = query.trim().toLowerCase();
    return (
      typed === fieldLabel(editedCondition?.field ?? '').toLowerCase() ||
      option.label.toLowerCase().includes(typed)
    );
  }

  /** A path, a glob, a file name or a dotted key: one word that holds a separator. */
  const CODE_PATTERN = /^\S*([/*_]|\w\.[a-z])\S*$/i;

  function valueIsCode(condition: InvocationRuleCondition): boolean {
    return (
      (!conditionsOnly || fieldValueType(condition.field) === 'string') &&
      CODE_PATTERN.test(condition.value)
    );
  }

  /** A field typed in rather than chosen has no name of its own, so its key is what shows. */
  function fieldIsCode(field: string): boolean {
    return CODE_PATTERN.test(fieldLabel(field));
  }

  /** Says a read-only rule with no conditions applies every time, in the place of "When". */
  const noConditionsWord = 'Always';

  // ---------------------------------------------------------------------------
  // The editor: one panel, opened from the part it edits
  // ---------------------------------------------------------------------------

  type PartKind = 'condition' | 'action';
  type Part = { kind: PartKind; ruleId: string; id: string };

  let region = $state<HTMLElement>();
  let editingRuleId = $state<string | null>(null);
  let editing = $state.raw<Part | null>(null);
  let editorOpen = $state(false);
  let editorAnchor = $state.raw<HTMLElement | null>(null);
  /** A part just added and not changed yet: backing out of the editor takes it away again. */
  let untouched = $state.raw<Part | null>(null);

  const editedRule = $derived(renderedRules.find((rule) => rule.id === editing?.ruleId));
  const editedCondition = $derived(
    editing?.kind === 'condition'
      ? editedRule?.conditions.find((condition) => condition.id === editing?.id)
      : undefined,
  );
  const editedAction = $derived(
    editing?.kind === 'action'
      ? editedRule?.actions.find((action) => action.id === editing?.id)
      : undefined,
  );
  const editorTitle = $derived(editing?.kind === 'action' ? 'Action' : 'Condition');

  // The part can also go away from outside, with its rule or by the page: the editor goes with it.
  $effect(() => {
    if (editorOpen && !editedCondition && !editedAction) editorOpen = false;
  });

  /** An id is only unique among one rule's conditions or actions, so it never names a part alone. */
  function samePart(one: Part | null, other: Part | null): boolean {
    return one?.ruleId === other?.ruleId && one?.kind === other?.kind && one?.id === other?.id;
  }

  function togglePart(part: Part, anchor: HTMLElement): void {
    if (editorOpen && samePart(editing, part)) {
      dismissEditor();
      return;
    }
    if (editorOpen && samePart(untouched, editing)) removeEdited(false);
    untouched = null;
    editing = part;
    editorAnchor = anchor;
    editorOpen = true;
  }

  async function addPart(rule: InvocationRule, kind: PartKind): Promise<void> {
    const id = kind === 'condition' ? handleAddCondition(rule.id) : handleAddAction(rule.id);
    await tick();
    // A page that turned the addition down, or has yet to answer, has no part to edit.
    const added: Part = { kind, ruleId: rule.id, id };
    const anchor = partButton(added);
    if (!anchor) return;
    untouched = added;
    editing = added;
    editorAnchor = anchor;
    editorOpen = true;
  }

  /** The part being edited, which from here on has been changed. */
  function touch(): Part | null {
    untouched = null;
    return editing;
  }

  function updateEdited(field: 'field' | 'operator' | 'value', value: string): void {
    if (editedCondition?.[field] === value) return;
    const part = touch();
    if (part) handleUpdateCondition(part.ruleId, part.id, field, value);
  }

  function dismissEditor(): void {
    if (editing !== null && samePart(untouched, editing)) removeEdited();
    editorOpen = false;
  }

  function closeRuleEditor(ruleId: string, returnFocus = true): void {
    if (editing?.ruleId === ruleId && editorOpen) dismissEditor();
    editingRuleId = null;
    if (returnFocus) {
      void tick().then(() => {
        if (editingRuleId === null) {
          ruleElement(ruleId)?.querySelector<HTMLElement>('[data-irb-rule-edit]')?.focus();
        }
        return undefined;
      });
    }
  }

  function removeEdited(returnFocus = true): void {
    if (!editing) return;
    const { kind, ruleId, id } = editing;
    const parts = kind === 'condition' ? editedRule?.conditions : editedRule?.actions;
    const index = parts?.findIndex((part) => part.id === id) ?? -1;
    const neighbour = parts?.[index > 0 ? index - 1 : 1];
    editorOpen = false;
    untouched = null;
    if (kind === 'condition') handleRemoveCondition(ruleId, id);
    else handleRemoveAction(ruleId, id);
    if (returnFocus) {
      focusNext = () => [
        neighbour && partButton({ kind, ruleId, id: neighbour.id }),
        ruleElement(ruleId)?.querySelector<HTMLElement>(`[data-irb-add="${kind}"]`),
      ];
      void tick().then(settleFocus);
    }
  }

  /** The number a condition holds, or none when it is blank or was never a number. */
  function numberFrom(value: string): number | null {
    const number = Number(value);
    return value.trim() !== '' &&
      Number.isFinite(number) &&
      isValueValidForFieldType(value, 'number', '')
      ? number
      : null;
  }

  /** Enter in the value is done with it, as Done is. The field hears the same key and keeps what was
      typed, so it finishes before closing the editor takes its focus away. */
  const closeOnEnter: Attachment<HTMLInputElement> = (input) => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      setTimeout(() => (editorOpen = false));
    };
    input.addEventListener('keydown', close);
    return () => input.removeEventListener('keydown', close);
  };

  /** An existing condition opens on its value, the part most often changed. On touch that would
      raise the keyboard over the sheet, so nothing is focused for it there. */
  function editorFocus(panel: HTMLElement): HTMLElement | null {
    if (untouched !== null || window.matchMedia('(pointer: coarse)').matches) return null;
    const control = [...panel.querySelectorAll<HTMLElement>('[id]')].find(
      (element) => element.id === `${baseId}-editor-value`,
    );
    return control?.querySelector<HTMLElement>('[aria-checked="true"]') ?? control ?? null;
  }

  // ---------------------------------------------------------------------------
  // Focus after something is removed
  // ---------------------------------------------------------------------------

  type FocusCandidates = Array<HTMLElement | null | undefined>;

  /** Where focus goes once the thing that held it is gone. Read again when a panel finishes closing,
      because a modal sheet keeps the page inert until then. */
  let focusNext: (() => FocusCandidates) | null = null;

  function settleFocus(): void {
    if (!focusNext) return;
    for (const candidate of focusNext()) {
      candidate?.focus();
      if (candidate && document.activeElement === candidate) {
        focusNext = null;
        return;
      }
    }
  }

  function byData(attribute: string, value: string): HTMLElement | null {
    const all = region?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [];
    return [...all].find((element) => element.getAttribute(attribute) === value) ?? null;
  }

  const ruleElement = (id: string) => (flatConditions ? region : byData('data-irb-rule', id));

  function partButton({ kind, ruleId, id }: Part): HTMLElement | null {
    const parts = ruleElement(ruleId)?.querySelectorAll<HTMLElement>(`[data-irb-kind="${kind}"]`);
    return [...(parts ?? [])].find((part) => part.dataset['irbPart'] === id) ?? null;
  }

  /** The rule's own buttons. A narrow card shows its menu in place of the pencil. */
  function ruleButtons(ruleId: string): FocusCandidates {
    const element = ruleElement(ruleId);
    return ['[data-irb-rule-edit]', '[data-irb-rule-menu]'].map((selector) =>
      element?.querySelector<HTMLElement>(selector),
    );
  }

  // ---------------------------------------------------------------------------
  // Moving a rule without a drag
  // ---------------------------------------------------------------------------

  let moving = $state<string | null>(null);
  let moveAnchor = $state.raw<HTMLElement | null>(null);
  const movingIndex = $derived(renderedRules.findIndex((rule) => rule.id === moving));

  /** A press on the grip that never became a drag opens Move up and Move down. */
  function pressWithoutDragging(ruleId: string): Attachment<HTMLElement> {
    return (grip) => {
      let start: { x: number; y: number } | null = null;
      const press = (event: PointerEvent) => {
        start = { x: event.clientX, y: event.clientY };
      };
      const release = (event: MouseEvent) => {
        const still =
          start !== null && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4;
        start = null;
        if (!still) return;
        moveAnchor = grip.querySelector('button');
        moving = moving === ruleId ? null : ruleId;
      };
      grip.addEventListener('pointerdown', press);
      grip.addEventListener('click', release);
      return () => {
        grip.removeEventListener('pointerdown', press);
        grip.removeEventListener('click', release);
      };
    };
  }

  function moveWithButton(direction: -1 | 1): void {
    const ruleId = moving;
    if (ruleId === null) return;
    moving = null;
    handleMoveRule(ruleId, movingIndexOf(ruleId), direction);
  }

  function movingIndexOf(ruleId: string): number {
    return renderedRules.findIndex((rule) => rule.id === ruleId);
  }
</script>

{#snippet conditionWords(ruleId: string, condition: InvocationRuleCondition)}
  {const value = $derived(conditionValueLabel(condition))}
  <span
    class={classNames(
      'cinder-invocation-rule-builder__field',
      fieldIsCode(condition.field) && 'cinder-invocation-rule-builder__code',
    )}>{fieldLabel(condition.field) || 'Field'}</span
  >
  <span class="cinder-invocation-rule-builder__test">{operatorLabel(condition.operator)}</span>
  {#if value !== ''}
    <span
      class={classNames(
        'cinder-invocation-rule-builder__value',
        valueIsCode(condition) && 'cinder-invocation-rule-builder__code',
      )}>{value}</span
    >
  {:else if conditionsOnly || samePart(untouched, { kind: 'condition', ruleId, id: condition.id })}
    <!-- A named test such as "failed" can stand without a value, so only a new one is unfinished. -->
    <span class="cinder-invocation-rule-builder__test" data-irb-unfinished aria-hidden="true"
      >…</span
    >
    <span class="cinder-sr-only">no value yet</span>
  {/if}
{/snippet}

{#snippet part(kind: PartKind, ruleId: string, id: string, words: Snippet)}
  {const open = $derived(editorOpen && samePart(editing, { kind, ruleId, id }))}
  <button
    type="button"
    class="cinder-invocation-rule-builder__part"
    data-irb-part={id}
    data-irb-kind={kind}
    data-irb-open={open ? '' : undefined}
    aria-haspopup="dialog"
    aria-expanded={open}
    onclick={(event) => togglePart({ kind, ruleId, id }, event.currentTarget)}
  >
    {@render words()}
  </button>
{/snippet}

{#snippet addButton(rule: InvocationRule, kind: PartKind)}
  {const words = $derived(kind === 'condition' ? addConditionLabel : addActionLabel)}
  {const empty = $derived(
    kind === 'condition' ? rule.conditions.length === 0 : rule.actions.length === 0,
  )}
  {const name = $derived(flatConditions ? words : `${words} to ${rule.label}`)}
  {#if empty}
    <Button
      variant="secondary"
      aria-label={name}
      data-irb-add={kind}
      onclick={() => addPart(rule, kind)}
    >
      {#snippet leadingIcon()}<Plus aria-hidden="true" />{/snippet}
      {words}
    </Button>
  {:else}
    <Button
      iconOnly
      variant="ghost"
      aria-label={name}
      title={words}
      data-irb-add={kind}
      onclick={() => addPart(rule, kind)}
    >
      <Plus aria-hidden="true" />
    </Button>
  {/if}
{/snippet}

{#snippet clause(rule: InvocationRule, kind: PartKind)}
  {const items = $derived(kind === 'condition' ? rule.conditions : rule.actions)}
  {const keyword = $derived(
    kind === 'action' ? 'Run' : effectiveReadonly && items.length === 0 ? noConditionsWord : 'When',
  )}
  {const listLabel = $derived(
    flatConditions
      ? 'Conditions'
      : `${kind === 'condition' ? 'Conditions' : 'Actions'} for ${rule.label}`,
  )}
  <div class="cinder-invocation-rule-builder__clause" data-irb-clause={kind}>
    {#if !flatConditions}
      <span class="cinder-invocation-rule-builder__keyword">{keyword}</span>
    {/if}
    {#if items.length > 0}
      <ul class="cinder-invocation-rule-builder__parts" role="list" aria-label={listLabel}>
        {#each items as item, index (item.id)}
          <li class="cinder-invocation-rule-builder__item" role="listitem">
            {#if index > 0}
              {' '}
              <span class="cinder-invocation-rule-builder__joiner">and</span>
            {/if}
            <span class="cinder-invocation-rule-builder__item-body">
              {#snippet words()}
                {#if 'target' in item}
                  <span class="cinder-invocation-rule-builder__value"
                    >{actionTargetLabel(item.target)}</span
                  >
                {:else}
                  {@render conditionWords(rule.id, item)}
                {/if}
              {/snippet}
              {#if effectiveReadonly || (!flatConditions && editingRuleId !== rule.id)}
                <span class="cinder-invocation-rule-builder__words">{@render words()}</span>
              {:else}
                {@render part(kind, rule.id, item.id, words)}
                <!-- The + shares the last part's box, so it never wraps onto a line of its own. -->
                {#if index === items.length - 1}
                  {@render addButton(rule, kind)}
                {/if}
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    {:else if !effectiveReadonly && (flatConditions || editingRuleId === rule.id)}
      <div class="cinder-invocation-rule-builder__empty">
        {@render addButton(rule, kind)}
        {#if kind === 'condition' && !flatConditions}
          <span class="cinder-invocation-rule-builder__note">
            {conditionsOnly
              ? 'Without one, this rule matches everything.'
              : 'Without one, this rule always runs.'}
          </span>
        {/if}
      </div>
    {:else if kind === 'action' || flatConditions || !effectiveReadonly}
      <span class="cinder-invocation-rule-builder__note">
        {kind === 'action' ? 'Nothing' : 'No conditions'}
      </span>
    {/if}
  </div>
{/snippet}

{#snippet ruleCard(rule: InvocationRule, ruleIndex: number, handleButton?: Snippet)}
  {const renaming = $derived(renamingRuleId === rule.id)}
  <div
    class="cinder-invocation-rule-builder__rule"
    data-irb-rule={rule.id}
    data-irb-editing={editingRuleId === rule.id ? '' : undefined}
  >
    <div class="cinder-invocation-rule-builder__rule-header">
      {#if renaming}
        <!-- A one-row textarea that grows with the name, so a long name wraps and is read whole.
             Enter commits, so the name stays one line of text. -->
        <textarea
          class="cinder-invocation-rule-builder__rule-name-input"
          rows="1"
          value={ruleLabelDraft(rule)}
          aria-label={`Rule name for ${rule.label}`}
          {@attach focusAndSelect}
          oninput={(event) =>
            (ruleLabelDrafts = {
              ...ruleLabelDrafts,
              [rule.id]: {
                baseLabel: rule.label,
                value: event.currentTarget.value.replace(/\s*\n\s*/g, ' '),
              },
            })}
          onblur={(event) => {
            if (renamingRuleId === rule.id) finishRename(rule, event.currentTarget.value, false);
          }}
          onkeydown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              finishRename(rule, event.currentTarget.value, true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              finishRename(rule, rule.label, true);
            }
          }}></textarea>
      {:else}
        <svelte:element
          this={headingVisible ? 'h4' : 'h3'}
          class="cinder-invocation-rule-builder__rule-name">{rule.label}</svelte:element
        >
      {/if}
      {#if !effectiveReadonly}
        <Button
          variant="ghost"
          data-irb-rule-edit
          aria-label={`${editingRuleId === rule.id ? 'Close editor for' : 'Edit'} ${rule.label}`}
          aria-expanded={editingRuleId === rule.id}
          onclick={() => {
            if (editingRuleId === rule.id) closeRuleEditor(rule.id);
            else {
              if (editingRuleId !== null) closeRuleEditor(editingRuleId, false);
              editingRuleId = rule.id;
            }
          }}>{editingRuleId === rule.id ? 'Done' : 'Edit'}</Button
        >
        <div class="cinder-invocation-rule-builder__rule-menu">
          <Dropdown id={`${baseId}-menu-${ruleIndex}`} placement="bottom-end">
            <DropdownTrigger
              iconOnly
              caretVisible={false}
              variant="ghost"
              title="Rename, move or remove"
              data-irb-rule-menu
            >
              <span class="cinder-sr-only">Change {rule.label}</span>
              <Ellipsis size={16} aria-hidden="true" />
            </DropdownTrigger>
            <DropdownMenu>
              <DropdownLabel>{rule.label}</DropdownLabel>
              <DropdownItem onclick={() => renameAfterMenu(rule.id)}>
                <Pencil size={16} aria-hidden="true" />Rename
              </DropdownItem>
              {#if renderedRules.length > 1}
                <DropdownItem
                  disabled={ruleIndex === 0}
                  onclick={() => handleMoveRule(rule.id, ruleIndex, -1)}
                >
                  <ArrowUp size={16} aria-hidden="true" />Move up
                </DropdownItem>
                <DropdownItem
                  disabled={ruleIndex === renderedRules.length - 1}
                  onclick={() => handleMoveRule(rule.id, ruleIndex, 1)}
                >
                  <ArrowDown size={16} aria-hidden="true" />Move down
                </DropdownItem>
              {/if}
              <DropdownItem variant="danger" onclick={() => handleRemoveRule(rule, ruleIndex)}>
                <Trash size={16} aria-hidden="true" />Remove
              </DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </div>
        {#if handleButton}
          <span
            class="cinder-invocation-rule-builder__grip"
            {@attach pressWithoutDragging(rule.id)}
          >
            {@render handleButton()}
          </span>
        {/if}
      {/if}
    </div>
    {@render clause(rule, 'condition')}
    {#if mode === 'full'}
      {@render clause(rule, 'action')}
    {/if}
  </div>
{/snippet}

<section
  {...rest}
  bind:this={region}
  class={classNames('cinder-invocation-rule-builder', className)}
  aria-label={sectionAriaLabel}
  aria-labelledby={ariaLabelledby}
  data-irb-flat={flatConditions || undefined}
>
  {#if flatConditions}
    <h3 class="cinder-sr-only">Conditions</h3>
    {#each renderedRules as rule (rule.id)}
      {@render clause(rule, 'condition')}
    {/each}
  {:else}
    {#if headingVisible || !effectiveReadonly}
      <div class="cinder-invocation-rule-builder__header">
        {#if headingVisible}
          <h3 class="cinder-invocation-rule-builder__heading">{label}</h3>
        {/if}
        {#if !effectiveReadonly}
          <Button variant="secondary" data-irb-add-rule onclick={handleAddRule}>
            {#snippet leadingIcon()}<Plus aria-hidden="true" />{/snippet}
            {addRuleLabel}
          </Button>
        {/if}
      </div>
    {/if}
    {#if effectiveReadonly}
      {#each renderedRules as rule, ruleIndex (rule.id)}
        {@render ruleCard(rule, ruleIndex)}
      {:else}
        <p class="cinder-invocation-rule-builder__note">No rules configured.</p>
      {/each}
    {:else if renderedRules.length > 0}
      <SortableList
        items={renderedRules}
        getKey={(rule) => rule.id}
        getItemLabel={(rule) => rule.label}
        formatHandleLabel={(ruleLabel) => `Move ${ruleLabel}`}
        handlePlacement="content"
        reorderMode={renderedRules.length > 1 ? 'handle' : 'buttons'}
        onReorder={(nextRules, { itemKey, fromIndex, toIndex }) =>
          emitChange(nextRules, {
            type: 'move-rule',
            ruleId: String(itemKey),
            fromIndex,
            toIndex,
          })}
        label="Rules"
        class="cinder-invocation-rule-builder__rules"
      >
        {#snippet children(rule, context)}
          {@render ruleCard(rule, renderedRules.indexOf(rule), context.handleButton)}
        {/snippet}
      </SortableList>
    {/if}
  {/if}
</section>

{#if !effectiveReadonly}
  <Popover
    id={`${baseId}-editor`}
    open={editorOpen}
    onOpenChange={(open) => {
      if (!open) dismissEditor();
    }}
    triggerRef={editorAnchor}
    label={editorTitle}
    wireTriggerAria={false}
    closeButtonVisible={false}
    initialFocus={editorFocus}
    outsideClickIgnoreRefs={[() => document.getElementById(`${baseId}-editor-field-panel`)]}
    class="cinder-invocation-rule-builder__editor-panel"
    onExitComplete={settleFocus}
  >
    {#key editing}
      <div class="cinder-invocation-rule-builder__editor">
        {#if editing?.kind === 'action' && editedAction}
          <Select
            id={`${baseId}-editor-action`}
            label="Run"
            options={resolvedActionOptions}
            value={editedAction.target}
            onchange={(event) => {
              const part = touch();
              if (part) handleUpdateAction(part.ruleId, part.id, event.currentTarget.value);
            }}
          />
        {:else if editedCondition}
          {const type = $derived(conditionsOnly ? fieldValueType(editedCondition.field) : 'string')}
          <div class="cinder-invocation-rule-builder__editor-row">
            {#if conditionsOnly}
              <Combobox
                id={`${baseId}-editor-field`}
                label="Field"
                value={editedCondition.field}
                options={fieldOptions}
                customValueAllowed
                filter={fieldMatches}
                onValueChange={(value) => updateEdited('field', value)}
              />
            {:else}
              <Select
                id={`${baseId}-editor-field`}
                label="Field"
                options={fieldOptions}
                value={editedCondition.field}
                onchange={(event) => updateEdited('field', event.currentTarget.value)}
              />
            {/if}
            {#if type === 'boolean'}
              <!-- A yes-or-no value has one comparison, so there is no test to choose. -->
              <SegmentedControl
                id={`${baseId}-editor-value`}
                label="Value"
                fullWidth
                value={editedCondition.value === 'true' ? 'true' : 'false'}
                onValueChange={(value) => updateEdited('value', value)}
              >
                <Segment value="true">Yes</Segment>
                <Segment value="false">No</Segment>
              </SegmentedControl>
            {:else}
              <Select
                id={`${baseId}-editor-test`}
                label="Test"
                options={resolvedOperatorOptions}
                value={displayOperator(editedCondition.operator)}
                onchange={(event) => updateEdited('operator', event.currentTarget.value)}
              />
            {/if}
          </div>
          {#if type === 'enum'}
            {const choices = $derived(fieldEnumOptions(editedCondition.field))}
            <Select
              id={`${baseId}-editor-value`}
              label="Value"
              options={choices}
              {...choices.some((option) => option.value === editedCondition.value)
                ? { value: editedCondition.value }
                : {}}
              onchange={(event) => updateEdited('value', event.currentTarget.value)}
            />
          {:else if type === 'number'}
            <NumberInput
              id={`${baseId}-editor-value`}
              label="Value"
              commitWhileTyping
              format={{ maximumFractionDigits: 20 }}
              value={numberFrom(editedCondition.value)}
              onValueChange={(value) => updateEdited('value', value === null ? '' : String(value))}
              inputAttachment={closeOnEnter}
            />
          {:else if type !== 'boolean'}
            <Input
              id={`${baseId}-editor-value`}
              label="Value"
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              value={editedCondition.value}
              oninput={(event) => updateEdited('value', event.currentTarget.value)}
              inputAttachment={closeOnEnter}
            />
          {/if}
        {/if}
        <div class="cinder-invocation-rule-builder__editor-actions">
          <Button
            variant="secondary"
            class="cinder-invocation-rule-builder__remove"
            onclick={() => removeEdited()}
          >
            {#snippet leadingIcon()}<Trash aria-hidden="true" />{/snippet}
            Remove
          </Button>
          <Button variant="primary" onclick={() => (editorOpen = false)}>Done</Button>
        </div>
      </div>
    {/key}
  </Popover>

  <Popover
    id={`${baseId}-move`}
    open={moving !== null}
    onOpenChange={(open) => {
      if (!open) moving = null;
    }}
    triggerRef={moveAnchor}
    label="Move this rule"
    role="group"
    placement="bottom-end"
    wireTriggerAria={false}
    sheetBelow={false}
    class="cinder-invocation-rule-builder__move-panel"
  >
    <Button variant="ghost" disabled={movingIndex <= 0} onclick={() => moveWithButton(-1)}>
      {#snippet leadingIcon()}<ArrowUp aria-hidden="true" />{/snippet}
      Move up
    </Button>
    <Button
      variant="ghost"
      disabled={movingIndex < 0 || movingIndex === renderedRules.length - 1}
      onclick={() => moveWithButton(1)}
    >
      {#snippet leadingIcon()}<ArrowDown aria-hidden="true" />{/snippet}
      Move down
    </Button>
  </Popover>

  <ConfirmDialog
    open={removingRule !== null}
    onOpenChange={(open) => {
      if (!open) removingRule = null;
    }}
    title={`Remove “${removingName}”?`}
    description={conditionsOnly
      ? 'Its conditions go with it.'
      : 'Its conditions and actions go with it.'}
    confirmLabel="Remove rule"
    destructive
    onConfirm={confirmRemoveRule}
    onExitComplete={settleFocus}
  />
{/if}

<!-- Live region stays in DOM always; content toggled so screen readers re-announce. -->
<div
  role="status"
  aria-live="polite"
  aria-atomic="true"
  class="cinder-invocation-rule-builder__announcer"
>
  {announcement}
</div>
