/**
 * The catalog of models with a zero-data-retention endpoint. Both lists it reads are untrusted:
 * their size is bounded, their shape checked, and none of their text reaches an error.
 */
import { deepFreeze, type BackendDescriptor } from '@lostgradient/operative/provider-kit';

import { openRouterRowsFromModels } from './openrouter-rows.ts';
import { OPENROUTER_BASE_URL, type OpenRouterFetch } from './openrouter-types.ts';
import { refusesZeroDataRetentionModel } from './openrouter-zero-data-retention-request.ts';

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
  /** Identifies this error by name, for callers that cannot use `instanceof`. */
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

/** What a model's qualifying endpoints offer. */
interface EndpointOffer {
  /** Support any one endpoint has. */
  tools: boolean;
  parallelTools: boolean;
  structuredOutput: boolean;
  /** Limits every endpoint has, so that a request routed to any of them fits. */
  contextLength: number;
  maximumOutputTokens: number;
  /** The whole price list of the endpoint whose prompt and completion prices sum lowest. */
  pricing: Record<string, unknown>;
  price: number;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** A price as OpenRouter writes it, a string of dollars per token, or `NaN`. */
function priceOf(value: unknown): number {
  if (typeof value !== 'string' || value.trim() === '') return Number.NaN;
  const price = Number(value);
  return price >= 0 ? price : Number.NaN;
}

/**
 * What one well-formed record offers, under its model. A record is well formed when it names a
 * model, lists its parameters, says whether it uses Safety Retention, and states its context
 * window and prices.
 */
function offerOf(
  record: unknown,
): { model: string; safetyRetention: boolean; offer: EndpointOffer } | undefined {
  if (!isRecord(record)) return undefined;
  const model = record['model_id'];
  const parameters = record['supported_parameters'];
  const safetyRetention = record['safety_retention'];
  const contextLength = record['context_length'];
  const completion = record['max_completion_tokens'];
  const pricing = record['pricing'];
  if (typeof model !== 'string' || model === '' || !Array.isArray(parameters)) return undefined;
  if (typeof safetyRetention !== 'boolean') return undefined;
  if (!positiveInteger(contextLength) || !isRecord(pricing)) return undefined;
  const price = priceOf(pricing['prompt']) + priceOf(pricing['completion']);
  if (Number.isNaN(price)) return undefined;
  const tools = parameters.includes('tools');
  return {
    model,
    safetyRetention,
    offer: {
      tools,
      parallelTools: tools && parameters.includes('parallel_tool_calls'),
      structuredOutput:
        parameters.includes('structured_outputs') || parameters.includes('response_format'),
      contextLength,
      maximumOutputTokens: positiveInteger(completion)
        ? Math.min(completion, contextLength)
        : contextLength,
      pricing,
      price,
    },
  };
}

function combined(first: EndpointOffer, second: EndpointOffer): EndpointOffer {
  const cheaper = second.price < first.price ? second : first;
  return {
    tools: first.tools || second.tools,
    parallelTools: first.parallelTools || second.parallelTools,
    structuredOutput: first.structuredOutput || second.structuredOutput,
    contextLength: Math.min(first.contextLength, second.contextLength),
    maximumOutputTokens: Math.min(first.maximumOutputTokens, second.maximumOutputTokens),
    pricing: cheaper.pricing,
    price: cheaper.price,
  };
}

/**
 * The offer of each model with a zero-data-retention endpoint. A malformed record is left out, and
 * so is a Safety Retention one: such an endpoint may keep prompts. A list with no well-formed
 * record is malformed.
 */
function offersOf(body: unknown): ReadonlyMap<string, EndpointOffer> {
  const data = isRecord(body) ? body['data'] : undefined;
  if (!Array.isArray(data)) throw new OpenRouterCatalogError('malformed-response');
  const offers = new Map<string, EndpointOffer>();
  let wellFormed = 0;
  for (const record of data as readonly unknown[]) {
    const found = offerOf(record);
    if (found === undefined) continue;
    wellFormed += 1;
    if (found.safetyRetention) continue;
    const existing = offers.get(found.model);
    offers.set(found.model, existing === undefined ? found.offer : combined(existing, found.offer));
  }
  if (wellFormed === 0) throw new OpenRouterCatalogError('malformed-response');
  return offers;
}

/**
 * The rows of the listed models that have an offer and that a zero-data-retention request would
 * accept, with the offer's support, limits and price. No row takes a document: a request with one
 * is not sent.
 */
function offeredRows(
  models: unknown,
  offers: ReadonlyMap<string, EndpointOffer>,
): readonly BackendDescriptor[] {
  const data = isRecord(models) ? models['data'] : undefined;
  // A list that yields no row, empty or all malformed, was not read.
  if (!Array.isArray(data) || openRouterRowsFromModels(models).rows.length === 0) {
    throw new OpenRouterCatalogError('malformed-response');
  }
  const priced = (data as readonly unknown[]).flatMap((record) => {
    const id = isRecord(record) ? record['id'] : undefined;
    if (!isRecord(record) || typeof id !== 'string') return [];
    const offer = refusesZeroDataRetentionModel(id) ? undefined : offers.get(id);
    if (offer === undefined) return [];
    return [
      {
        ...record,
        context_length: offer.contextLength,
        pricing: offer.pricing,
        top_provider: { max_completion_tokens: offer.maximumOutputTokens },
      },
    ];
  });
  const rows = openRouterRowsFromModels({ data: priced }).rows.map((row) => {
    const { tools, parallelTools, structuredOutput } = offers.get(row.model)!;
    return deepFreeze({
      ...row,
      tools,
      parallelTools,
      structuredOutput,
      modalities: { ...row.modalities, document: { input: false, output: false, sourceForms: [] } },
      mimeFamilies: ['text', 'image'],
    } satisfies BackendDescriptor);
  });
  return Object.freeze(rows);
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
 * structured-output support, context window, output limit and price are read from those endpoints
 * alone. Every failure to read either list is an {@link OpenRouterCatalogError}; built-in rows are
 * never returned.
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
    return offeredRows(models, offersOf(endpoints));
  } catch (error) {
    if (error instanceof OpenRouterCatalogError) throw error;
    throw new OpenRouterCatalogError(signal?.aborted ? 'aborted' : 'request-failed');
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort);
  }
}
