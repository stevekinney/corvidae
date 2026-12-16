# Interface rule overrides

Overrides to Loupe's interface rules for this repository, as its `ui-rules` skill allows: taste values and accepted debt, each with its reason. Accessibility floors are not overridden here.

## Values

- UI-024, type hierarchy: at most 11 distinct font-size and font-weight pairs on a page, not 6. Cinder's type scale (its text sizes in regular, medium and semibold, plus heading sizes) is the design system's scale, and the card says to tune the budget to it. 11 is the most measured on any page: the playground's home and the theme builder.

## Accepted debt

- UI-125, form field text under 16px, for fine pointers only: Cinder's fields keep their 13px desktop density, and a coarse pointer gets a 16px floor (`--_cinder-field-text-floor` in Cinder's foundation styles), which is where iOS zooms a focused field. Loupe measures in a browser with no touch emulation, so it reports the desktop size. Reviewed when Loupe can measure under a coarse pointer, or if the floor is removed.

## Probe false positives

Not debt: findings where the probe measures something that isn't content. Each is scoped to one selector, so any other hit on the same rule still fails.

- UI-002, scroll width at 200% text, from `.cinder-copy-button[data-cinder-icon-only]::before` only (the coordinator's call for the theme builder polish, not an owner decision). That pseudo-element is the icon-only CopyButton's invisible pointer target: it reaches past the button's one-em paint box to make a 24px target for a mouse and a 44px one for touch, without taking layout space. Chromium counts a pseudo-element's reach in the button's scroll width, so the probe reads overflow, but the target holds no words and nothing visible is lost at 200%. Any other UI-002 hit on CopyButton (its label face, its value, or the icon-only face without this pseudo-element) is a real finding. Reviewed when Loupe stops counting a pseudo-element's scroll width as content, or if this selector changes.
