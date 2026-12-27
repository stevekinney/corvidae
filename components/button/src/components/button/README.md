# Button

A clickable button or anchor with built-in loading state, icon slots, and a discriminated prop union that forces consumers to provide an accessible name at compile time.

## Usage

```svelte
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
</script>

<Button variant="primary" size="md" label="Save" />
```

When `href` is set, the component renders as `<a>`; otherwise it renders as `<button>`. Setting `loading` swaps in a spinner, blocks the consumer's `onclick` and a form's submit, and forces `aria-busy`. A loading button is busy, not unavailable, so it carries no `aria-disabled` and a form's submit button needs no reason beside it. A loading link loses its `href` and its tab stop, and does carry `aria-disabled`. While loading the cursor is `progress` and the button keeps full strength; a page that dims it sets `--cinder-button-loading-opacity` (for example `0.75`) on it. The width is held when the label stays or gets shorter; a longer label that arrives with `loading` ("Create", "Creating…") lets the width go so it never spills over the border.

## Sizes

`md` is the default and the size for inline actions: the buttons in a row, a card, a dialog footer, or a toolbar. Use `sm` or `xs` where space is tight. Reserve `lg` for a page-level primary action, such as the one call to action that a page is organized around. A screen with several `lg` buttons has no primary action.

Set `touchFace` when the button itself should fill the 44px touch target. On coarse pointers this gives the face a 44px minimum height and width, so a small icon-only button draws as a 44px square. Set `touchFace="always"` to use the full face with both fine and coarse pointers. Compact header actions keep their usual size.

Set `--cinder-button-height-xs`, `-sm`, `-md` or `-lg` to change a size's height; it holds with a mouse and with touch, and `touchFace` draws the taller of it and 44px. With none set, a button on a coarse pointer is 24, 28, 32 or 40px tall (24, 32, 40 or 48px comfortable) with a 44px hit area. Raising `--cinder-control-height-*` alone does not change it there; a stylesheet that declares the Button tokens themselves, as an exported theme does, sets its heights with a finger as with a mouse. Compact header actions and `link` ignore it.

## Filled by default

A Button is a pill, and with no `variant` it draws the filled `soft` face: a tinted fill with no outline, so a row of actions reads as filled controls rather than a row of boxes. `primary` is unchanged and marks the one action a region is organized around. Ask for `secondary` by name only where an outlined face is the point, such as a field's colour well.

Keep one labelled primary in a group of actions. The secondary options are icon-only Buttons (`iconOnly`) with an accessible name (`aria-label` or `label`) and a `Tooltip` that shows the same words, so the row is one labelled action and a few glyphs.

## Content

A label is a short verb phrase, about four words: "Save draft", "Run now", "Add a memory". It names the action, not what the action will produce. A proposal, a preview or a sentence the person should read before acting belongs beside the button, in the row or card it acts on, with the button keeping a short verb ("Apply", "Use this").

A button is never wider than its container. A label too long for the room wraps onto a second line, so the button grows taller and every word stays visible: nothing is cut to an ellipsis and nothing hides behind a hover title, at any text size. The same holds for words you pass as children. A long label is still a content defect, because a two-line button is harder to scan than a short verb, so keep labels short and put a proposal beside the button. While a button is `loading` it keeps its words on one line inside the pinned width.

## Shortcut hint

`shortcut` takes a key (`"N"`) or an array of keys (`['Ctrl', 'K']`) and renders a ShortcutHint after the label. The hint is decorative and `aria-hidden`, so the button's accessible name stays its label, and it only displays the shortcut; registering the key is the application's job. Each key is a quiet chip, on every variant, so it reads as a key to press and not as part of the label: a 14% wash of the button's own text color behind the key, a small radius, tight padding and no border, a step smaller than the label and a clear gap after it. The key's glyphs keep the button's text color at full strength, and the chip never makes the button taller at any size; under forced colors each key gets a 1px edge instead of the wash. It is hidden on touch devices (`pointer: coarse` or `hover: none`), which have no keyboard to press it with. A `Kbd` or `ShortcutHint` you nest in a button by hand gets the same treatment, so do not restyle it per page.

## Disabled

