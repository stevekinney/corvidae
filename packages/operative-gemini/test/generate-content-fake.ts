/**
 * A fake `fetch` for the Gemini `generateContent` endpoints, so a test drives the real
 * `@google/genai` client and the adapter over it. A script is one response, in the vendor's terms;
 * the fake serves it whole or as server-sent events, by the endpoint the SDK calls. The SDK reads
 * the global `fetch`, so {@link installFetch} replaces it until the current test finishes.
 */
import { GoogleGenAI } from '@google/genai';
import { onTestFinished } from 'bun:test';

export interface VendorUsage {
  readonly prompt: number;
  readonly candidates: number;
  readonly total?: number | undefined;
  readonly extra?: Record<string, number> | undefined;
}

/** One `generateContent` response. */
export interface GenerateScript {
  readonly parts?: readonly Record<string, unknown>[] | undefined;
  /** The candidate's `finishReason`; `undefined` leaves it off the wire. */
  readonly finishReason?: string | undefined;
  readonly usage?: VendorUsage | undefined;
  /** A top-level `promptFeedback`, with no candidates when `parts` is also left out. */
  readonly promptFeedback?: Record<string, unknown> | undefined;
  /** Serve no candidates at all (an empty `candidates` array). */
  readonly noCandidates?: boolean | undefined;
  /** Streamed only: the stream resets its socket after the chunks, instead of closing. */
  readonly resetAfterChunks?: boolean | undefined;
  /** Streamed only: chunks to serve as-is. */
  readonly rawChunks?: readonly unknown[] | undefined;
}

export function functionCall(name: string, args: Record<string, unknown>) {
  return { functionCall: { name, args } };
}

export function textPart(text: string) {
  return { text };
}

function wireUsage(usage: VendorUsage) {
  return {
    promptTokenCount: usage.prompt,
    candidatesTokenCount: usage.candidates,
    totalTokenCount: usage.total ?? usage.prompt + usage.candidates,
    ...usage.extra,
  };
}

function bodyOf(script: GenerateScript, parts: readonly Record<string, unknown>[] | undefined) {
  const hasCandidate = !script.noCandidates && (parts !== undefined || script.finishReason);
  return {
    ...(hasCandidate
      ? {
          candidates: [
            {
              ...(parts === undefined ? {} : { content: { role: 'model', parts } }),
              ...(script.finishReason === undefined ? {} : { finishReason: script.finishReason }),
              index: 0,
            },
          ],
        }
      : script.noCandidates
        ? { candidates: [] }
        : {}),
    ...(script.promptFeedback === undefined ? {} : { promptFeedback: script.promptFeedback }),
    ...(script.usage === undefined ? {} : { usageMetadata: wireUsage(script.usage) }),
  };
}

function streamChunks(script: GenerateScript): unknown[] {
  if (script.rawChunks !== undefined) return [...script.rawChunks];
  const parts = script.parts ?? [];
  // Text arrives in pieces; the last chunk carries the finish reason and the usage.
  const leading = parts.map((part) => ({
    candidates: [{ content: { role: 'model', parts: [part] }, index: 0 }],
  }));
  const last = bodyOf({ ...script, parts: undefined }, undefined);
  return Object.keys(last).length === 0 ? leading : [...leading, last];
}

function serverSentEvents(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('');
}

/** A `fetch` that answers each request with the next script, whole or streamed. */
export function servingScripts(scripts: readonly GenerateScript[]) {
  const queue = [...scripts];
  const requests: Array<{ url: string; signal: AbortSignal | undefined }> = [];
  const serve = async (input: unknown, init?: { body?: unknown; signal?: unknown }) => {
    const script = queue.shift();
    const url = String(
      typeof input === 'object' && input !== null && 'url' in input
        ? (input as { url: string }).url
        : input,
    );
    requests.push({ url, signal: init?.signal as AbortSignal | undefined });
    if (script === undefined) throw new Error('the fake fetch ran out of scripted responses');
    if (!url.includes(':streamGenerateContent')) return Response.json(bodyOf(script, script.parts));
    const chunks = streamChunks(script);
    const text = serverSentEvents(chunks);
    if (script.resetAfterChunks) {
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(text));
          },
          pull(controller) {
            controller.error(new Error('socket reset'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  };
  return Object.assign(serve, { requests });
}

const originalFetch = globalThis.fetch;

/**
 * Makes the SDK's requests go to `serving` until the current test finishes. Call it inside a test.
 *
 * The restore is registered per test, not as a hook of this module: Bun runs a package's test files
 * in one process and evaluates a shared module once, so a module-level hook belongs only to the
 * first file that imports it, and every later file would leave the fake installed.
 */
export function installFetch(serving: ReturnType<typeof servingScripts>): void {
  globalThis.fetch = serving as unknown as typeof fetch;
  // Always the real `fetch`, so a test that installs twice restores it whatever order these run in.
  onTestFinished(() => {
    globalThis.fetch = originalFetch;
  });
}

export function geminiClient() {
  return new GoogleGenAI({ apiKey: 'test', httpOptions: { baseUrl: 'http://fake.invalid' } });
}
