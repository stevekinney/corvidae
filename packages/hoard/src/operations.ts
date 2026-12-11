/** The portable object-store contract. */

export type ListedObject = {
  readonly key: string;
  readonly etag: string;
  readonly size: number;
};

export type ListedPage = {
  readonly objects: readonly ListedObject[];
  readonly nextContinuationToken?: string | undefined;
};

export type ObjectWriteCondition =
  { readonly kind: 'absent' } | { readonly kind: 'etag'; readonly etag: string };

/** Operations available on both S3-compatible stores and Cloudflare R2 bindings. */
export interface ObjectStoreOperations {
  list(prefix: string, continuationToken?: string): Promise<ListedPage>;
  read(key: string): Promise<{ readonly bytes: Uint8Array; readonly etag: string } | undefined>;
  put(
    key: string,
    bytes: Uint8Array,
    condition: ObjectWriteCondition,
  ): Promise<
    | { readonly outcome: 'written'; readonly etag?: string | undefined }
    | { readonly outcome: 'refused' }
  >;
}

/** The S3-specific extension. Cloudflare R2 deliberately does not implement conditional delete. */
export interface S3ObjectStoreOperations extends ObjectStoreOperations {
  remove(key: string, etag: string): Promise<'removed' | 'refused'>;
}

/** A redacted error from an object-store request. It contains no request URL or credentials. */
export class ObjectStoreError extends Error {
  override readonly name = 'ObjectStoreError';
  readonly code: string;
  readonly status: number | undefined;
  constructor(code: string, status: number | undefined, operation?: string, key?: string) {
    const subject =
      operation === undefined || key === undefined
        ? 'request'
        : `${operation} ${safeObjectKey(key)}`;
    super(`The object store ${subject} failed (${code}).`);
    this.code = code;
    this.status = status;
  }
}

export function failure(
  status: number,
  code = `HTTP${status}`,
  operation?: string,
  key?: string,
): ObjectStoreError {
  return new ObjectStoreError(code, status, operation, key);
}

function safeObjectKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._/-]/g, '_');
}

function errorCode(error: unknown): string {
  const candidates: unknown[] =
    typeof error === 'object' && error !== null
      ? [(error as { code?: unknown }).code, (error as { name?: unknown }).name]
      : [];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(candidate)) return candidate;
  }
  return 'unknown';
}

/** How a retried request waits and how often it is retried. */
export type RetryOptions = {
  /** Retries after the first attempt, a whole number from 0 to 10. Defaults to 3. */
  readonly maximumRetries?: number;
  /** Waits before retry number `retry` (1 for the first retry). Tests inject one that resolves at once. */
  readonly delay?: (retry: number) => Promise<void>;
};

export type RetryPolicy = {
  readonly maximumRetries: number;
  readonly delay: (retry: number) => Promise<void>;
};

const DEFAULT_MAXIMUM_RETRIES = 3;
const MAXIMUM_RETRIES_LIMIT = 10;

function backoff(retry: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.min(100 * 2 ** (retry - 1), 2_000));
  });
}

export function retryPolicy(options: RetryOptions | undefined): RetryPolicy {
  const maximumRetries = options?.maximumRetries ?? DEFAULT_MAXIMUM_RETRIES;
  if (
    !Number.isInteger(maximumRetries) ||
    maximumRetries < 0 ||
    maximumRetries > MAXIMUM_RETRIES_LIMIT
  ) {
    throw new TypeError('maximumRetries must be a whole number from 0 to 10.');
  }
  return { maximumRetries, delay: options?.delay ?? backoff };
}

/**
 * Whether a failure is transient: a network error (any error that is not already an
 * `ObjectStoreError`), a 5xx, or a 429. A 4xx other than 429 and every error Hoard raised itself
 * is final.
 */
export function isTransient(error: unknown): boolean {
  if (error instanceof ObjectStoreError) {
    return error.status !== undefined && (error.status === 429 || error.status >= 500);
  }
  return true;
}

/** Run a request whose re-issue is safe, retrying a transient failure up to the policy's limit. */
export async function retrying<T>(policy: RetryPolicy, run: () => Promise<T>): Promise<T> {
  for (let retry = 1; ; retry += 1) {
    try {
      return await run();
    } catch (error) {
      if (retry > policy.maximumRetries || !isTransient(error)) throw error;
      await policy.delay(retry);
    }
  }
}

export async function guarded<T>(
  operation: string,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ObjectStoreError) throw error;
    throw new ObjectStoreError(errorCode(error), undefined, operation, key);
  }
}
