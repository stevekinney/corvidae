/**
 * The scopes of Interborough's API (`src/lib/api-scopes.ts`) checked on the operations Interborough's
 * own pages call, beside the seven `/api` operations that check them in `api-routes.ts`
 * (decisions.md, "B11 after round 3": the ten are enforced on those routes and on the matching
 * Interborough operations).
 *
 * - The Bureau's management plane, `POST /bureau/jsonrpc`: each method in {@link BUREAU_METHOD_SCOPES}
 *   needs its scope, in a single request or in any entry of a batch.
 * - The Bureau's MCP tools, `POST /bureau/mcp`: a `tools/call` of a tool the same table names. A
 *   Bureau MCP tool is named by its operation, so one table serves both.
 * - Chat's AG-UI runs: `POST /bureau/ag-ui/agents/<name>/run` sends a message (`chats:write`), and
 *   `POST /bureau/ag-ui/runs/<run>/cancel` cancels a run (`runs:write`).
 * - The host's own settings routes: every write to `/host/plugins…` and `/host/providers…` needs
 *   `settings:write` ({@link refuseWritesWithoutScope}).
 *
 * The Bureau's other transports reach none of these operations: the methods the table names are
 * served over JSON-RPC on HTTP alone (only event subscriptions take the WebSocket or a plain HTTP
 * route), and the only ones the MCP mount exposes are reads, `bureau.tasks.cancel`,
 * `bureau.contexts.input` and `bureau.reviews.resolve`, which the table names. A2A, which a remote
 * agent reaches with its own key, is not one of Interborough's pages and is not checked here.
 *
 * The Bureau itself still serves every request as the local owner holding every Bureau scope; this
 * check stands in front of it. A session holding every scope, which is every session while
 * Interborough is single-user, is let through before its body is read. A refusal never reaches the
 * Bureau, and names the scope it lacked.
 *
 * @module scope-gate
 */
import { API_SCOPES, type ApiScope } from '~/src/lib/api-scopes.ts';
import type { ApiPrincipal } from './api-routes.ts';

/**
 * Every Bureau operation a scope gates, by the operation's name, which is its JSON-RPC method and
 * its MCP tool's name alike. An operation not named here needs no scope of Interborough's API.
 */
