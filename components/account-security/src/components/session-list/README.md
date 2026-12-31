# SessionList

<!-- generated:a11y-record:required -->

Lists where a person is signed in and ends sessions through forms.

## Usage

```svelte
<script lang="ts">
  import { SessionList } from '@lostgradient/cinder';
</script>

<SessionList
  sessions={[
    {
      id: 'session-1',
      method: 'passkey',
      label: 'Firefox on Linux',
      place: 'Denver',
      lastActiveAt: '2026-03-02T17:00:00Z',
      current: true,
    },
    {
      id: 'session-2',
      method: 'oauth',
      provider: 'https://github.com',
      providerLabel: 'GitHub',
      label: 'Safari on iPhone',
      lastActiveAt: '2026-02-27T09:30:00Z',
      current: false,
    },
  ]}
  endAction="/auth/sessions/end"
/>
```

The current session is marked and cannot be ended here. Every other one has a form that posts its `id` to `endAction`, and one form posts `scope=others`. Both work with no script. A session's provider is shown by `providerLabel`, or else by `provider`. Pass `error` and `status` to say what the last change did.

> [!WARNING] The component writes addresses out as given The application validates `returnTo`: accept same-site paths only, and `//evil.example` is not one. `endAction` must come from the application's own configuration, never from the request.

An end form posts a plain `id`, which anyone can change, so the server checks that the session belongs to the signed-in person before it ends it. An `id` is in the page for anyone who can read it, so never use the session's token as one: give each session a separate id that signs no one in. Refuse a request to end a session that comes from another site.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `currentLabel` | `string` | no | `"Current"` | Badge of the session reading the list. |
| `emailCodeMethodLabel` | `string` | no | `"Signed in with an email code"` | The words for `email-code`. |
| `emptyDescription` | `string` | no | — | Description when there are no sessions. |
| `emptyTitle` | `string` | no | `"No sessions"` | Title when there are no sessions. |
| `endAction` | `string` | yes | — | Where an end form posts: `id` for one session, `scope=others` for all the others. |
| `endOthersLabel` | `string` | no | `"End all other sessions"` | Label of the button that ends every other session. |
| `error` | `string` | no | — | Why the last change did not happen. It is announced. |
| `label` | `string` | no | `"Sessions"` | Accessible name of the list. |
| `lastActiveLabel` | `string` | no | `"Last active"` | The words before the time a session was last active. |
| `linkedAccountLabel` | `string` | no | `"a linked account"` | Stands for the provider of an `oauth` session that names none. |
| `loadingStatus` | `string` | no | `"Ending"` | Spoken while a form is being sent. |
| `oauthMethodLabel` | `string` | no | `"Signed in with"` | The words before an `oauth` session's provider. |
| `passkeyMethodLabel` | `string` | no | `"Signed in with a passkey"` | The words for `passkey`. |
| `recoveryCodeMethodLabel` | `string` | no | `"Signed in with a recovery code"` | The words for `recovery-code`. |
| `returnTo` | `string` | no | — | Where to send the person afterwards. Every end form sends it. |
| `status` | `string` | no | — | What the last change did. It is announced. |
| `unnamedLabel` | `string` | no | `"Unnamed device"` | Name of a session with an empty `label`. |
| `endLabel` | `(opaque)` | no | — | The accessible name of a session's end button. Receives the session's name. Not expressible in JSON Schema; see the component types for the signature. |
| `otherMethodLabel` | `(opaque)` | no | — | The words for any other `method`. Receives the method. Not expressible in JSON Schema; see the component types for the signature. |
| `sessions` | `(opaque)` | yes | — | The person's sessions. Not expressible in JSON Schema; see the component types for the signature. |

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
