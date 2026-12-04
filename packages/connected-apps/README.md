# Connected apps

This optional package exposes personal approval management through `@lostgradient/connected-apps/backchannel`, generated bindings through `@lostgradient/connected-apps/svelte`, and a Cinder page through `@lostgradient/connected-apps/ui`. A host supplies a current human session, an active workspace membership check, a browser write guard, and the hosted issuer adapter or external management callbacks. The operations address one grant at a time and are excluded from MCP. Each listed app carries `lastUsedAt`, an ISO 8601 string or `null` when the grant has never been used (hosts that supply their own `list` may omit it), and the page shows it as "Last used".

## The principal both operations require

`createConnectedAppsHandler` refuses with `Forbidden` unless `authenticateSession` returns a signed-in person who belongs to a workspace: `method` is `browser-session` or `jwt`, `subject` is set, and `workspace` has `actorKind: 'user'` and the `workspace:use` capability. `hostedConnectedAppsHost` asks the issuer for the grants of `{ subject, tenant: workspace.workspaceId }`, so `workspaceId` must be the tenant the issuer's `session` callback returned.

An application with no workspaces gives each person a workspace of their own, with the same id as that tenant:

```ts
import type { WorkspaceIdentity } from '@lostgradient/backchannel';

/** The signed-in person's id, which the issuer also uses as subject and tenant. */
declare const ownerId: string;

export const workspace: WorkspaceIdentity = {
  version: 1,
  workspaceId: ownerId,
  actorId: ownerId,
  actorKind: 'user',
  owner: ownerId,
  membershipRevision: '1',
  capabilities: ['workspace:use'],
};
```

## Hosted issuer notifications

For a PostgreSQL hosted issuer, create one `createPostgresGrantRevocationChannel` per host from `@lostgradient/mcp/oauth/postgres`. Pass its `publish` method as the issuer's `notifyGrantRevoked` and its `subscribe` method as the protected HTTP handler's `subscribeGrantRevocation`. Dispose the channel when the host stops. Notifications close the corresponding streams promptly; each private output also checks durable authority in case a notification is lost. Hosts must point at the same primary database and issuer.

## Workspace usage

Declare `"@lostgradient/connected-apps": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install`. The optional `@lostgradient/cinder` peer is the only dependency the `./ui` entry adds.

An external issuer supplies only the inventory and revocation callbacks its management API supports. When inventory is unavailable, the page shows the configured management destination instead of an empty inventory or a disconnect control.
