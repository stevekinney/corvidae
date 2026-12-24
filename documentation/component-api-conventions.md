# Component API conventions

Cinder's components share one public vocabulary, so a reader who knows one component can guess the next. `packages/component-tooling/scripts/check-prop-conventions.ts` enforces the rules a program can check, and the `lint` of each Cinder family, Chat and Editor runs it. Terminal's `lint` does not. The rest is the standard for review.

## Admitting a component

A new public component requires behavior, state, or accessibility semantics its parts do not already provide. Variations in layout or presentation become props, variants, or documented example presets on the component they wrap. `check:css-duplication` flags a component whose stylesheet closely repeats another's, which usually means it is one of those variations.

## Callback names

A callback is named by what it tells the parent.

| The callback reports | Name | Example |
| --- | --- | --- |
| A native DOM event, passed straight through | the event's own name | `onclick`, `onkeydown`, `onload` |
| That the component changed a bindable prop | `on<Prop>Change` | `open` and `onOpenChange` |
| A proposed change, which the parent can replace or refuse | `on<Prop>ChangeRequest` | `onCheckedChangeRequest` |
| That the person closed it, by Escape, a press outside, a button, or scrolling away from it | `onDismiss` | `Modal`, `SelectionPopover` |
| That it closed, for any reason | `onClose` | `ToolCallPanel` |
| That the person abandoned a pending action | `onCancel` | `ConfirmDialog` |
| That the closing animation finished | `onExitComplete` | `Drawer` |
| Anything else the person did | `on<Verb>` | `onRetry`, `onReload`, `onFilesAccepted` |

### Lowercase or camelCase

The name decides, not the argument. A handler is lowercase only when it is the DOM's own event under the DOM's own name, passed straight through, which is how Svelte 5 spells it on an element. Everything the component invents is camelCase, even when it hands over a DOM event: there is no `composerkeydown` event, so Chat has `onComposerKeyDown`.

The checker holds both halves. A lowercase `on*` prop must name a DOM event and take an `Event` first. A camelCase one that only passes on the event it is named after, as `onLoad` would for `load`, must be lowercase. A callback that shares a word with a DOM event but means something else stays camelCase: `onSelect` on a menu item, or `onSubmit` on `Form`, which waits for a promise.

### Request

`Request` marks a callback whose return value matters: it returns the value to use instead, or the current value to refuse the change. A callback that returns nothing is not a request, whatever it asks the parent to do, so it is `onReload` and not `onReloadRequest`. The checker rejects an `on*Request` that returns nothing.

## Bindable values

Bind a prop when the component changes it itself. Do not expose `defaultValue`: use `value = $bindable(fallback)`. If a native form reset needs a target, capture the mount-time value with `untrack(() => value)` and keep that variable private.

Give a new bindable prop that holds open state, a selection or a value an `on<Prop>Change` callback, for a parent that wants to hear about a change without binding. Some older props, such as DataTable's `sort` and Drawer's `detent`, do not have one yet. The callback follows five rules:

- It runs when the component changes the prop, once per change, with the value the component chose. A parent whose own setter ignores that value still hears it.
- It does not run when the parent writes the prop. The parent already knows.
- It does not run when the value stays the same, or when a request callback refused the change.
- It does not run on a native form reset, which sends no `change` event either.
- It runs after the prop is written and before the callback that says why, so `onOpenChange(false)` comes before `onDismiss`.

Write the prop on its own line before the callback. `onOpenChange?.(close())` never closes anything when there is no callback, because an optional call skips its arguments.

A new component joins the table in `components/examples/src/change-callbacks.test.ts`, which checks these rules for every component in it.

## Strings and snippets

- Use strings for plain labels and values whose element the component owns.
- Use a named `Snippet` prop for a structural region such as `actions`, `breadcrumbs`, `header`, or `footer`. Region names describe placement and purpose, so do not collapse several regions into `children`.
- When a region is mostly text but supports rich phrasing, accept `string | Snippet` under its semantic name. The component still owns the heading, paragraph, or label element, and the snippet must respect what that element may contain.
- Reserve `children` for a component with exactly one obvious content region. If consumers have to rebuild the component's layout inside `children`, the component needs named regions instead.

## Boolean props

Boolean prop names describe a state or a capability. Do not use a `show`, `hide`, `allow`, `use`, `disable`, or `disallow` prefix. Prefer names such as `languageLabelVisible`, `searchVisible`, `customValueAllowed`, and `nativeShareEnabled`.

## Shared vocabulary

Use one name for one concept:

- `filter`, not `filterItem`
- `fieldClassName`, not `fieldClass`
- `textInputValue`, not `inputValue`
- `as`, not `component`, for the element to render
- `onEndReached`, not `onReachEnd`
- `onFilesAccepted`, not `onFiles`

The checker also treats the same words in another order as the same concept. Once `onValueChange` exists, `onChangeValue` is rejected without being listed anywhere. Add a redirect to `bannedNames` only when the words themselves differ.

An `as` prop uses the narrowed tag-name union from `components/foundation/src/utilities/html-element-types.ts`.

## Full words

Do not abbreviate public prop or component names:

- `mono` and `monochrome` are `monospace`, because they name a typeface and not a color
- `colSpan` is `columnSpan`
- `lockScroll` is `scrollLocked`
- `Stat` and `StatGroup` are `Statistic` and `StatisticGroup`

## `*Group` versus plural component names

A `*Group` component, such as `AvatarGroup`, `ButtonGroup`, or `RadioGroup`, is a curated collection of its matching singular component. What grouping means, such as a shared accessible label, fieldset semantics, or a layout, varies by family. The name promises only the collection.

A bare plural is legal only as the name of a kind of thing, and never for a collection of an existing singular component. The checker compares each new component directory with the singular names that already exist, including those that exist only inside a compound component, such as `RadioGroup.Option`. `tabs` came before this rule and is the one listed exception.

## Icons

Use the shared Lucide icons for interactive controls. A disclosure that shows an indicator uses a rotating chevron, and a nested submenu uses a chevron that follows the reading direction. Moving things between two lists uses single or double chevrons. Do not use `+`, `-`, `<`, or `>` characters in their place.

## Surfaces and controls

Form controls sit on `--cinder-surface-raised` in both themes. `--cinder-surface` is a page or panel surface and is never an input's fill. Use `--cinder-border-muted` for dividers inside a component, and keep `--cinder-border` for its outer edge.
