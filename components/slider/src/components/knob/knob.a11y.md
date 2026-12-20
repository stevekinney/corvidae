# Knob accessibility

## Semantics and focus

The dial uses `role="slider"`, a required label, numeric bounds, current value and formatted value text. Pointer input focuses the dial. Disabled controls are removed from tab order. Focus remains on the dial when an edit or assignment callback is requested; the consumer owns any resulting dialog's focus management.

## Keyboard matrix

| Input | Result |
| --- | --- |
| Arrows | One step, or one percent for continuous values |
| Shift+arrows | One discrete step, or one tenth of one percent for continuous values |
| Page Up / Down | Page increment |
| Home / End | Minimum / maximum |
| Escape | Cancel changed gesture with initial value |
| Key release / keyboard blur | Commit changed gesture once |

Touch uses Pointer Events with scrolling suppressed only on the drag surface. Pointer cancellation, lost capture and window blur cancel changes. No animation is required. Forced colors uses the system highlight for the indicator.

Rendered design, focus, touch-target and screen-reader review are recorded by the coordinating delivery session; source checks alone do not verify them.
