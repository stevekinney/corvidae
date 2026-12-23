import type { BureauWorkspaceHost } from './workspace-principal.ts';
/**
 * The A2A mount (COR-903): every agent that opts into A2A served over A2A 1.0.1 at
 * `<publicUrl>/a2a/<catalog-name>`, through Weft's kit (`createA2AHandler`) and Bureau's own
 * request handler (`a2a-request-handler.ts`).
 *
 * Each agent has its own interface: a JSON-RPC endpoint at its mount path, its public Agent Card
 * at `<path>/.well-known/agent-card.json`, and, when `signing` is set, the card-signing key at
 * `<path>/.well-known/jwks.json`. The card and key routes are served without credentials; every
 * other request has already been authenticated by the handler before it reaches the mount, and
 * a caller that can own nothing is refused. Where the handler enforces credentials (`security`
 * is set, and the card advertises it), every other request needs one (COR-1904): the local caller
 * a handler that also allows unauthenticated access serves a request without a credential as is
 * refused here with the handler's own 401, so an A2A client reaches an agent only with a key.
 *
 * The opt-in is read on every request, so an agent that opts in or out later is served or
 * refused without a restart: an agent that has not opted in has no card, starts no task, and
 * reads as not found.
 *
 * @module a2a-mount
 */

import type { RuntimeServices } from '@lostgradient/lifecycle';
import type { OperationHandlerMount } from '@lostgradient/backchannel';
import {
  type A2AHandler,
  type A2ASecurityDeclaration,
  type A2ASigningOptions,
  createA2AHandler,
  withRedactedPushConfigurations,
} from '@lostgradient/weft/a2a';

import { type A2AAgentCardSource, createBureauAgentCard } from './a2a-agent-card.ts';
import {
  A2A_DIRECTORY_PATH,
  type A2ADirectoryAgent,
  createA2ADirectoryCard,
} from './a2a-directory-card.ts';
import {
  type A2ABureau,
  type A2ASendLedger,
  type BureauA2ARequestHandlerOptions,
  BureauA2AUser,
  createBureauA2ARequestHandler,
} from './a2a-request-handler.ts';
import type { A2APushCheckpoints } from './a2a-push-checkpoint.ts';
import type { A2APushDelivery, A2APushProjector } from './a2a-push-projector.ts';
import type { A2ATaskRecords } from './a2a-task-record.ts';
import type { Principal } from '@lostgradient/backchannel';
import { ownerOfPrincipal } from './owner-predicate.ts';

/** The path prefix every agent's A2A interface lives under. */
export const A2A_MOUNT_PREFIX = '/a2a';

const PUBLIC_ROUTE = /^\/a2a\/[^/]+\/\.well-known\/(?:agent-card|jwks)\.json$/;

/** The A2A options `createBureauHandler` accepts. */
export type BureauA2AOptions = {
  /** The handler's public origin and base path: an agent's interface is `<publicUrl>/a2a/<name>`. */
  readonly publicUrl: string;
  /** Base of the discovery URLs (a signed card's `jku`). Defaults to `publicUrl`. */
  readonly discoveryUrl?: string | undefined;
  /** Signs every card, and serves each agent's public key at `<path>/.well-known/jwks.json`. */
  readonly signing?: A2ASigningOptions | undefined;
};

/** What the mount reads beyond the Bureau itself. */
export type BureauA2AMountOptions = BureauWorkspaceHost &
  BureauA2AOptions & {
    readonly bureau: A2ABureau & { readonly id: string };
    readonly optedIn: {
      readonly includes: (agentName: string) => boolean;
      /** Settles once the opt-in can be answered; a request waits on it before asking. */
      readonly ready?: Promise<void>;
    };
    /**
     * COR-3235 — the agents withheld from a caller: each one's paths, and its place in the
     * directory, answer them as though the deployment had no such agent.
     */
    readonly withheldFrom?: (principal: Principal) => Promise<{ has(agentName: string): boolean }>;
    /**
     * Whether any task of the agent is still addressable. An agent that opted out and has one keeps a
     * tombstone at its path until the last has passed its retention.
     */
    readonly hasTasks: (agentName: string) => Promise<boolean>;
    /** The card source of a catalog agent, or `undefined` when the catalog has none. */
    readonly describe: (
      agentName: string,
    ) => Omit<A2AAgentCardSource, 'security' | 'durableHistory' | 'pushNotifications'> | undefined;
    /**
     * The credentials the handler enforces, which every card advertises; `undefined` when every
     * request is the local caller. Set, every request but the card and key routes needs a credential,
     * and the local caller is refused.
     */
    readonly security: A2ASecurityDeclaration | undefined;
    /**
     * The agents the deployment shares, in listing order: the directory at
     * `/a2a/.well-known/agent-card.json` names them. Omitted, the directory is not served.
     */
    readonly shared?: () => readonly A2ADirectoryAgent[];
    readonly records: A2ATaskRecords;
    readonly ledger: A2ASendLedger;
    /**
     * The runtime the handlers read deadlines and schedule waits on. Defaults to the process's own
     * services; `createBureauHandler` passes the Bureau's.
     */
    readonly runtime?: RuntimeServices | undefined;
    /** The handler's request-body bound, applied to A2A requests too. */
    readonly maxRequestBodyBytes?: number | undefined;
    readonly respond: BureauA2ARequestHandlerOptions['respond'];
    /**
     * Push notification delivery (COR-1543): the sender and outbox, the checkpoints the projector
     * keeps, and the projector. Omitted, no card declares push.
     */
    readonly push?:
      | {
          readonly delivery: A2APushDelivery;
          readonly checkpoints: A2APushCheckpoints;
          readonly projector: A2APushProjector;
          /** Settles once the start-up recovery has: no install runs before it, so none races it. */
          readonly ready: Promise<void>;
        }
      | undefined;
  };

function trimTrailingSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/**
 * The agent a path addresses, or `undefined` for any path that is not exactly an agent's
 * interface (`/a2a/<name>`, with or without a trailing slash) or one of its two discovery
 * routes: an unknown suffix is never read as JSON-RPC, and a malformed escape is not found.
 */
function agentOf(pathname: string): string | undefined {
  const segments = pathname.split('/');
  if (segments[1] !== 'a2a' || segments[2] === undefined || segments[2] === '') return undefined;
  const rest = segments.slice(3);
  const routed =
    rest.length === 0 ||
    (rest.length === 1 && rest[0] === '') ||
    (rest.length === 2 &&
      rest[0] === '.well-known' &&
      (rest[1] === 'agent-card.json' || rest[1] === 'jwks.json'));
  if (!routed) return undefined;
  try {
    return decodeURIComponent(segments[2]);
  } catch {
    return undefined;
  }
}

function notFound(): Response {
  return Response.json({ error: 'Not found' }, { status: 404 });
}

/**
 * The refusal of an A2A request that carries no credential where the card requires one: the same
 * 401, body, and `WWW-Authenticate` challenge Weft's authenticator answers a missing credential
 * with, so a client cannot tell which layer refused it.
 */
function credentialRequired(): Response {
  return Response.json(
    { error: 'No valid credentials provided' },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } },
  );
}

/** The card of no agent, built only to have the kit check a signing key at construction. */
const probeCard = createBureauAgentCard({
  catalogName: 'probe',
  displayName: undefined,
  description: undefined,
  definitionRevision: 0,
  skillDescriptors: undefined,
  security: undefined,
  durableHistory: false,
  pushNotifications: false,
});

/** The card source a tombstone's handler is built with: its card is never served. */
function tombstoneSource(
  agentName: string,
): Omit<A2AAgentCardSource, 'security' | 'durableHistory' | 'pushNotifications'> {
  return {
    catalogName: agentName,
    displayName: undefined,
    description: undefined,
    definitionRevision: -1,
    skillDescriptors: undefined,
  };
}

