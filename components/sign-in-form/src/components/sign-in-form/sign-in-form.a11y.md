# SignInForm design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: None yet. COR-3536 holds merge until a design review of its captures.
- Review outcome: Not reviewed.
- Nearest neighbours: Form, Input, PinInput, Collapsible.
- Why this component exists: It holds the steps of a sign-in, the address each form posts to and the message for each failure, which every application with accounts needs in the same shape.
- Findings and resolutions: It draws no box of its own, so the page or card holding it is the frame. The methods are stacked full width in the order given, with one primary action.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. It is native forms, links and a `details` disclosure from Collapsible.
- Reviewer: Not applicable.
- Review outcome: No novel interaction review required.

### Focus management

When the form reaches its code step, focus goes to the code field, on arrival and on a change of `attempt`. A form that arrives with an error puts focus on the field the error belongs to, or on the alert when no field takes it, the code step included, because a page load announces neither a live region nor an alert it already holds. A form served with the error, a wrong or expired emailed code included, takes focus only when nothing else on the page has it, so nobody typing before hydration is interrupted, in the form or outside it. A form the running page adds always takes it. The recovery section is open, and a `wait` says the person's own time, before focus arrives. An error given to a form that is already mounted is announced and moves no focus. It moves focus at no other time. The alert is a script focus target (`tabindex="-1"`), in the server HTML too, so it is no tab stop. A button that is sending its form stays focusable.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | On the page | Moves through the fields, buttons and links in the order of `methods`. |
| Enter | A field | Sends that field's form. |
| Enter or Space | A button | Sends its form, or asks for a passkey. A further press while busy does nothing. |
| Enter | A service's link | Follows the link. |
| Enter or Space | The recovery code disclosure | Opens or closes it. |

### Assistive-technology announcements

The form is a region named by its title. An error about a code is the code field's error, which the field is described by and which sits in a polite live region. Any other error is an alert. A wrong code also sets `aria-invalid` on the field. While a form is sent its button carries `aria-busy` and a status region reads `loadingStatus`.
