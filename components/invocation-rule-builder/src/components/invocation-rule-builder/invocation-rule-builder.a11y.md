# InvocationRuleBuilder accessibility

## Pattern

No single ARIA Authoring Practices pattern covers a rule builder. The component is a labeled region of lists. Edit reveals one rule's condition and action buttons, each opening a non-modal dialog (a `Popover`) holding labeled form controls, or a modal sheet on a phone. Rules are a `SortableList`.

## Roles names states

The root is a `<section>` named by `label`, or by the consumer's `aria-label` or `aria-labelledby`, and "Invocation rules" when none is given. A `label` is also shown as an `<h3>`, with each rule's name as an `<h4>`.

- **Condition and action buttons**: named by their words, with `aria-haspopup="dialog"` and `aria-expanded`. A condition with no value reads "no value yet" in the modes with a fixed operator set.
- **Conditions and actions**: each is a list named "Conditions for {rule}" or "Actions for {rule}". A flat list is named "Conditions".
- **Add buttons**: "Add condition to {rule}" and "Add action to {rule}". A flat list says "Add condition".
- **Rule buttons**: "Edit {rule}" reveals the editing controls. "Change {rule}" opens a menu, headed by the rule's name, with Rename, Move up, Move down and Remove. The grip is named "Move {rule}".
- **Editor fields**: "Field", "Test" and "Value" for a condition and "Run" for an action, as visible labels.

A `role="status"` live region announces what was added, removed or moved, and stays in the document. Icons are `aria-hidden="true"`, because each button has a name.

### Conditions-only modes

No action control is rendered. The field is a combobox that takes any key, committed on Enter or on leaving it. The value control follows the field's `type`: a number input, Yes and No as a radio group, a select, or a text input. A yes-or-no field has no Test, since its only comparison is "is".

## Keyboard

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move between the controls in document order. |
| Enter or Space on Edit or Done | Open or close a rule's editing controls. Closing returns focus to Edit. |
| Enter or Space on a condition or an action | Open or close its editor. |
| Escape in an editor | Close it and return focus to its button. An open option list closes first. A condition or an action that was just added and not changed is removed. |
| Enter in the rule's name | Keep the new name. |
| Escape in the rule's name | Keep the old name. |
| Space on the grip | Lift the rule. Arrow keys then move it, Space drops it and Escape cancels. |

Focus after a removal goes to the condition or action before the removed one, then to the next, then to the add button.

## Mouse / pointer

A rule can be dragged by its grip. Pressing the grip without dragging opens Move up and Move down, the single-pointer alternative (WCAG 2.5.7). Every control is at least 44px on a touch screen.

## Hard scope caps

- **Boolean grouping and OR logic are out of scope.** Conditions within a rule are an implicit AND.
- **No autofocus on mount.** Focus moves only after the person adds, opens, renames or removes something.
- **No inline validation.** Cinder sets no error state. Consumers render their own messages.
- **Readonly mode has no controls.** The rule is plain text.