export const BUREAU_METHOD_SCOPES: ReadonlyMap<string, ApiScope> = new Map<string, ApiScope>([
  ['bureau.workflows.runs.list', 'runs:read'],
  ['bureau.workflows.runs.get', 'runs:read'],
  // COR-2424: the run page reads an instance's step history, which is as much a read of the run.
  ['bureau.workflows.runs.history', 'runs:read'],
  ['bureau.tasks.list', 'runs:read'],
  ['bureau.tasks.get', 'runs:read'],
  ['bureau.tasks.inspect', 'runs:read'],
  // A run's step timeline, for the run timeline panel and an MCP client: names and timings only.
  ['bureau.runs.timeline', 'runs:read'],
  // A fork compared with its source, for the run comparison panel and an MCP client: a read of two runs.
  ['bureau.runs.compare', 'runs:read'],
  // COR-2532: why a run failed, from what is stored about it: identifiers and guardrail names only.
  ['bureau.tasks.explain', 'runs:read'],
  // COR-2534: a model's longer explanation of a failed run: reading what is stored is a read of the
  // run, and writing one spends tokens and changes the task's record, so it is a write.
  ['bureau.tasks.explanation.get', 'runs:read'],
  ['bureau.tasks.explanation.generate', 'runs:write'],
  // COR-2113: every check result links to the run or goal it judged, so the list is a read of runs.
  ['bureau.checks.list', 'runs:read'],
  ['bureau.workflows.start', 'runs:write'],
  // COR-2424: running a failed run again from its failed step changes the run, as a start does.
  ['bureau.workflows.runs.retry', 'runs:write'],
  ['bureau.workflows.signal', 'runs:write'],
  ['bureau.tasks.cancel', 'runs:write'],
  ['bureau.contexts.input', 'chats:write'],
  ['bureau.contexts.steer', 'chats:write'],
  // COR-2296: replacing a chat's latest answer rewrites the chat.
  ['bureau.contexts.regenerate', 'chats:write'],
  ['bureau.reviews.resolve', 'reviews:write'],
  ['bureau.agents.list', 'agents:read'],
  ['bureau.agents.definitions.list', 'agents:read'],
  ['bureau.agents.definitions.get', 'agents:read'],
  ['bureau.schedules.list', 'schedules:read'],
  ['bureau.schedules.get', 'schedules:read'],
  ['bureau.schedules.missed', 'schedules:read'],
  ['bureau.schedules.create', 'schedules:write'],
  ['bureau.schedules.update', 'schedules:write'],
  ['bureau.schedules.pause', 'schedules:write'],
  ['bureau.schedules.resume', 'schedules:write'],
  ['bureau.schedules.skipnext', 'schedules:write'],
  ['bureau.schedules.unskip', 'schedules:write'],
  ['bureau.schedules.runnow', 'schedules:write'],
  ['bureau.schedules.cancel', 'schedules:write'],
  ['bureau.agents.definitions.create', 'agents:write'],
  ['bureau.agents.definitions.update', 'agents:write'],
  ['bureau.agents.definitions.addreference', 'agents:write'],
  ['bureau.agents.definitions.duplicate', 'agents:write'],
  ['bureau.agents.definitions.rename', 'agents:write'],
  // The impact preview uses the same authorization as the rename it describes.
  ['bureau.agents.definitions.renameimpact', 'agents:write'],
  ['bureau.agents.definitions.delete', 'agents:write'],
  ['bureau.agents.versions.restore', 'agents:write'],
  ['bureau.agents.overrides.update', 'agents:write'],
  ['bureau.agents.disable', 'agents:write'],
  ['bureau.agents.enable', 'agents:write'],
  ['bureau.hooks.create', 'hooks:write'],
  ['bureau.hooks.update', 'hooks:write'],
  ['bureau.hooks.delete', 'hooks:write'],
  ['bureau.hooks.secret.replace', 'hooks:write'],
  ['bureau.hooks.test', 'hooks:write'],
  ['bureau.hooks.draft.test', 'hooks:write'],
  ['bureau.hooks.deliveries.retry', 'hooks:write'],
  // COR-2181: a copy is a new hook the caller owns.
  ['bureau.hooks.duplicate', 'hooks:write'],
  ['bureau.settings.update', 'settings:write'],
  // COR-3235: the connection operations this host contributes (`connection-operations.ts`).
  ['interborough.connections.authorize', 'settings:write'],
  ['interborough.connections.disconnect', 'settings:write'],
  ['interborough.connections.grants.create', 'settings:write'],
  ['interborough.connections.grants.revoke', 'settings:write'],
  ['interborough.workers.pairing.create', 'settings:write'],
  ['interborough.workers.pairing.cancel', 'settings:write'],
  ['interborough.workers.revoke', 'settings:write'],
  // COR-3670: a read, for whoever may save the choice it offers.
  ['interborough.workers.choices', 'agents:write'],
  // COR-2188: cancelling the embedding switch changes what `memory.embedder` asked for.
  ['bureau.memory.embedding.cancel', 'settings:write'],
]);

/**
 * The Bureau operations that may write (they are `destructive`, or their last name segment is not a
 * read such as `get` or `list`) and that no scope of Interborough's API gates. They are unreviewed:
 * each was served before the gate classified writes explicitly (COR-2928), and whether a scope
 * should gate it is an owner decision, so none is a statement that the operation needs no scope.
 * Some may only read (`bureau.workflows.validate`); the name rule fails closed. An operation that
 * may write is either a key of {@link BUREAU_METHOD_SCOPES} or listed here, and
 * `scope-classification.test.ts` fails for one that is neither, so a new write never reaches the
 * browser unclassified (`bureau.agents.definitions.addreference` was served with no `agents:write`
 * row). Prefer a scope to a row here.
 */
