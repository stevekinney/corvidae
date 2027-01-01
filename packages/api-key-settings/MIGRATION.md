# Migration

## 0.4.0

Give each target a name people can read. `targets` may now return a `label` beside `subject` and `scopes`, such as `{ subject: 'svc_7f3a', label: 'Repair shop', scopes: ['equipment:read'] }`. The page shows the label in the form and the list. A target without a label still shows its subject.

Handle `Forbidden`. A call the caller may not make now answers with the `Forbidden` fault (`error.data.weftCode` is `Forbidden`, JSON-RPC code `-32011`), where it used to answer `EngineFailure`. Change any client that looked for the old code. Your policies and your key service can keep throwing `new Error('Forbidden')`. A key that doesn't exist and a key of a target the caller may not manage get the same answer. A write your `guardWrite` refuses is still a plain HTTP 403. If you pass the page a transport of your own, its errors must keep the server's `data`, or a refusal reads as a lost response.

Send at least one scope to `api.keys.issue`. An empty `scopes` list is now refused with `InvalidParams`. Keys issued earlier without a scope stay listed, and can still be rotated and revoked. A scope sent twice is stored once. An `expiresAt` later than a date can hold (8.64e15) is refused with `InvalidParams` too.

Handle `Conflict` from `api.keys.rotate`. A key that was rotated before, was revoked or has expired now answers `Conflict`, where it used to answer `EngineFailure`. Nothing is changed.

Update tests that read the page:

- Rotate now asks first. Press "Rotate key" in the dialog, as you press "Revoke key" after Revoke.
- Rotate shows only for an active key, even if `allowedActions` still returns `rotate`.
- After a lost answer the page names the key, such as "“sync” may or may not have been issued."
- "Dismiss" is now "Close and discard the secret".
- The new secret's region is named "New API key: " and the key's label.
- The row buttons are named for their key, such as "Rotate sync" and "Revoke sync".
- A row no longer shows the full key ID. It's under "Key ID" in the row.
- The list has a visible "Issued keys" heading, and a key that was never used says "Never" beside "Last used".

## 0.3.0

Update `@lostgradient/api-key-settings` to 0.3.0 and `@lostgradient/credentials` to 0.8.0 or later together, in the application that creates the key service. Revoke and rotate call `find` on the service your host passes as `keys`, and Credentials has it from 0.8.0.

`createApiKeyManagementHandler` throws when that service has no `find`, so an older Credentials shows at startup. If you serve `apiKeyManagementOperations` from a catalog of your own, nothing checks this for you: with an older Credentials, a revoke answers with an error and the key stays valid.

## First release

This is the first API key settings package. Applications that previously composed their own management interface may use its Backchannel operations and generated bindings, or keep their existing interface while adopting the optional page separately.
