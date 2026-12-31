# SignInForm

<!-- generated:a11y-record:required -->

Signs a person in with an emailed code, a passkey, another service or a recovery code. Its forms post natively, so it works before the page hydrates.

## Usage

```svelte
<script lang="ts">
  import { SignInForm } from '@lostgradient/cinder';
</script>

<SignInForm
  methods={[
    {
      kind: 'email',
      startAction: '/auth/email',
      verifyAction: '/auth/email/verify',
      restartAction: '/auth/email/restart',
    },
    { kind: 'oauth', name: 'github', label: 'GitHub', href: '/auth/sign-in/github' },
  ]}
  attempt={{ purpose: 'sign-in', step: 'start' }}
  returnTo="/dashboard"
/>
```

> [!WARNING] The component writes addresses out as given The application validates `returnTo`: accept same-site paths only, and `//evil.example` is not one. Every address in `methods` must come from the application's own configuration, never from the request.

The forms and links prove nothing about who sent them, so the server checks:

- A code works only for the address and the `purpose` it was sent for, whatever `email` and `purpose` the form posts.
- Starting to link an account or to confirm is refused when another site asks for it. A service's link is a plain `GET`, which any site can send a person to.
- An OAuth `state` belongs to the browser that started, so a service's answer in another browser is refused.
- `use-existing-method` says that an address has an account. Send it only after the person has proved the address is theirs, with a code or through the service.
- Attempts at a code are limited, for the address and for the caller, since a short code can be guessed. `wait` asks the person to try again later, and says there were too many tries only with a `retryAt`.

Send the page that holds the form with `Content-Security-Policy: frame-ancestors 'none'`, so no other site can show it in a frame and lead a person to press its buttons.

`methods` is drawn in its own order, with `dividerLabel` between the email form and the other methods. Each form posts to an address from a method, with `purpose` and, when given, `returnTo`. A service's link has `returnTo` set in its query, in place of one the address already has. The recovery code form sends no `purpose`, and with other methods beside it sits behind a disclosure.

`attempt` says where the sign-in stands. `step: 'email-code'` draws an eight-digit code field, the address in `email`, and buttons that send a new code (to `startAction`) or go back to another address (to `restartAction`). Each sends `email`. `error` draws its message: a wrong or expired code on the field that takes it, anything else above the form. A form that mounts with an error puts focus on that field, or on the message above the form; one that mounts at the code step without an error puts it on the code field. A served form does so only when nothing else on the page has focus, with an error or without, so nobody typing is interrupted; a form the running page adds always does. `wait` with `retryAt` names the time, in UTC from the server and in the person's own zone once mounted. `purpose: 'confirm'` and `'link'` change the wording.

The component never calls WebAuthn. Pass `onPasskey`, which receives `'autofill'` once from each mounted form, when it first shows its start step with a passkey method (a background request still running when a form is replaced is the application's to abort), and `'button'` for each press. The passkey button is disabled in server HTML, and without `onPasskey`. Return a promise to show the button as busy.

Replace any word with its `…Label` prop, `title`, `loadingStatus`, `oauthLabel`, `errorMessages` or `waitMessage`. Cinder ships no company logos: draw one with the `providerIcon` snippet.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `changeAddressLabel` | `string` | no | — | Replaces the label of the button that goes back to enter another address. |
| `codeLabel` | `string` | no | `"Code"` | Label of the code field. |
| `codeSentLabel` | `string` | no | `"We sent a code to"` | The words before the address a code was sent to. |
| `dividerLabel` | `string` | no | `"or"` | The word between the email form and the other methods. |
| `emailLabel` | `string` | no | `"Email address"` | Label of the email field. |
| `emailSubmitLabel` | `string` | no | — | Replaces the label of the button that sends the first code. |
| `headingLevel` | `1` \| `2` \| `3` \| `4` \| `5` \| `6` | no | `2` | Heading level of the title. |
| `loadingStatus` | `string` | no | `"Submitting"` | Spoken while a form is being sent. |
| `passkeyLabel` | `string` | no | — | Replaces the label of the passkey button. |
| `recoveryCodeLabel` | `string` | no | `"Recovery code"` | Label of the recovery code field. |
| `recoverySubmitLabel` | `string` | no | — | Replaces the label of the button that sends the recovery code. |
| `recoveryTriggerLabel` | `string` | no | `"Use a recovery code"` | Label of the disclosure that holds the recovery code form. |
| `resendLabel` | `string` | no | — | Replaces the label of the button that sends a new code. |
| `returnTo` | `string` | no | — | Where to send the person afterwards. Every form and link sends it. |
| `title` | `string` | no | — | Replaces the title, which otherwise follows the purpose. |
| `verifyLabel` | `string` | no | — | Replaces the label of the button that checks the code. |
| `attempt` | `(opaque)` | yes | — | Where the sign-in stands. Not expressible in JSON Schema; see the component types for the signature. |
| `errorMessages` | `(opaque)` | no | — | Replaces error messages, by `error`. `wait` here is the one used without a `retryAt`. Not expressible in JSON Schema; see the component types for the signature. |
| `methods` | `(opaque)` | yes | — | The ways to sign in, with their addresses. Not expressible in JSON Schema; see the component types for the signature. |
| `oauthLabel` | `(opaque)` | no | — | The label of a service's link. Receives the service's `label`. Not expressible in JSON Schema; see the component types for the signature. |
| `onPasskey` | `(opaque)` | no | — | Runs the passkey ceremony, which the component never does itself. It is called once with `'autofill'` when the form first shows its start step with a passkey method, and with `'button'` for each press. While a returned promise is pending the button shows as busy and ignores presses. Not expressible in JSON Schema; see the component types for the signature. |
| `providerIcon` | `(opaque)` | no | — | A logo for a service's link. Cinder ships none. Not expressible in JSON Schema; see the component types for the signature. |
| `waitMessage` | `(opaque)` | no | — | The `wait` message, given the time a person may try again. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