export const BUREAU_UNSCOPED_MUTATIONS: ReadonlyMap<string, string> = new Map<string, string>(
  [
    'bureau.agents.try',
    'bureau.assets.uploads.abort',
    'bureau.assets.uploads.append',
    'bureau.assets.uploads.complete',
    'bureau.assets.uploads.create',
    'bureau.contexts.archive',
    'bureau.contexts.delete',
    'bureau.contexts.discardturn',
    'bureau.contexts.forgetgrants',
    'bureau.contexts.fork',
    'bureau.contexts.rename',
    'bureau.contexts.resumeturn',
    'bureau.contexts.retract',
    'bureau.contexts.share',
    'bureau.contexts.share.request',
    'bureau.contexts.share.request.resolve',
    'bureau.contexts.share.revoke',
    'bureau.contexts.unarchive',
    'bureau.contexts.window',
    'bureau.decisions.decide',
    'bureau.deployments.promote',
    'bureau.deployments.ramp',
    'bureau.deployments.rollback',
    'bureau.events.format',
    'bureau.goals.cancel',
    'bureau.goals.create',
    'bureau.goals.update',
    'bureau.goals.verdict',
    'bureau.health.attention',
    'bureau.hooks.deliveries',
    'bureau.memory.correct',
    'bureau.memory.embedding',
    'bureau.memory.export',
    'bureau.memory.forget',
    'bureau.memory.hold',
    'bureau.memory.hold.release',
    'bureau.memory.quarantine',
    'bureau.memory.quarantine.release',
    'bureau.memory.remember',
    'bureau.memory.share',
    'bureau.memory.share.revoke',
    'bureau.notifications.dismiss',
    'bureau.notifications.markread',
    'bureau.plugins.contributions',
    'bureau.tasks.respond',
    'bureau.workflows.concurrency',
    'bureau.workflows.create',
    'bureau.workflows.delete',
    'bureau.workflows.impact',
    'bureau.workflows.pause',
    'bureau.workflows.resume',
    'bureau.workflows.runs.cancel',
    'bureau.workflows.triggers.retry',
    'bureau.workflows.update',
    'bureau.workflows.validate',
  ].map((name) => [name, 'unreviewed: served before writes were classified explicitly (COR-2928)']),
);

/** The Bureau's JSON-RPC path, with the `/bureau` prefix removed. */
const JSON_RPC_PATH = '/jsonrpc';

/** The Bureau's MCP path, with the `/bureau` prefix removed. */
const MCP_PATH = '/mcp';

/** Chat's AG-UI routes that change something, with the `/bureau` prefix removed, and their scopes. */
const AG_UI_SCOPES: readonly { readonly pattern: RegExp; readonly scope: ApiScope }[] = [
  { pattern: /^\/ag-ui\/agents\/[^/]+\/run\/?$/u, scope: 'chats:write' },
  { pattern: /^\/ag-ui\/runs\/[^/]+\/cancel\/?$/u, scope: 'runs:write' },
];

/** The JSON-RPC error code Weft answers a `Forbidden` fault with. */
const FORBIDDEN_CODE = -32011;

