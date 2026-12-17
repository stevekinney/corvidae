/**
 * The Cinder MCP server inside the `cinder` Worker: `POST /mcp` serves the tools, and
 * `GET /mcp/server-card` describes the server. Every other path belongs to the static site.
 */

import { createOperationHandler } from '@lostgradient/backchannel';
import { createOperationMcpMount } from '@lostgradient/backchannel-mcp';

import { componentKnowledge, decisionKnowledge } from './component-packages.ts';
import {
  GUIDANCE_INDEX_PATH,
  guidanceIndexSchema,
  guidanceTopicPath,
  guidanceTopicSchema,
  TOKENS_PATH,
  tokensDocumentSchema,
} from './guidance-asset.ts';
import {
  KNOWLEDGE_DIRECTORY,
  KNOWLEDGE_PACKAGES_PATH,
  knowledgeAssetPath,
  knowledgeAssetSchema,
  knowledgePackagesSchema,
} from './knowledge-asset.ts';
import { knowledgeOperations, TOOL_NAMES, type KnowledgeHost } from './operations.ts';
import { originAllowed } from './origin-policy.ts';
import { TokenKnowledge } from './token-knowledge.ts';

export type AssetBinding = { fetch(request: Request): Promise<Response> };

const MCP_PATH = '/mcp';
export const SERVER_CARD_PATH = '/mcp/server-card';

export const SERVER_NAME = 'cinder';
const SERVER_VERSION = '0.1.0';
const SERVER_TITLE = 'Cinder components';

/** The two protocol revisions the mount serves: its modern lane and its stateless legacy lane. */
export const PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25'] as const;

/** No call carries more than a few identifiers, so a request body past this is refused as too large. */
export const MAXIMUM_REQUEST_BYTES = 16_384;

/** What the instructions and the server card both say of how current the answers are. */
const ANSWERS_DESCRIBE_MAIN =
  "The answers describe the main branch of Cinder's repository, which may be newer than the publishedVersion each result names.";

const SERVER_INSTRUCTIONS =
  'Cinder is a Svelte component library, with Chat, Editor and Terminal packages. Before you build or hand-write an interface element, look the component up. ' +
  'Call search_components with the job in plain words, read the best match with get_component, and call compare_components when two components seem to fit. ' +
  'Import each component from the specifier its result names, under the export name it names, and never from a guess. ' +
  'When no component fits, say so before you build one by hand. ' +
  'Call get_guidance with no topic to list the topics of how Cinder composes an interface, and with one topic to read it, before you lay out a page or write its copy. ' +
  'Call find_tokens with the job in plain words, such as "muted text", to learn which token to use and its light and dark values, rather than writing a color or a length by hand. ' +
  'When Loupe reports a finding with a rule ID such as UI-279, call get_rule_guidance with it to learn whether Cinder already handles the rule, through a named option, or leaves it to the page; get_component lists the claims of one component. ' +
  'get_component and get_rule_guidance also list the decisions the owner already settled about a component or a rule: do not re-open one or report it as a defect, and call list_decisions, filtered by kind when you like, for the ones that name no component. ' +
  'find_tokens lists, for each token, the components that read it and what it resolves to in pixels, so check them before you change a shared token. ' +
  ANSWERS_DESCRIBE_MAIN;

/** The tool names the server publishes, in the order it lists them. */
export function toolNames(): string[] {
  return knowledgeOperations.map((operation) => TOOL_NAMES[operation.name]!);
}

/** One knowledge asset, read through the asset binding: no request from outside reaches them. */
async function fetchAsset(
  assets: AssetBinding,
  path: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const response = await assets.fetch(
    new Request(new URL(path, 'https://assets.invalid'), signal === undefined ? {} : { signal }),
  );
  if (!response.ok) {
    // The build writes an asset for every component of the manifest it bundled: a miss is a
    // broken deployment, answered as an internal error the caller cannot act on.
    throw new Error(`the knowledge asset ${path} answered ${response.status}`);
  }
  return response.json();
}

