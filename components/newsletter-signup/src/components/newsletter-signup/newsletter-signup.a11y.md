# NewsletterSignup design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved after one change: focus now moves to the success message instead of falling to the page body when the form is replaced. The submit flow was driven in a browser: busy, then the success message announced through the persistent status region.
- Nearest neighbours: Form, Input, Button.
- Why this component exists: Marketing pages repeat one form: an email field beside a button, a privacy line, and a success message in place of the form. Composing it by hand from Input and Button each time loses the pending state, the announcements, and the hidden-label wiring.
- Findings and resolutions: The component is the form only, with no heading or section of its own, so it drops into a CallToAction's `actions`, a Footer's `aside`, or anywhere else. It reuses Input and Button. The field's label is visually hidden but present. The layout wraps by the component's own width through flex wrapping, not the viewport.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. It is an ordinary form: a field and a submit button.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

An invalid address shows the browser's own validation message at the field. After a failed submit the field keeps its value and focus stays on the button that was pressed, so the person can press it again. When the submit succeeds the form is replaced by the success message; if focus was inside the form, it moves to that message (`tabindex="-1"`) instead of falling to the page body. Focus that had already left the form stays where it is.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Inside the component | Moves from the field to the button. |
| Enter | In the field | Submits the form, as the native control does. |
| Enter or Space | On the button | Submits the form. While a submit is pending, the press is ignored. |

### Assistive-technology announcements

The field is a native `type="email"` input with `required` and `autocomplete="email"`, named by its visually hidden label. The privacy line is linked to the field with `aria-describedby`. While a submit is pending the button is `aria-busy` and announces "Subscribing…" through a polite status. The success message appears in a `role="status"` region that is mounted from the start, so it is announced politely. A failure appears as a `role="alert"` paragraph and is announced at once.
