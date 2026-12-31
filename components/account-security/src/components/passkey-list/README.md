# PasskeyList

<!-- generated:a11y-record:required -->

Lists a person's passkeys, adds one through `onAdd` and removes one through a form.

## Usage

```svelte
<script lang="ts">
  import { PasskeyList } from '@lostgradient/cinder';
</script>

<PasskeyList
  passkeys={[
    {
      id: 'passkey-1',
      name: 'Work laptop',
      synced: true,
      authenticatorId: 'authenticator-1',
      createdAt: '2026-01-05T17:00:00Z',
      lastUsedAt: '2026-03-02T17:00:00Z',
    },
  ]}
  waysIn={[
    { kind: 'passkey', id: 'passkey-1', label: 'Work laptop' },
    { kind: 'email', id: 'email-1', label: 'ada@example.com' },
  ]}
  removeAction="/auth/passkeys/remove"
/>
```

`waysIn` is every way the person can sign in, passkeys included. The entry of kind `passkey` with a passkey's `id` is the one removing it takes away. Removing opens a confirmation in the page that names the ways that would remain and posts `id` to `removeAction`, with no script needed. When nothing would remain, the control is disabled and the reason is shown. The server must still refuse to remove the last way in.

> [!WARNING] The component writes addresses out as given The application validates `returnTo`: accept same-site paths only, and `//evil.example` is not one. `removeAction` must come from the application's own configuration, never from the request.

The remove form posts a plain `id`, which anyone can change, so the server checks that the passkey belongs to the signed-in person before it removes it. An `id` is in the page for anyone who can read it, so never use a token or another secret as one. Refuse a removal, or a request to start adding a passkey, that comes from another site.

The component never calls WebAuthn: `onAdd` does, and the add button is disabled in server HTML and without it. Return a promise to show the button as busy. Pass `error` and `status` to say what the last change did.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `addedLabel` | `string` | no | `"Added"` | The words before the date a passkey was added. |
| `addLabel` | `string` | no | `"Add a passkey"` | Label of the add button. |
| `confirmLabel` | `string` | no | `"Remove passkey"` | Label of the button that removes the passkey. |
| `confirmQuestion` | `string` | no | `"Remove this passkey?"` | The question the open confirmation asks. |
| `emptyDescription` | `string` | no | — | Description when there are no passkeys. |
| `emptyTitle` | `string` | no | `"No passkeys yet"` | Title when there are no passkeys. |
| `error` | `string` | no | — | Why the last change did not happen. It is announced. |
| `label` | `string` | no | `"Passkeys"` | Accessible name of the list. |
| `lastUsedLabel` | `string` | no | `"Last used"` | The words before the date a passkey was last used. |
| `lastWayInReason` | `string` | no | — | Why the only way in cannot be removed. |
| `loadingStatus` | `string` | no | `"Working"` | Spoken while the form is being sent or a passkey added. |
| `notSyncedLabel` | `string` | no | `"Not synced"` | Badge of a passkey that is not synced. |
| `remainingLabel` | `string` | no | `"You can still sign in with:"` | The words over the ways that would remain. |
| `removeAction` | `string` | yes | — | Where the remove form posts the passkey's `id`. |
| `returnTo` | `string` | no | — | Where to send the person afterwards. The remove form sends it. |
| `status` | `string` | no | — | What the last change did. It is announced. |
| `syncedLabel` | `string` | no | `"Synced"` | Badge of a passkey that is synced. |
| `closeConfirmLabel` | `(opaque)` | no | — | The control's accessible name while the confirmation is open. Receives the passkey's name. Not expressible in JSON Schema; see the component types for the signature. |
| `onAdd` | `(opaque)` | no | — | Adds a passkey, which the component never does itself. While a returned promise is pending the button shows as busy and ignores presses. Not expressible in JSON Schema; see the component types for the signature. |
| `passkeys` | `(opaque)` | yes | — | The person's passkeys. Not expressible in JSON Schema; see the component types for the signature. |
| `removeLabel` | `(opaque)` | no | — | The accessible name of a passkey's remove control. Receives the passkey's name. Not expressible in JSON Schema; see the component types for the signature. |
| `waysIn` | `(opaque)` | yes | — | Every way the person can sign in, passkeys included. The entry of kind `passkey` with a passkey's `id` is the one removing it takes away. Not expressible in JSON Schema; see the component types for the signature. |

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