/** The host the tools run against, reading the build's assets through `assets`. */
function createAssetHost(assets: AssetBinding): KnowledgeHost {
  return {
    knowledge: componentKnowledge(),
    decisions: decisionKnowledge(),
    readAsset: async (component, signal) =>
      knowledgeAssetSchema.parse(
        await fetchAsset(assets, knowledgeAssetPath(component.package, component.id), signal),
      ),
    // None of these changes within a deployment, so one read serves the isolate; a failed read
    // is tried again by the next call.
    publishedVersions: readOnce(
      async () =>
        new Map(
          knowledgePackagesSchema
            .parse(await fetchAsset(assets, KNOWLEDGE_PACKAGES_PATH, undefined))
            .packages.map(({ name, publishedVersion }) => [name, publishedVersion]),
        ),
    ),
    guidanceIndex: readOnce(
      async () =>
        guidanceIndexSchema.parse(await fetchAsset(assets, GUIDANCE_INDEX_PATH, undefined)).topics,
    ),
    // A topic is read only after the index has named it, so a caller's text never builds a path.
    guidanceTopic: async (topic, signal) =>
      guidanceTopicSchema.parse(await fetchAsset(assets, guidanceTopicPath(topic), signal)),
    tokens: readOnce(
      async () =>
        new TokenKnowledge(
          tokensDocumentSchema.parse(await fetchAsset(assets, TOKENS_PATH, undefined)),
        ),
    ),
  };
}

/** A read that runs once and serves every later call, and runs again after a call that failed. */
function readOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    const current = (pending ??= load());
    current.catch(() => {
      if (pending === current) pending = undefined;
    });
    return current;
  };
}

/** The operation handler that serves the tools on `/mcp`, over `host`. */
export function createKnowledgeHandler(
  host: KnowledgeHost,
): (request: Request) => Promise<Response> {
  return createOperationHandler({
    operations: knowledgeOperations,
    host,
    mounts: [
      createOperationMcpMount({
        pathPrefix: MCP_PATH,
        serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
        instructions: SERVER_INSTRUCTIONS,
        toolNames: TOOL_NAMES,
        maxBodyBytes: MAXIMUM_REQUEST_BYTES,
      }),
    ],
  });
}

const handlers = new WeakMap<AssetBinding, (request: Request) => Promise<Response>>();

function handlerFor(assets: AssetBinding): (request: Request) => Promise<Response> {
  let handler = handlers.get(assets);
  if (handler === undefined) {
    handler = createKnowledgeHandler(createAssetHost(assets));
    handlers.set(assets, handler);
  }
  return handler;
}

/**
 * The server card: what a client or a directory reads to find the server. The MCP SDK ships no
 * type for it, so it holds only what a client needs to connect: the server's name, title and
 * version, how current its answers are, the endpoint, the protocol versions it negotiates and the
 * tools it serves.
 */
function serverCard(requestUrl: URL) {
  return {
    name: SERVER_NAME,
    title: SERVER_TITLE,
    version: SERVER_VERSION,
    description: `Cinder's component knowledge for coding agents. ${ANSWERS_DESCRIBE_MAIN}`,
    endpoint: new URL(MCP_PATH, requestUrl).href,
    protocolVersions: [...PROTOCOL_VERSIONS],
    tools: toolNames(),
  };
}

function methodNotAllowed(allow: string): Response {
  return new Response(null, { status: 405, headers: { allow } });
}

function forbiddenOrigin(): Response {
  return Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Origin not allowed' } },
    { status: 403 },
  );
}

/**
 * Whether `pathname` names the knowledge assets' directory or anything in it, however it is
 * spelled: the asset service answers the encoded, the doubled-slash and the differently cased
 * forms of a path that names a file it holds, so each is refused alike.
 */
function isKnowledgePath(pathname: string): boolean {
  let decoded = pathname;
  for (let round = 0; round < 3; round += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  const normalized = decoded
    .toLowerCase()
    .replaceAll('\\', '/')
    .replace(/\/{2,}/gu, '/');
  return normalized === KNOWLEDGE_DIRECTORY || normalized.startsWith(`${KNOWLEDGE_DIRECTORY}/`);
}

/**
 * Answer a request for the MCP server, or `undefined` when the path is not the server's and the
 * static site should answer it. The knowledge assets are the server's own data: a direct request
 * for one is answered 404, and only the tools read them, through the asset binding.
 */
export async function handleMcpRequest(
  request: Request,
  assets: AssetBinding,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (isKnowledgePath(url.pathname)) return new Response('Not found', { status: 404 });
  if (url.pathname === SERVER_CARD_PATH) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
    return Response.json(serverCard(url), { headers: { 'cache-control': 'public, max-age=300' } });
  }
  if (url.pathname !== MCP_PATH) return undefined;
  if (!originAllowed(request.headers.get('origin'))) return forbiddenOrigin();
  return handlerFor(assets)(request);
}