A disabled button looks the same in every variant: a neutral surface (or none, for `ghost` and `ghost-danger`), `--cinder-text-disabled` text, and never an opacity fade (a fade would drop the label under 4.5:1). It never keeps its tone while disabled, so a disabled `danger` or `ghost-danger` button does not read as a faded red button. A primary button also never takes a tone from its container: inside a danger `Card` it is still the primary button.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-button`. |
| `flush` | `boolean` | no | `false` | A quiet button that starts a line under text: it is pulled back by its inline padding and its 1px transparent border, so its words start on the text edge above it, and only its hover tint and ring reach past. It has no effect unless the variant is `ghost`, `ghost-accent` or `ghost-danger` with a label. Set it on the button that starts its line, never on one after another control. |
| `fullWidth` | `boolean` | no | `false` | Expand to container width. |
| `href` | `string` | no | — | Render as an anchor `<a>` element with this href. |
| `iconOnly` | `boolean` | no | `false` | Render the button with only an icon. Requires an accessible name source. |
| `label` | `string` | no | — | Visible text label. Must be non-empty if provided. |
| `loading` | `boolean` | no | `false` | Show a spinner and ignore presses (`aria-busy`, still focusable) while work is in flight; the label stays and the width holds. |
| `loadingStatus` | `string` | no | — | Text a polite, visually hidden status announces while `loading`, rendered beside the button. |
| `loadingWidth` | `"hold"` \| `"grow"` | no | `"hold"` | What the width does while `loading`: `hold` (default) keeps the resting width, `grow` takes the spinner at the normal padding. |
| `mutating` | `boolean` | no | `false` | Marks a button that changes something. Inside a stale `<StaleRegion>` it goes inert (`aria-disabled`, still focusable) and is described by the region's reason. |
| `quiet` | `boolean` | no | `false` | Rests as the bare glyph: drops the resting fill and rule an icon-only `ghost` button otherwise paints, for a toolbar such as the shell's top bar. Hover, pressed and focus still paint. It has no effect unless the button is `iconOnly` with `variant="ghost"`. |
| `shortcut` | `string` \| `string`[] | no | — | Keyboard shortcut hint rendered after the label, `aria-hidden`; a key or an array of keys. |
| `size` | `"xs"` \| `"sm"` \| `"md"` \| `"lg"` | no | `"md"` | Size of the button. `lg` is for page-level primary actions only; inline actions use `md`. |
| `touchFace` | `false` \| `true` \| `"always"` | no | `false` | Draw the button face at least 44px tall and wide. Use `true` on coarse pointers or `'always'` for all pointers. Compact buttons ignore it. |
| `variant` | `"primary"` \| `"secondary"` \| `"soft"` \| `"danger"` \| `"soft-danger"` \| `"ghost"` \| `"ghost-danger"` \| `"ghost-accent"` \| `"link"` | no | `"soft"` | Visual style. |
| `children` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `leadingIcon` | `(opaque)` | no | — | DECORATIVE icon rendered before the label/children. Always wrapped in aria-hidden. If the icon conveys meaning, supply accessible text via `label`/`aria-label` instead. The button sizes an SVG icon at 1em of its text, so it follows `size`; pass no size. Not expressible in JSON Schema; see the component types for the signature. |
| `trailingIcon` | `(opaque)` | no | — | DECORATIVE icon rendered after the label/children. Always wrapped in aria-hidden. Same accessible-name guidance as `leadingIcon`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

### Current and toggle buttons

Pass `aria-current="true"` to mark the current item in a set, such as the review already open. The `secondary`, `soft`, `ghost`, and `ghost-accent` variants keep a quiet selected tint on hover. The `soft-danger` and `ghost-danger` variants keep their danger tint. If both attributes are true, the pressed face takes precedence.

Pass `aria-pressed="true"` or `"false"` to make a button a toggle. A pressed button takes the filled accent face (every variant except `primary` and `danger`, which are already filled); see `button.a11y.md`. This applies to every `Button` that carries `aria-pressed="true"`, including a consumer's own: for example, `kanban-board.svelte` sets it on a column's drag handle while that column is lifted, so a lifted column's handle now takes the filled face. No committed Cinder baseline shows a pressed `Button` at rest besides the new `button/*-pressed` images, which the baseline refresh confirmed.

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-button-background`
- `--cinder-button-border`
- `--cinder-button-font-size-lg`
- `--cinder-button-font-size-md`
- `--cinder-button-font-size-sm`
- `--cinder-button-font-size-xs`
- `--cinder-button-foreground`
- `--cinder-button-height-lg`
- `--cinder-button-height-md`
- `--cinder-button-height-sm`
- `--cinder-button-height-xs`
- `--cinder-button-padding-x-lg`
- `--cinder-button-padding-x-md`
- `--cinder-button-padding-x-sm`
- `--cinder-button-padding-x-xs`
- `--cinder-button-padding-y-lg`
- `--cinder-button-padding-y-md`
- `--cinder-button-padding-y-sm`
- `--cinder-button-padding-y-xs`
- `--cinder-button-radius`
- `--cinder-button-radius-lg`
- `--cinder-button-radius-md`
- `--cinder-button-radius-sm`
- `--cinder-button-radius-xs`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
