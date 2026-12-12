# ImageCompare design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Final review complete—approved.
- Nearest neighbours: ZoomPanViewer, Slider.
- Why this component exists: Readyset's reviewer checks an agent's fix by comparing last round's screenshot with this round's (the Readyset mockups' "Compare two versions" board). ZoomPanViewer pans one child; nothing in Cinder holds two images in register.
- Findings and resolutions: Images only, at natural size, because alignment and the wipe work in image pixels. Side-by-side panes are figures captioned by label and caption, and they scroll together by pixel offset; they stack once the container is too narrow for two 24rem columns. The wipe follows Cinder's theme rather than the board's mockup colours. `offset` shifts only the `before` image, and only in the wipe, where the two overlap. The mode switch, the nudge buttons and region alignment stay in the page.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: Yes—the wipe is a new draggable overlay.
- Reviewer: Cinder maintainers
- Review outcome: Approved: one value has one keyboard control.

### Focus management

The wipe's control is the composed `Slider`, named "Wipe position". Its viewport is also a tab stop, a `region` named by both labels ("Round 2 and Round 3"), because a frame wider than the container scrolls inside it. The round handle on the divider is pointer-only: it is `aria-hidden="true"` and has no `tabindex`, so keyboard users never meet two controls for one value. Side by side, each pane scrolls and so takes focus (`tabindex="0"`), as a `region` named by its caption.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Arrow keys, Page Up/Down | Wipe slider | Move the wipe by 1% (10% with Page keys). |
| Home / End | Wipe slider | Show all of `after` / all of `before`. |
| Drag the handle | Wipe frame | The divider follows the pointer across the frame. |
| Arrow keys, Page Up/Down | Wipe viewport | Scroll a frame wider than the container. |
| Arrow keys, Page Up/Down | Side-by-side pane | Scroll the pane; the other pane follows to the same pixel. |

### Assistive-technology announcements

Both images keep their `alt` text in both modes. The slider's `aria-valuetext` names the share of each image by label: "All Round 3" at 0, "Half Round 2, half Round 3" at the middle, "30% Round 2, 70% Round 3" between, and "All Round 2" at the end. The labels at the slider's ends and the edge labels inside the frame repeat what the value text says; the edge labels are `aria-hidden`.
