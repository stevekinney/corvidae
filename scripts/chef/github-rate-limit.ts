// Chef GitHub rate limits (COR-3004): every Chef `gh api` read asks for the response headers, so a
// provider rate limit is recognized as one and carries the provider's own retry time. The error
// ends whatever loop made the read: nothing retries inside the window, dispatches, or approves.
//
// This module is a library; it has no command line.

import type { RawCommandTransport } from './evidence-provider.ts';
import type { Runner } from './process-runner.ts';

export class GitHubRateLimitError extends Error {
  constructor(
    readonly status: number,
    /** When GitHub says to try again; absent when it gave no usable time. */
    readonly retryAt: Date | undefined,
  ) {
    super(
      `GitHub API rate limit (HTTP ${status}): ${
        retryAt === undefined
          ? 'GitHub gave no usable retry time; wait before running this again.'
          : `retry after ${retryAt.toISOString()}.`
      } Reads stop here; no retry, dispatch or approval follows.`,
    );
    this.name = 'GitHubRateLimitError';
  }
}

/** `gh api` calls that answer with JSON; an artifact download answers with bytes and is left alone. */
const readsJson = (argv: string[]): boolean =>
  argv[0] === 'gh' && argv[1] === 'api' && argv.at(-1)?.endsWith('/zip') !== true;

/** `argv` asking for response headers; the endpoint stays the last argument. */
function withHeaders(argv: string[]): string[] {
  return !readsJson(argv) || argv.includes('--include')
    ? argv
    : ['gh', 'api', '--include', ...argv.slice(2)];
}

interface Included {
  status: number | undefined;
  headers: Map<string, string>;
  body: string;
}

/** Splits the output of `gh api --include`; output with no status line is all body. */
function splitIncluded(output: string): Included {
  const status = /^HTTP\/[\d.]+ (\d{3})/.exec(output)?.[1];
  const end = /\r?\n\r?\n/.exec(output);
  if (status === undefined || end === null)
    return { status: undefined, headers: new Map(), body: output };
  const headers = new Map<string, string>();
  for (const line of output.slice(0, end.index).split(/\r?\n/).slice(1)) {
    const separator = line.indexOf(':');
    if (separator > 0)
      headers.set(line.slice(0, separator).toLowerCase(), line.slice(separator + 1).trim());
  }
  return { status: Number(status), headers, body: output.slice(end.index + end[0].length) };
}

const wholeNumber = (value: string | undefined): number | undefined =>
  value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;

/** A date from provider metadata, or nothing when it is outside what a date can hold. */
function dateOf(milliseconds: number | undefined): Date | undefined {
  if (milliseconds === undefined) return undefined;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** The rate limit a failed response reports, or nothing when it failed for another reason. */
function rateLimitOf(
  response: Included,
  stderr: string,
  now: number,
): GitHubRateLimitError | undefined {
  const status = response.status ?? Number(/\(HTTP (\d{3})\)/.exec(stderr)?.[1]);
  if (status !== 403 && status !== 429) return undefined;
  const retryAfter = response.headers.get('retry-after');
  const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
  if (
    status === 403 &&
    !exhausted &&
    retryAfter === undefined &&
    !/rate limit/i.test(`${response.body}\n${stderr}`)
  )
    return undefined;
  const seconds = wholeNumber(retryAfter);
  const reset = exhausted ? wholeNumber(response.headers.get('x-ratelimit-reset')) : undefined;
  return new GitHubRateLimitError(
    status,
    retryAfter === undefined
      ? dateOf(reset === undefined ? undefined : reset * 1000)
      : dateOf(seconds === undefined ? undefined : now + seconds * 1000),
  );
}

/** The response without its headers. Throws `GitHubRateLimitError` for a rate-limited failure. */
function readBody(code: number, stdout: string, stderr: string, now: () => number): string {
  const response = splitIncluded(stdout);
  if (code !== 0) {
    const limit = rateLimitOf(response, stderr, now());
    if (limit !== undefined) throw limit;
  }
  return response.body;
}

/** `runner` whose `gh api` reads throw `GitHubRateLimitError` when the provider limits them. */
export function rateLimitedRunner(runner: Runner, now: () => number = Date.now): Runner {
  return (command, options) => {
    if (command[0] !== 'gh' || command[1] !== 'api') return runner(command, options);
    const result = runner(withHeaders(command), options);
    const stdout = readBody(result.code, result.stdout, result.stderr, now);
    return { ...result, stdout };
  };
}

/** `raw` whose `gh api` reads throw `GitHubRateLimitError` when the provider limits them. */
export function rateLimitedRaw(
  raw: RawCommandTransport,
  now: () => number = Date.now,
): RawCommandTransport {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return {
    run(argv) {
      if (argv[0] !== 'gh' || argv[1] !== 'api') return raw.run(argv);
      const result = raw.run(withHeaders(argv));
      if (!readsJson(argv)) {
        // Artifact bytes are returned untouched; only a failure is read as text.
        if (result.exitCode !== 0)
          readBody(result.exitCode, decode(result.stdout), decode(result.stderr), now);
        return result;
      }
      const body = readBody(result.exitCode, decode(result.stdout), decode(result.stderr), now);
      return { ...result, stdout: new TextEncoder().encode(body) };
    },
  };
}
