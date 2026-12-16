# Interface rule overrides

Overrides to Loupe's interface rules for this repository, as its `ui-rules` skill allows: taste values and accepted debt, each with its reason. Accessibility floors are not overridden here.

## Values

- UI-024, type hierarchy: at most 11 distinct font-size and font-weight pairs on a page, not 6. Cinder's type scale (its text sizes in regular, medium and semibold, plus heading sizes) is the design system's scale, and the card says to tune the budget to it. 11 is the most measured on any page: the playground's home and the theme builder.

## Accepted debt

- UI-125, form field text under 16px, for fine pointers only: Cinder's fields keep their 13px desktop density, and a coarse pointer gets a 16px floor (`--_cinder-field-text-floor` in Cinder's foundation styles), which is where iOS zooms a focused field. Loupe measures in a browser with no touch emulation, so it reports the desktop size. Reviewed when Loupe can measure under a coarse pointer, or if the floor is removed.
- UI-002, scroll width at 200% text, for Cinder's icon-only CopyButton only: its paint box is one em so the glyph sits in the line of the value it copies, and a mouse still gets a 24px target through a box that reaches past it without taking layout space. Chromium counts that reach in the button's scroll width, so the probe reads overflow, but the button holds no words and nothing visible runs out. Reviewed if CopyButton's icon face changes size or Loupe stops counting hit areas as content.