/** Whether `principal` holds every scope, so nothing it asks for can be refused. */
function holdsEveryScope(principal: ApiPrincipal): boolean {
  return API_SCOPES.every((scope) => principal.scopes.has(scope));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The operation one JSON-RPC message names: its method, or the tool an MCP `tools/call` names. */
function operationOf(message: Record<string, unknown>, path: string): string | undefined {
  const method = message['method'];
  if (typeof method !== 'string') return undefined;
  if (path !== MCP_PATH) return method;
  if (method !== 'tools/call' || !isRecord(message['params'])) return undefined;
  const name = message['params']['name'];
  return typeof name === 'string' ? name : undefined;
}

/** The scope `principal` lacks for one JSON-RPC message, if it lacks one. */
function missingScopeOf(
  message: unknown,
  path: string,
  principal: ApiPrincipal,
): ApiScope | undefined {
  if (!isRecord(message)) return undefined;
  const operation = operationOf(message, path);
  if (operation === undefined) return undefined;
  const scope = BUREAU_METHOD_SCOPES.get(operation);
  return scope === undefined || principal.scopes.has(scope) ? undefined : scope;
}

/** A JSON-RPC error refusing one message, in the envelope Weft answers a `Forbidden` fault with. */
function forbiddenMessage(id: unknown, scope: ApiScope): Record<string, unknown> {
  const reason = `This session does not hold ${scope}.`;
  return {
    jsonrpc: '2.0',
    id: typeof id === 'string' || typeof id === 'number' ? id : null,
    error: {
      code: FORBIDDEN_CODE,
      message: reason,
      // `retryable` as every `Forbidden` fault says it: the session must hold the scope first.
      data: { reason, scope, weftCode: 'Forbidden', httpStatus: 403, retryable: false },
    },
  };
}

/** The refusal of a JSON-RPC request, or `undefined` when the principal may send all of it. */
function jsonRpcRefusal(
  body: unknown,
  path: string,
  principal: ApiPrincipal,
): Response | undefined {
  if (Array.isArray(body)) {
    const missing = body.map((message) => missingScopeOf(message, path, principal));
    const first = missing.find((scope) => scope !== undefined);
    if (first === undefined) return undefined;
    // A batch is answered whole: none of it reaches the Bureau when any entry may not, so a batch
    // never half-runs. Each request in it is refused with the scope it lacks, or the first one the
    // batch lacks; a notification gets no answer, as JSON-RPC has it.
    const answers = body.flatMap((message: unknown, index) =>
      isRecord(message) && Object.hasOwn(message, 'id')
        ? [forbiddenMessage(message['id'], missing[index] ?? first)]
        : [],
    );
    return answers.length === 0 ? new Response(null, { status: 204 }) : Response.json(answers);
  }
  const scope = missingScopeOf(body, path, principal);
  if (scope === undefined) return undefined;
  if (!isRecord(body) || !Object.hasOwn(body, 'id')) return new Response(null, { status: 204 });
  return Response.json(forbiddenMessage(body['id'], scope));
}

/** The answer to an AG-UI route the principal may not call. */
function routeRefusal(scope: ApiScope): Response {
  return Response.json(
    { error: 'forbidden', message: `This session does not hold ${scope}.`, scope },
    { status: 403 },
  );
}

/**
 * The refusal of a request to the Bureau that needs a scope `principal` does not hold, or
 * `undefined` to send it on. `request` is the Bureau's, with the `/bureau` prefix removed. Its body
 * is read from a clone, so the request itself is still unread when it goes on, and a body that is
 * not JSON goes on for the Bureau to answer.
 */
export async function bureauScopeRefusal(
  request: Request,
  principal: ApiPrincipal,
): Promise<Response | undefined> {
  if (holdsEveryScope(principal) || request.method !== 'POST') return undefined;
  const path = new URL(request.url).pathname;
  for (const { pattern, scope } of AG_UI_SCOPES) {
    if (pattern.test(path)) return principal.scopes.has(scope) ? undefined : routeRefusal(scope);
  }
  if (path !== JSON_RPC_PATH && path !== MCP_PATH) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(await request.clone().text()) as unknown;
  } catch {
    return undefined;
  }
  return jsonRpcRefusal(body, path, principal);
}

/** The host's request guard: a refusal, or `undefined` to serve the request. */
export type Refuse = (request: Request) => Response | undefined;

/** The methods that only read, which a write scope never gates. */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * The request guard `refuse` that also refuses a write, any method but `GET` or `HEAD`, from a
 * principal without `scope`: after the guard's own answer, the write is answered `403` with the
 * scope it lacks, and the route's handler, which asks the guard first, never runs. The host hands
 * it to its plugin and provider routes with `settings:write`.
 */
export function refuseWritesWithoutScope(
  refuse: Refuse,
  scope: ApiScope,
  principal: (request: Request) => ApiPrincipal,
): Refuse {
  return (request) => {
    const refusal = refuse(request);
    if (refusal !== undefined || READ_METHODS.has(request.method)) return refusal;
    return principal(request).scopes.has(scope) ? undefined : routeRefusal(scope);
  };
}
