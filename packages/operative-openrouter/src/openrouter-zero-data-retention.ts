/**
 * The catalog of models with a zero-data-retention endpoint. Both lists it reads are untrusted:
 * their size is bounded, their shape checked, and none of their text reaches an error.
 */
import { deepFreeze, type BackendDescriptor } from '@lostgradient/operative/provider-kit';

import { isModelList, openRouterRowsFromModels } from './openrouter-rows.ts';
import { OPENROUTER_BASE_URL, type OpenRouterFetch } from './openrouter-types.ts';

/** The most bytes either list may be. Both were near 1.3 MB on 2026-12-23. */
const MAXIMUM_LIST_BYTES = 16 * 1024 * 1024;

/** Why {@link OpenRouterCatalogError} was thrown. */
export type OpenRouterCatalogFailure =
  'aborted' | 'request-failed' | 'response-too-large' | 'malformed-response';

const FAILURES: Record<OpenRouterCatalogFailure, string> = {
  aborted: 'the read was aborted',
  'request-failed': 'the request failed',
  'response-too-large': 'the response was too large',
  'malformed-response': 'the response was not the expected list',
};

/** Thrown when the list of zero-data-retention models cannot be read. No rows come with it. */
export class OpenRouterCatalogError extends Error {
  override readonly name = 'OpenRouterCatalogError';
  /** What went wrong. */
  readonly reason: OpenRouterCatalogFailure;

  constructor(reason: OpenRouterCatalogFailure) {
    super(
      `[provider:openrouter] the zero-data-retention catalog is unavailable: ${FAILURES[reason]}`,
    );
    this.reason = reason;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** What a model's zero-data-retention endpoints support, any one of them counting. */
interface EndpointSupport {
  tools: boolean;
  parallelTools: boolean;
  structuredOutput: boolean;
}

/**
 * The support of each model with a zero-data-retention endpoint. A record that names no model,
 * lists no parameters or does not say whether it uses Safety Retention is left out, and so is one
 * that does: such an endpoint may keep prompts. A list with no well-formed record is malformed.
 */
function supportOf(body: unknown): ReadonlyMap<string, EndpointSupport> {
  const data = isRecord(body) ? body['data'] : undefined;
  if (!Array.isArray(data)) throw new OpenRouterCatalogError('malformed-response');
  const support = new Map<string, EndpointSupport>();
  let wellFormed = 0;
  for (const record of data as readonly unknown[]) {
    if (!isRecord(record)) continue;
    const model = record['model_id'];
    const parameters = record['supported_parameters'];
    const safetyRetention = record['safety_retention'];
    if (typeof model !== 'string' || model === '' || !Array.isArray(parameters)) continue;
    if (typeof safetyRetention !== 'boolean') continue;
    wellFormed += 1;
    if (safetyRetention) continue;
    const found = support.get(model) ?? {
      tools: false,
      parallelTools: false,
      structuredOutput: false,
    };
    const tools = parameters.includes('tools');
    found.tools ||= tools;
    found.parallelTools ||= tools && parameters.includes('parallel_tool_calls');
    found.structuredOutput ||=
      parameters.includes('structured_outputs') || parameters.includes('response_format');
    support.set(model, found);
  }
  if (wellFormed === 0) throw new OpenRouterCatalogError('malformed-response');
  return support;
}

/** Reads a response's JSON, stopping as soon as it passes {@link MAXIMUM_LIST_BYTES}. */
async function readList(response: Response): Promise<unknown> {
  if (response.body === null) throw new OpenRouterCatalogError('malformed-response');
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  // Leaving the loop by a throw cancels the body.
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAXIMUM_LIST_BYTES) throw new OpenRouterCatalogError('response-too-large');
    text += decoder.decode(chunk, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    // The parser's message quotes the text, so it is not kept.
    throw new OpenRouterCatalogError('malformed-response');
  }
}

async function getList(
  fetch: OpenRouterFetch,
  path: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const response = await fetch(`${OPENROUTER_BASE_URL}${path}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new OpenRouterCatalogError('request-failed');
  return readList(response);
}

/**
 * The rows of the models that have a zero-data-retention endpoint, from `GET /api/v1/models`
 * narrowed by `GET /api/v1/endpoints/zdr`, neither of which needs a key. Tool and
 * structured-output support is read from those endpoints alone. Every failure to read either list
 * is an {@link OpenRouterCatalogError}; built-in rows are never returned.
 */
export async function fetchZeroDataRetentionRows(
  fetch: OpenRouterFetch,
  signal: AbortSignal | undefined,
): Promise<readonly BackendDescriptor[]> {
  if (signal?.aborted) throw new OpenRouterCatalogError('aborted');
  let onAbort: (() => void) | undefined;
  // An injected `fetch` may ignore the signal, so the wait is raced against it.
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new OpenRouterCatalogError('aborted'));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const [models, endpoints] = await Promise.race([
      Promise.all([getList(fetch, '/models', signal), getList(fetch, '/endpoints/zdr', signal)]),
      aborted,
    ]);
    if (!isModelList(models)) throw new OpenRouterCatalogError('malformed-response');
    const support = supportOf(endpoints);
    const rows = openRouterRowsFromModels(models).rows.flatMap((row) => {
      const found = support.get(row.model);
      return found === undefined ? [] : [deepFreeze({ ...row, ...found })];
    });
    return Object.freeze(rows);
  } catch (error) {
    if (error instanceof OpenRouterCatalogError) throw error;
    throw new OpenRouterCatalogError(signal?.aborted ? 'aborted' : 'request-failed');
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  }
}