/** Creates the mount that serves every opted-in agent over A2A. */
export function createBureauA2AMount(options: BureauA2AMountOptions): OperationHandlerMount {
  const publicUrl = trimTrailingSlash(options.publicUrl);
  const discoveryUrl = trimTrailingSlash(options.discoveryUrl ?? options.publicUrl);
  // The user a request carries, keyed by the request the kit is handed, so its `authenticate`
  // reads back the principal the handler already resolved.
  const users = new WeakMap<Request, BureauA2AUser>();
  const handlers = new Map<string, { readonly revision: number; readonly handler: A2AHandler }>();
  // A signing key that cannot sign is a misconfiguration, refused here rather than on the first
  // request: the kit checks the key when a handler is built, so one is built now and discarded.
  if (options.signing !== undefined) {
    createA2AHandler({
      requestHandler: createBureauA2ARequestHandler({
        workspaceAuthority: options.workspaceAuthority,
        agentName: '',
        card: () => ({ ...probeCard, supportedInterfaces: [], signatures: [] }),
        bureau: options.bureau,
        records: options.records,
        publicUrl,
        ledger: options.ledger,
        respond: options.respond,
      }),
      agentCard: probeCard,
      publicUrl,
      signing: options.signing,
    });
  }

  // Whether the Bureau keeps a durable event history, asked once: the durable-history extension
  // is declared only where it does.
  let durableHistory: Promise<boolean> | undefined;
  const keepsDurableHistory = (): Promise<boolean> => {
    durableHistory ??= options.bureau.tasks
      .events('', { limit: 1 })
      .then((answer) => !('outcome' in answer && answer.outcome === 'unsupported-capability'));
    // A transient storage fault is not a capability: ask again on the next request.
    durableHistory.catch(() => {
      durableHistory = undefined;
    });
    return durableHistory;
  };

  async function handlerOf(agentName: string, optedIn: boolean): Promise<A2AHandler | undefined> {
    const held = handlers.get(agentName);
    // A tombstone serves only tasks, so the handler the agent had, or one with a bare card, does.
    const source =
      options.describe(agentName) ?? (optedIn ? undefined : tombstoneSource(agentName));
    if (source === undefined) return undefined;
    if (held !== undefined && (!optedIn || held.revision === source.definitionRevision)) {
      return held.handler;
    }
    const keepsHistory = await keepsDurableHistory();
    const agentCard = createBureauAgentCard({
      ...source,
      security: options.security,
      durableHistory: keepsHistory,
      // A push notification is a projection of durable history: both must be composed.
      pushNotifications: keepsHistory && options.push !== undefined,
    });
    const requestHandler = createBureauA2ARequestHandler({
      workspaceAuthority: options.workspaceAuthority,
      agentName,
      card: () => ({ ...agentCard, supportedInterfaces: [], signatures: [] }),
      bureau: options.bureau,
      records: options.records,
      publicUrl,
      ledger: options.ledger,
      respond: options.respond,
      acceptsNewTasks: () => options.optedIn.includes(agentName),
      push: options.push,
      ...(options.runtime === undefined
        ? {}
        : { runtime: options.runtime, timers: options.runtime.timers }),
    });
    const handler = createA2AHandler({
      // Reads of a configuration never echo its credentials back.
      requestHandler: withRedactedPushConfigurations(requestHandler),
      agentCard,
      // The name is one path segment, encoded, so the route's decode recovers it exactly.
      publicUrl: `${publicUrl}${A2A_MOUNT_PREFIX}/${encodeURIComponent(agentName)}`,
      discoveryUrl: `${discoveryUrl}${A2A_MOUNT_PREFIX}/${encodeURIComponent(agentName)}`,
      tenant: options.bureau.id,
      authenticate: (request) =>
        users.get(request) ?? Response.json({ error: 'Unauthorized' }, { status: 401 }),
      ...(options.signing === undefined ? {} : { signing: options.signing }),
      ...(options.maxRequestBodyBytes === undefined
        ? {}
        : { maxRequestBodyBytes: options.maxRequestBodyBytes }),
    });
    handlers.set(agentName, { revision: source.definitionRevision, handler });
    return handler;
  }

  async function sharedWith(principal: Principal): Promise<readonly A2ADirectoryAgent[]> {
    const withheld = await options.withheldFrom?.(principal);
    return (options.shared?.() ?? []).filter((agent) => withheld?.has(agent.catalogName) !== true);
  }

  return {
    pathPrefix: A2A_MOUNT_PREFIX,
    isPublicPath: (pathname) => PUBLIC_ROUTE.test(pathname) || pathname === A2A_DIRECTORY_PATH,
    async fetch(request, context) {
      const pathname = new URL(request.url).pathname;
      if (pathname === A2A_DIRECTORY_PATH) {
        if (
          options.shared === undefined ||
          (request.method !== 'GET' && request.method !== 'HEAD')
        ) {
          return notFound();
        }
        await options.optedIn.ready;
        const keepsHistory = await keepsDurableHistory();
        return Response.json(
          createA2ADirectoryCard({
            publicUrl,
            tenant: options.bureau.id,
            pushNotifications: keepsHistory && options.push !== undefined,
            agents: await sharedWith(context.principal),
          }),
          // The agents shared change live, so a copy of the directory is never reused unchecked.
          { headers: { 'Cache-Control': 'no-cache' } },
        );
      }
      const agentName = agentOf(pathname);
      if (agentName === undefined) return notFound();
      await options.optedIn.ready;
      if ((await options.withheldFrom?.(context.principal))?.has(agentName) === true) {
        return notFound();
      }
      const optedIn = options.optedIn.includes(agentName);
      // An opted-out agent's tombstone serves its remaining tasks, never its card.
      if (!optedIn && (PUBLIC_ROUTE.test(pathname) || !(await options.hasTasks(agentName)))) {
        return notFound();
      }
      const handler = await handlerOf(agentName, optedIn);
      if (handler === undefined) return notFound();
      // Without signing there is no key to serve; the kit would read the path as JSON-RPC.
      if (options.signing === undefined && pathname.endsWith('/.well-known/jwks.json')) {
        return notFound();
      }
      if (!PUBLIC_ROUTE.test(pathname)) {
        if (options.security !== undefined && context.principal.method !== 'api-key') {
          return credentialRequired();
        }
        if (ownerOfPrincipal(context.principal) === undefined) {
          return Response.json(
            { error: 'Serving A2A requires an API-key or local caller' },
            { status: 403 },
          );
        }
        users.set(request, new BureauA2AUser(context.principal));
      }
      return handler(request);
    },
  };
}
