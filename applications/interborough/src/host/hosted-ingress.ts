/**
 * Hosted mode (COR-2273): the host served at one HTTPS origin behind Cloudflare Access. It still
 * listens on loopback, and a proxy in front forwards the origin's requests with their `Host`.
 *
 * Every request, a document and an asset included, needs a verified Access token that the
 * operator's actors file maps to a workspace actor, and that actor needs current membership in the
 * workspace directory. There is no local caller, no API key and no shared A2A or trigger path: a
 * request without a token is refused. The role and membership are read from the directory on every
 * request, so a member removed or stripped of `workspace:use` is refused on the next one, and a
 * stream cannot be opened again.
 *
 * @module hosted-ingress
 */
import { principalFromApiKey, type OperationHandlerAuthenticate } from '@lostgradient/backchannel';
import type { WorkspaceMembership, WorkspaceMembershipOptions } from '@lostgradient/bureau';

import { readAccessActors, type AccessActors } from './access-actors.ts';
import {
  accessIssuer,
  createAccessSigningKeys,
  verifyAccessAssertion,
  type AccessKeysFetch,
} from './access-assertion.ts';
import type { HostedSettings } from './environment-configuration.ts';
import { createSharedWebGuard } from './request-guard.ts';

/** The header Access puts its signed token in. */
const ACCESS_ASSERTION_HEADER = 'cf-access-jwt-assertion';

/** The header Access puts the holder's address in, beside the token. */
const ACCESS_EMAIL_HEADER = 'cf-access-authenticated-user-email';

/**
 * Headers that claim who a caller is without proving it. Hosted mode refuses a request carrying
 * one, rather than ignoring it, so a proxy or a caller that relies on it is found at once. The
 * address Access itself sends is checked against the verified token instead.
 */
const REFUSED_IDENTITY_HEADERS = [
  // A second credential: the Access token is the one hosted mode accepts.
  'authorization',
  'x-api-key',
  'cf-access-authenticated-user-id',
  'remote-email',
  'remote-user',
  'x-actor-id',
  'x-amzn-oidc-identity',
  'x-auth-request-email',
  'x-auth-request-preferred-username',
  'x-auth-request-user',
  'x-forwarded-email',
  'x-forwarded-preferred-username',
  'x-forwarded-user',
  'x-goog-authenticated-user-email',
  'x-goog-authenticated-user-id',
  'x-interborough-actor',
  'x-interborough-identity',
  'x-remote-user',
  'x-user',
  'x-user-email',
  'x-user-id',
  'x-webauth-user',
] as const;

/** Every header Tailscale names a user with begins this way. */
const REFUSED_IDENTITY_PREFIX = 'tailscale-user-';

function claimsAnIdentity(headers: Headers): boolean {
  return (
    REFUSED_IDENTITY_HEADERS.some((name) => headers.has(name)) ||
    [...headers.keys()].some((name) => name.startsWith(REFUSED_IDENTITY_PREFIX))
  );
}

/** Scopes a member holds; the directory's owner decides them, as for shared browser sign-in. */
export type HostedScopes = (membership: WorkspaceMembership) => Promise<readonly string[]>;

/**
 * The directory with one rule added: a browser session's subject is its actor identifier, so a
 * directory that answers with another actor's membership is answering with none.
 */
function hostedWorkspaceDirectory(
  workspace: WorkspaceMembershipOptions,
): WorkspaceMembershipOptions {
  return {
    ...workspace,
    resolveMembership: async (credential) => {
      const membership = await workspace.resolveMembership(credential);
      return credential.method === 'browser-session' && membership?.actorId !== credential.subject
        ? null
        : membership;
    },
  };
}

/**
 * Refuse to start when the actors file names an actor the directory does not know. An actor the
 * directory still returns without `workspace:use` is known: it is revoked, and every request it
 * makes is refused. An actor the directory no longer returns must leave the file.
 */
async function requireKnownActors(
  actors: AccessActors,
  workspace: WorkspaceMembershipOptions,
): Promise<void> {
  const directory = hostedWorkspaceDirectory(workspace);
  for (const actorId of actors.actorIds) {
    let membership: WorkspaceMembership | null;
    try {
      membership = await directory.resolveMembership({
        method: 'browser-session',
        subject: actorId,
      });
    } catch {
      throw new Error('The workspace directory could not be read to check the Access actors file.');
    }
    if (membership?.workspaceId !== workspace.workspaceId || membership.actorKind !== 'user') {
      throw new Error(
        'The Access actors file names an actor the workspace directory does not know as a user of this workspace.',
      );
    }
  }
}

function refusal(reason: string, status: 401 | 403 | 503): Response {
  return new Response(reason, { status, headers: { 'cache-control': 'private, no-store' } });
}

/** The listener's checks in hosted mode. */
export type HostedIngress = {
  /** The one origin the host is served at. */
  readonly publicOrigin: URL;
  /** The workspace directory, as it was when the host started. */
  readonly workspace: WorkspaceMembershipOptions;
  /** Refuse to start on an actors file the directory does not agree with. */
  requireKnownActors(): Promise<void>;
  /**
   * What can be refused without awaiting: a `Host` that is not the public origin's, a foreign
   * `Origin`, and a header claiming an identity.
   */
  readonly refuse: (request: Request) => Response | undefined;
  /** The headers a request the host makes to itself needs to act as the caller of another. */
  readonly signInHeaders: readonly string[];
  /** Verify the token, map the identity, and read the member's current membership and scopes. */
  readonly authenticate: OperationHandlerAuthenticate;
  /** Every request is a hosted one. */
  matches(request: Request): boolean;
};

