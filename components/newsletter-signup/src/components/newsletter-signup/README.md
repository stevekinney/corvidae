# NewsletterSignup

<!-- generated:a11y-record:required -->

`NewsletterSignup` is an email sign-up form: one email field, a submit button, an optional privacy line, and the outcome of the submit.

## Usage

```svelte
<script lang="ts">
  import { NewsletterSignup } from '@lostgradient/cinder';

  async function subscribe(email: string) {
    await fetch('/subscribe', { method: 'POST', body: JSON.stringify({ email }) });
  }
</script>

<NewsletterSignup placeholder="you@example.com" onSubmit={subscribe}>
  {#snippet note()}
    We send one email a month. Unsubscribe at any time.
  {/snippet}
</NewsletterSignup>
```

The component is the form only: it has no heading and no section of its own, so it fits in a `CallToAction`'s `actions`, a `Footer`'s `aside`, or anywhere else. Put the heading around it.

`onSubmit` receives the trimmed email address and may return a promise. The field is a native email input, so an invalid or empty address shows the browser's message and sends nothing. While the promise is pending the button shows its loading state, announces "Subscribing…", and ignores further presses. When it resolves, the success message replaces the form and is announced politely; set `successMessage` to change its words. When it rejects, `errorMessage` is announced at once and the typed address stays, ready to send again.

### Native submission

Give `action` to post the form without a callback, to your own route or a provider's. It works in server HTML that is never hydrated, and a hydrated page sends it the same way. The address goes under `emailName` (default `email`), and `hiddenFields` adds named values such as a tag. The method is `post` unless you ask for `get`, which puts the address in the URL.

```svelte
<NewsletterSignup
  action="https://example.com/subscribe"
  emailName="email_address"
  hiddenFields={{ tag: 'blog' }}
/>
```

With both `action` and `onSubmit`, a hydrated page calls `onSubmit` instead of sending the form, and an unhydrated page posts to `action`.

The field's accessible name is `label` (default "Email address"), visually hidden because the placeholder and the button say what the field is for. `submitLabel` sets the button's text. The `note` snippet is a privacy line under the field, linked to it with `aria-describedby`.

`layout` is `inline` (the default), which puts the field and the button on one row when there is room and wraps the button below the field when there is not, or `stacked`, which always puts the button under the field.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `action` | `string` | no | — | The URL the form posts to natively. With it and no `onSubmit`, the browser sends the form, hydrated or not. With both, a hydrated page calls `onSubmit` and sends nothing itself, and an unhydrated page posts here. The response page owns the success and failure messages. |
| `class` | `string` | no | — | Custom class merged with `.cinder-newsletter-signup`. |
| `emailName` | `string` | no | `"email"` | The name the email address is submitted under. |
| `errorMessage` | `string` | no | `"Something went wrong. Try again."` | The message announced when `onSubmit` rejects. The typed address stays so it can be sent again. |
| `hiddenFields` | `object` | no | — | Extra values the form submits, by name, each rendered as a hidden input. |
| `label` | `string` | no | `"Email address"` | The email field's name. |
| `labelVisible` | `boolean` | no | `true` | Whether the label is drawn above the field. Visible by default, because a placeholder that vanishes on typing is not a name; pass `false` only where the surrounding copy and the button already say what the field is, and the label stays as the field's accessible name. |
| `layout` | `"inline"` \| `"stacked"` | no | `"inline"` | How the field and button are laid out: `inline` or `stacked`. |
| `method` | `"get"` \| `"post"` | no | `"post"` | The form's method. `get` puts the field values in the URL. |
| `placeholder` | `string` | no | — | Example text shown in the empty field, such as `you@example.com`. |
| `submitLabel` | `string` | no | `"Subscribe"` | The submit button's text. |
| `successMessage` | `string` | no | `"Thanks for subscribing. Check your inbox to confirm."` | The message that replaces the form once `onSubmit` resolves. A polite status announces it. |
| `note` | `(opaque)` | no | — | A privacy line under the field, such as "We send one email a month." It describes the field for assistive technology. Not expressible in JSON Schema; see the component types for the signature. |
| `onSubmit` | `(opaque)` | no | — | Called with the trimmed email address when the form is submitted with a valid address. It may return a promise: while it is pending the button shows its loading state and repeat submits are ignored; when it resolves the success message replaces the form; when it rejects the error message is announced and the typed address stays. Not expressible in JSON Schema; see the component types for the signature. |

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