/**
 * Read the actors file and compose hosted mode's checks. It throws on an unusable file, before
 * anything is opened or bound.
 */
export function createHostedIngress(options: {
  readonly settings: HostedSettings;
  readonly workspace: WorkspaceMembershipOptions;
  readonly scopes: HostedScopes;
  readonly now: () => number;
  readonly fetch?: AccessKeysFetch | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}): HostedIngress {
  const { settings, scopes, now } = options;
  // The object itself, not a copy, which would drop the methods of a directory that is a class.
  const { workspace } = options;
  const directory = hostedWorkspaceDirectory(workspace);
  const issuer = accessIssuer(settings.team);
  const actors = readAccessActors(settings.actorsPath, issuer);
  const keys = createAccessSigningKeys({
    team: settings.team,
    now,
    fetch: options.fetch,
    warn: options.warn,
  });
  // The shared web origin's rules for `Host` and `Origin`, with no loopback fallback: a request
  // naming any other host is refused.
  const guard = createSharedWebGuard(settings.publicOrigin, () => refusal('Forbidden', 403));

  const authenticate: OperationHandlerAuthenticate = async (request) => {
    const token = request.headers.get(ACCESS_ASSERTION_HEADER);
    if (token === null) return refusal('Authentication required', 401);
    const verification = await verifyAccessAssertion(token, {
      issuer,
      audience: settings.audience,
      keys,
      now,
    });
    if (verification.outcome === 'unavailable')
      return refusal('Identity verification is unavailable', 503);
    if (verification.outcome === 'invalid') return refusal('Authentication required', 401);
    const { subject, email } = verification.claims;
    const claimedEmail = request.headers.get(ACCESS_EMAIL_HEADER);
    if (claimedEmail !== null && claimedEmail.toLowerCase() !== email?.toLowerCase())
      return refusal('Forbidden', 403);
    const actorId = actors.actorFor(issuer, subject);
    if (actorId === undefined) return refusal('Workspace membership required', 403);
    let membership: WorkspaceMembership | null;
    let held: readonly string[];
    try {
      membership = await directory.resolveMembership({
        method: 'browser-session',
        subject: actorId,
      });
      // A membership without `workspace:use` is refused by the authority, which reads it again.
      if (membership === null) return refusal('Workspace membership required', 403);
      held = [...(await scopes(membership))];
    } catch {
      return refusal('Workspace membership unavailable', 503);
    }
    return {
      method: 'browser-session',
      // The subject is the actor identifier, never the token's: it is echoed and audited.
      principal: {
        ...principalFromApiKey({ subject: actorId, scopes: [...held] }),
        method: 'browser-session',
        workspace: membership,
      },
    };
  };

  return {
    publicOrigin: settings.publicOrigin,
    workspace,
    requireKnownActors: () => requireKnownActors(actors, workspace),
    signInHeaders: [ACCESS_ASSERTION_HEADER],
    refuse(request) {
      const guarded = guard(request);
      if (guarded !== undefined) return guarded;
      // The token is as ambient as a cookie, so a request that can change something must say it
      // comes from this origin, as shared browser sign-in requires.
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
        request.headers.get('origin') !== settings.publicOrigin.origin
      )
        return refusal('Forbidden', 403);
      return claimsAnIdentity(request.headers) ? refusal('Forbidden', 403) : undefined;
    },
    authenticate,
    matches: () => true,
  };
}

/** The refusal for a request hosted mode does not admit, or `undefined` for one it does. */
export function hostedAdmission(
  hosted: Pick<HostedIngress, 'refuse'>,
  authority: { readonly authenticate: OperationHandlerAuthenticate },
): (request: Request) => Promise<Response | undefined> {
  return async (request) => {
    const refused = hosted.refuse(request);
    if (refused !== undefined) return refused;
    const context = await authority.authenticate(request);
    return context instanceof Response ? context : undefined;
  };
}

type Handler<Server> = (request: Request, server: Server) => Promise<Response | undefined>;

/**
 * Put `admit` in front of every registered handler, those whose own policy asks for no session
 * included: in hosted mode no route is public.
 */
export function gateRoutes<Server>(
  routes: Readonly<Record<string, Handler<Server> | Record<string, Handler<Server>>>>,
  admit: (request: Request) => Promise<Response | undefined>,
): Record<string, Handler<Server> | Record<string, Handler<Server>>> {
  const gated =
    (handler: Handler<Server>): Handler<Server> =>
    async (request, server) =>
      (await admit(request)) ?? handler(request, server);
  return Object.fromEntries(
    Object.entries(routes).map(([path, handlers]) => [
      path,
      typeof handlers === 'function'
        ? gated(handlers)
        : Object.fromEntries(
            Object.entries(handlers).map(([method, handler]) => [method, gated(handler)]),
          ),
    ]),
  );
}
