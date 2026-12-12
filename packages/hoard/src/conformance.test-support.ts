/**
 * The Hoard conformance suite for an S3-compatible endpoint. Cloudflare R2's S3 endpoint
 * (`https://<account>.r2.cloudflarestorage.com`, region `auto`) is the certified target.
 *
 * The suite is a list of named cases, free of any test framework, so the in-process test and the
 * live script (`scripts/conformance.ts`) run the same code. Every failure is injected by wrapping
 * `fetch`, which works against a real endpoint as well as the test server, and every key lives
 * under one per-run prefix that `cleanup` empties.
 */

import { strict as assert } from 'node:assert';

import { checksumSha256 } from './checksum.ts';
import {
  abortIncompleteUploads,
  abortMultipartUpload,
  completeMultipartUpload,
  listIncompleteUploads,
  presignObjectDownload,
  startMultipartUpload,
  uploadPart,
} from './multipart.ts';
import { failure, ObjectStoreError, retrying, retryPolicy } from './operations.ts';
import { createSigV4Presigner, type ObjectPresigner } from './presign.ts';
import { createS3ObjectOperations, errorCodeFromBody } from './s3.ts';

type Fetch = typeof globalThis.fetch;
type Matcher = (method: string, path: string, search: URLSearchParams) => boolean;

export type ConformanceConfiguration = {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /**
   * Resolve once the store's clock has moved on enough for two uploads started either side of it
   * to carry different start times (stores record them to the second).
   */
  readonly advanceClock: () => Promise<void>;
  /** Every key the suite writes starts with this. Defaults to `conformance/<random>/`. */
  readonly prefix?: string;
};

type ConformanceCase = { readonly name: string; readonly run: () => Promise<void> };

export type ConformanceSuite = {
  readonly prefix: string;
  readonly cases: readonly ConformanceCase[];
  /** Remove every object and abort every upload under the prefix. Safe to call more than once. */
  cleanup(): Promise<void>;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAXIMUM_RETRIES = 3;
const PART_SIZE = 5 * 1024 * 1024;
const STORE_ERROR = '<Error><Code>InternalError</Code><Message>injected</Message></Error>';

function bytesOf(text: string): Uint8Array {
  return encoder.encode(text);
}

async function rejectionOf(action: Promise<unknown>): Promise<unknown> {
  return action.then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function storeErrorOf(action: Promise<unknown>): Promise<ObjectStoreError> {
  const error = await rejectionOf(action);
  assert.ok(error instanceof ObjectStoreError, 'expected an ObjectStoreError');
  return error;
}

/** A `fetch` wrapper and the requests it saw, in order, as `METHOD path`. */
type Wrapped = {
  readonly fetch: Fetch;
  readonly requests: string[];
  count(method: string): number;
};

function wrap(
  base: Fetch,
  bucket: string,
  handle: (
    next: Fetch,
    url: string,
    init: RequestInit | undefined,
    seen: number,
  ) => Promise<Response>,
  matches: Matcher = () => true,
): Wrapped {
  const requests: string[] = [];
  let seen = 0;
  const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = parsed.pathname.slice(`/${bucket}/`.length);
    requests.push(`${method} ${path}`);
    if (!matches(method, path, parsed.searchParams)) return base(url, init);
    seen += 1;
    return handle(base, url, init, seen);
  }) as Fetch;
  return {
    fetch: wrapped,
    requests,
    count: (method) => requests.filter((request) => request.startsWith(`${method} `)).length,
  };
}

function networkError(): Error {
  return new TypeError('fetch failed');
}

function injected(status: number): Response {
  return new Response(STORE_ERROR, { status });
}

/** Fail the first requests that match with the next outcome of `outcomes` (`'network'` or a status), then pass through. */
function failing(
  base: Fetch,
  bucket: string,
  outcomes: readonly (number | 'network')[],
  matches?: Matcher,
): Wrapped {
  return wrap(
    base,
    bucket,
    async (next, url, init, seen) => {
      const outcome = outcomes[seen - 1];
      if (outcome === undefined) return next(url, init);
      if (outcome === 'network') throw networkError();
      return injected(outcome);
    },
    matches,
  );
}

const isObjectWrite: Matcher = (method, _path, search) =>
  method === 'PUT' && !search.has('uploadId');
const isObjectDelete: Matcher = (method, _path, search) =>
  method === 'DELETE' && !search.has('uploadId');

/**
 * Lose the response of the first matching request. `after` sends it, so the store applies it and
 * the answer never arrives; `before` drops it on the way, so the store never sees it. Later
 * matching requests pass through, unless `every` is set.
 */
function losing(
  base: Fetch,
  bucket: string,
  mode: 'after' | 'before',
  matches: Matcher,
  every = false,
): Wrapped {
  return wrap(
    base,
    bucket,
    async (next, url, init, seen) => {
      if (seen > 1 && !every) return next(url, init);
      if (mode === 'after') {
        const response = await next(url, init);
        await response.arrayBuffer();
      }
      throw networkError();
    },
    matches,
  );
}

function flipFirstByte(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes);
  copy[0] = (copy[0] ?? 0) ^ 0xff;
  return copy;
}

export function createConformanceSuite(configuration: ConformanceConfiguration): ConformanceSuite {
  const { bucket } = configuration;
  const prefix = configuration.prefix ?? `conformance/${crypto.randomUUID()}/`;
  const signing = {
    endpoint: configuration.endpoint,
    region: configuration.region,
    accessKeyId: configuration.accessKeyId,
    secretAccessKey: configuration.secretAccessKey,
    bucket,
  };
  const presigner: ObjectPresigner = createSigV4Presigner(signing);
  const key = (name: string): string => `${prefix}${name}`;
  const delays: number[] = [];
  const retry = {
    maximumRetries: MAXIMUM_RETRIES,
    delay: async (attempt: number) => {
      delays.push(attempt);
    },
  };
  const operations = (fetch: Fetch = globalThis.fetch) =>
    createS3ObjectOperations({
      presigner,
      bucket,
      contentType: 'application/octet-stream',
      fetch,
      retry,
    });
  const multipart = (fetch: Fetch = globalThis.fetch) => ({ presigner, fetch, retry });
  const plain = operations();
  const etagAt = async (target: string): Promise<string> => {
    const read = await plain.read(target);
    return read?.etag ?? '';
  };
  const textAt = async (target: string): Promise<string | undefined> => {
    const read = await plain.read(target);
    return read === undefined ? undefined : decoder.decode(read.bytes);
  };

  async function stored(name: string, text: string): Promise<string> {
    const result = await plain.put(key(name), bytesOf(text), { kind: 'absent' });
    assert.equal(result.outcome, 'written');
    return key(name);
  }

  const cases: ConformanceCase[] = [];
  const define = (name: string, run: () => Promise<void>): void => {
    cases.push({ name, run });
  };

  // The existing conditional-write contract.
  define('lists, reads, conditionally writes and conditionally removes', async () => {
    await stored('contract/a', 'a');
    await stored('contract/b', 'b');
    const page = await plain.list(key('contract/'));
    assert.deepEqual(
      page.objects.map(({ key: listed }) => listed),
      [key('contract/a'), key('contract/b')],
    );
    assert.equal(await textAt(key('contract/a')), 'a');
    assert.equal(await plain.read(key('contract/missing')), undefined);
    const target = key('contract/new');
    const first = await plain.put(target, bytesOf('first'), { kind: 'absent' });
    assert.equal(first.outcome, 'written');
    assert.ok(first.outcome === 'written' && first.etag !== undefined && first.etag !== '');
    assert.deepEqual(await plain.put(target, bytesOf('second'), { kind: 'absent' }), {
      outcome: 'refused',
    });
    assert.deepEqual(await plain.put(target, bytesOf('stale'), { kind: 'etag', etag: '"stale"' }), {
      outcome: 'refused',
    });
    const current = await plain.read(target);
    assert.equal(decoder.decode(current?.bytes), 'first');
    const updated = await plain.put(target, bytesOf('current'), {
      kind: 'etag',
      etag: current?.etag ?? '',
    });
    assert.equal(updated.outcome, 'written');
    assert.equal(await plain.remove(target, '"stale"'), 'refused');
    const latest = await plain.read(target);
    assert.equal(decoder.decode(latest?.bytes), 'current');
    assert.equal(await plain.remove(target, latest?.etag ?? ''), 'removed');
    assert.equal(await plain.read(target), undefined);
  });

  // AC1: integrity on writes.
  define('rejects a write whose body does not match its checksum', async () => {
    const target = key('integrity/corrupted');
    const corrupting = wrap(
      globalThis.fetch,
      bucket,
      (next, url, init) =>
        next(url, {
          ...init,
          body: flipFirstByte(init?.body as Uint8Array),
        }),
      isObjectWrite,
    );
    const error = await storeErrorOf(
      operations(corrupting.fetch).put(target, bytesOf('payload'), { kind: 'absent' }),
    );
    assert.equal(error.status, 400);
    assert.equal(error.code, 'BadDigest');
    assert.equal(await plain.read(target), undefined);
  });

  define('signs the checksum into the write request', async () => {
    const target = key('integrity/signed');
    const swapped = wrap(
      globalThis.fetch,
      bucket,
      async (next, url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('x-amz-checksum-sha256', await checksumSha256(bytesOf('another body')));
        return next(url, { ...init, headers });
      },
      isObjectWrite,
    );
    const error = await storeErrorOf(
      operations(swapped.fetch).put(target, bytesOf('payload'), { kind: 'absent' }),
    );
    assert.equal(error.status, 403);
    assert.equal(await plain.read(target), undefined);
  });

  define('rejects an uploaded part whose body does not match its checksum', async () => {
    const target = key('integrity/part');
    const uploadId = await startMultipartUpload(multipart(), target);
    try {
      const corrupting = wrap(
        globalThis.fetch,
        bucket,
        (next, url, init) => next(url, { ...init, body: flipFirstByte(init?.body as Uint8Array) }),
        isUploadPart,
      );
      const error = await storeErrorOf(
        uploadPart(multipart(corrupting.fetch), target, {
          uploadId,
          partNumber: 1,
          bytes: bytesOf('part'),
        }),
      );
      assert.equal(error.status, 400);
    } finally {
      await abortMultipartUpload(multipart(), target, { uploadId });
    }
  });

  // AC2: integrity on reads.
  define('throws when a read returns bytes that do not match the reported checksum', async () => {
    const target = await stored('integrity/read', 'payload');
    const altering = wrap(
      globalThis.fetch,
      bucket,
      async (next, url, init) => {
        const response = await next(url, init);
        const bytes = flipFirstByte(new Uint8Array(await response.arrayBuffer()));
        return new Response(bytes, { status: response.status, headers: response.headers });
      },
      (method, path) => method === 'GET' && path === target,
    );
    const error = await storeErrorOf(operations(altering.fetch).read(target));
    assert.equal(error.code, 'ChecksumMismatch');
  });

  define('returns the bytes of a read whose response carries no checksum', async () => {
    const target = await stored('integrity/unreported', 'payload');
    const stripping = wrap(
      globalThis.fetch,
      bucket,
      async (next, url, init) => {
        const response = await next(url, init);
        const headers = new Headers(response.headers);
        headers.delete('x-amz-checksum-sha256');
        return new Response(await response.arrayBuffer(), { status: response.status, headers });
      },
      (method, path) => method === 'GET' && path === target,
    );
    const read = await operations(stripping.fetch).read(target);
    assert.equal(decoder.decode(read?.bytes), 'payload');
  });

  define(
    'reads a multipart object, which carries no checksum header, without a mismatch',
    async () => {
      const target = key('multipart/object');
      const first = new Uint8Array(PART_SIZE).fill(7);
      const second = bytesOf('tail');
      const uploadId = await startMultipartUpload(multipart(), target);
      const parts = [
        await uploadPart(multipart(), target, { uploadId, partNumber: 1, bytes: first }),
        await uploadPart(multipart(), target, { uploadId, partNumber: 2, bytes: second }),
      ];
      await completeMultipartUpload(multipart(), target, { uploadId, parts });
      const read = await plain.read(target);
      assert.equal(read?.bytes.byteLength, PART_SIZE + second.byteLength);
      assert.equal(decoder.decode(read?.bytes.slice(PART_SIZE)), 'tail');
    },
  );

  // AC3: signed retrieval.
  define(
    'serves a presigned download to a plain fetch and refuses a tampered or expired one',
    async () => {
      const target = await stored('download/object', 'download me');
      const url = presignObjectDownload(presigner, target, { expiresIn: 60 });
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(decoder.decode(await response.arrayBuffer()), 'download me');
      const tampered = url.replace(
        /X-Amz-Signature=([0-9a-f])/,
        (_whole, first: string) => `X-Amz-Signature=${first === '0' ? '1' : '0'}`,
      );
      assert.notEqual(tampered, url);
      const refused = await fetch(tampered);
      await refused.arrayBuffer();
      assert.equal(refused.status, 403);
      const past = createSigV4Presigner({
        ...signing,
        now: () => new Date(Date.now() - 2 * 3_600_000),
      });
      const expired = await fetch(presignObjectDownload(past, target, { expiresIn: 60 }));
      await expired.arrayBuffer();
      assert.equal(expired.status, 403);
    },
  );

  define('bounds a download URL to 1 through 604800 seconds', async () => {
    for (const expiresIn of [0, -1, 1.5, 604_801, Number.NaN]) {
      assert.throws(() => presignObjectDownload(presigner, 'k', { expiresIn }), TypeError);
    }
    assert.doesNotThrow(() => presignObjectDownload(presigner, 'k', { expiresIn: 1 }));
    assert.doesNotThrow(() => presignObjectDownload(presigner, 'k', { expiresIn: 604_800 }));
  });

  // AC4: abandoned uploads.
  define('lists and aborts only the incomplete uploads started before the cutoff', async () => {
    const options = multipart();
    const older = key('uploads/older');
    const newer = key('uploads/newer');
    const completed = key('uploads/completed');
    const finishedId = await startMultipartUpload(options, completed);
    const finishedPart = await uploadPart(options, completed, {
      uploadId: finishedId,
      partNumber: 1,
      bytes: bytesOf('finished'),
    });
    await completeMultipartUpload(options, completed, {
      uploadId: finishedId,
      parts: [finishedPart],
    });
    const olderId = await startMultipartUpload(options, older);
    await configuration.advanceClock();
    const newerId = await startMultipartUpload(options, newer);
    const uploadsPrefix = key('uploads/');
    const first = await listIncompleteUploads(options, uploadsPrefix, { maximumUploads: 1 });
    assert.equal(first.uploads.length, 1);
    assert.ok(first.nextKeyMarker !== undefined, 'a one-upload page of two uploads is truncated');
    const second = await listIncompleteUploads(options, uploadsPrefix, {
      maximumUploads: 1,
      keyMarker: first.nextKeyMarker,
      ...(first.nextUploadIdMarker === undefined
        ? {}
        : { uploadIdMarker: first.nextUploadIdMarker }),
    });
    assert.equal(second.nextKeyMarker, undefined);
    const listed = [...first.uploads, ...second.uploads];
    // An upload ID is opaque and may differ between responses for one upload (R2 does), so the
    // uploads are matched by key, which is unique per upload here.
    assert.deepEqual(listed.map(({ key: listedKey }) => listedKey).toSorted(), [newer, older]);
    const olderStart = listed.find(({ key: listedKey }) => listedKey === older)?.initiated;
    const newerStart = listed.find(({ key: listedKey }) => listedKey === newer)?.initiated;
    assert.ok(olderStart !== undefined && newerStart !== undefined);
    assert.ok(olderStart.getTime() < newerStart.getTime());
    const aborted = await abortIncompleteUploads(options, uploadsPrefix, {
      startedBefore: newerStart,
    });
    assert.deepEqual(
      aborted.map(({ key: abortedKey }) => abortedKey),
      [older],
    );
    const remaining = await listIncompleteUploads(options, uploadsPrefix);
    assert.deepEqual(
      remaining.uploads.map(({ key: remainingKey }) => remainingKey),
      [newer],
    );
    assert.equal(await textAt(completed), 'finished');
    // The upload is already gone, which counts as aborted.
    await abortMultipartUpload(options, older, { uploadId: olderId });
    await abortMultipartUpload(options, newer, { uploadId: newerId });
    const emptied = await listIncompleteUploads(options, uploadsPrefix);
    assert.deepEqual(emptied.uploads, []);
  });

  // AC5: bounded retries.
  const transient: readonly (number | 'network')[] = ['network', 503, 429];
  const expectRetried = async (
    name: string,
    start: (fetch: Fetch) => Promise<unknown>,
    matches: Matcher,
    method: string,
  ): Promise<void> => {
    delays.length = 0;
    const flaky = failing(globalThis.fetch, bucket, transient, matches);
    await start(flaky.fetch);
    assert.equal(
      flaky.count(method),
      transient.length + 1,
      `${name} is retried through each failure`,
    );
    assert.deepEqual(delays, [1, 2, 3], `${name} waits before each retry`);
  };
  define('retries a read through a network error, a 5xx and a 429', async () => {
    const target = await stored('retry/read', 'payload');
    await expectRetried(
      'read',
      async (fetch) => {
        const read = await operations(fetch).read(target);
        assert.equal(decoder.decode(read?.bytes), 'payload');
      },
      (method) => method === 'GET',
      'GET',
    );
  });
  define('retries a list through a network error, a 5xx and a 429', async () => {
    await stored('retry/list', 'x');
    await expectRetried(
      'list',
      async (fetch) => {
        const page = await operations(fetch).list(key('retry/list'));
        assert.equal(page.objects.length, 1);
      },
      (method) => method === 'GET',
      'GET',
    );
  });
  define('retries listing and aborting uploads', async () => {
    const target = key('retry/upload');
    const uploadId = await startMultipartUpload(multipart(), target);
    await expectRetried(
      'listing uploads',
      async (fetch) => {
        const page = await listIncompleteUploads(multipart(fetch), key('retry/'));
        assert.equal(page.uploads.length, 1);
      },
      (method) => method === 'GET',
      'GET',
    );
    await expectRetried(
      'abort',
      (fetch) => abortMultipartUpload(multipart(fetch), target, { uploadId }),
      (method) => method === 'DELETE',
      'DELETE',
    );
  });
  define('never retries a 4xx other than 429', async () => {
    const target = await stored('retry/forbidden', 'payload');
    delays.length = 0;
    const denied = failing(
      globalThis.fetch,
      bucket,
      [403, 403, 403, 403],
      (method) => method === 'GET',
    );
    const error = await storeErrorOf(operations(denied.fetch).read(target));
    assert.equal(error.status, 403);
    assert.equal(denied.count('GET'), 1);
    assert.deepEqual(delays, []);
  });
  define('stops retrying after the maximum', async () => {
    const target = await stored('retry/exhausted', 'payload');
    delays.length = 0;
    const down = failing(
      globalThis.fetch,
      bucket,
      Array.from({ length: MAXIMUM_RETRIES + 5 }, () => 503),
      (method) => method === 'GET',
    );
    const error = await storeErrorOf(operations(down.fetch).read(target));
    assert.equal(error.status, 503);
    assert.equal(down.count('GET'), MAXIMUM_RETRIES + 1);
    assert.equal(delays.length, MAXIMUM_RETRIES);
  });

  // AC6: a lost response on a conditional write or remove.
  const writeRow = (
    name: string,
    mode: 'after' | 'before',
    prepare: (target: string) => Promise<Parameters<typeof plain.put>[2]>,
    expected: (target: string) => Promise<{ outcome: 'written' | 'refused'; puts: number }>,
  ): void => {
    define(name, async () => {
      const target = key(`lost/${name.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}`);
      const condition = await prepare(target);
      const lossy = losing(globalThis.fetch, bucket, mode, isObjectWrite);
      const result = await operations(lossy.fetch).put(target, bytesOf('caller'), condition);
      const want = await expected(target);
      assert.equal(result.outcome, want.outcome);
      assert.equal(lossy.count('PUT'), want.puts);
      if (result.outcome === 'written') {
        const read = await plain.read(target);
        assert.equal(decoder.decode(read?.bytes), 'caller');
        assert.equal(result.etag, read?.etag);
      }
    });
  };
  writeRow(
    'absent write, response lost, key holds the callers bytes',
    'after',
    async () => ({ kind: 'absent' }),
    async () => ({ outcome: 'written', puts: 1 }),
  );
  writeRow(
    'absent write, response lost, key absent',
    'before',
    async () => ({ kind: 'absent' }),
    async () => ({ outcome: 'written', puts: 2 }),
  );
  writeRow(
    'absent write, response lost, key holds other bytes',
    'before',
    async (target) => {
      await plain.put(target, bytesOf('other'), { kind: 'absent' });
      return { kind: 'absent' };
    },
    async () => ({ outcome: 'refused', puts: 1 }),
  );
  writeRow(
    'etag write, response lost, key holds the callers bytes',
    'after',
    async (target) => {
      await plain.put(target, bytesOf('before'), { kind: 'absent' });
      return { kind: 'etag', etag: await etagAt(target) };
    },
    async () => ({ outcome: 'written', puts: 1 }),
  );
  writeRow(
    'etag write, response lost, key still at the expected etag',
    'before',
    async (target) => {
      await plain.put(target, bytesOf('before'), { kind: 'absent' });
      return { kind: 'etag', etag: await etagAt(target) };
    },
    async () => ({ outcome: 'written', puts: 2 }),
  );
  writeRow(
    'etag write, response lost, key at another etag with other bytes',
    'before',
    async (target) => {
      await plain.put(target, bytesOf('before'), { kind: 'absent' });
      const expected = await etagAt(target);
      await plain.put(target, bytesOf('other'), { kind: 'etag', etag: expected });
      return { kind: 'etag', etag: expected };
    },
    async () => ({ outcome: 'refused', puts: 1 }),
  );
  writeRow(
    'etag write, response lost, key absent',
    'before',
    async () => ({ kind: 'etag', etag: '"gone"' }),
    async () => ({ outcome: 'refused', puts: 1 }),
  );

  const removeRow = (
    name: string,
    prepare: (target: string) => Promise<string>,
    mode: 'after' | 'before',
    expected: {
      readonly result: 'removed' | 'refused';
      readonly deletes: number;
      readonly present: boolean;
    },
  ): void => {
    define(name, async () => {
      const target = key(`lost/${name.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}`);
      const etag = await prepare(target);
      const lossy = losing(globalThis.fetch, bucket, mode, isObjectDelete);
      const result = await operations(lossy.fetch).remove(target, etag);
      assert.equal(result, expected.result);
      assert.equal(lossy.count('DELETE'), expected.deletes);
      assert.equal((await plain.read(target)) !== undefined, expected.present);
    });
  };
  removeRow(
    'remove, response lost, key absent',
    async (target) => {
      await plain.put(target, bytesOf('x'), { kind: 'absent' });
      return etagAt(target);
    },
    'after',
    { result: 'removed', deletes: 1, present: false },
  );
  removeRow(
    'remove, response lost, key at the expected etag',
    async (target) => {
      await plain.put(target, bytesOf('x'), { kind: 'absent' });
      return etagAt(target);
    },
    'before',
    { result: 'removed', deletes: 2, present: false },
  );
  removeRow(
    'remove, response lost, key at another etag',
    async (target) => {
      await plain.put(target, bytesOf('x'), { kind: 'absent' });
      const expected = await etagAt(target);
      await plain.put(target, bytesOf('y'), { kind: 'etag', etag: expected });
      return expected;
    },
    'before',
    { result: 'refused', deletes: 1, present: true },
  );

  define('raises a 5xx on a conditional write without re-issuing it', async () => {
    const target = key('lost/five-hundred');
    const flaky = failing(globalThis.fetch, bucket, [503, 503], isObjectWrite);
    const error = await storeErrorOf(
      operations(flaky.fetch).put(target, bytesOf('caller'), { kind: 'absent' }),
    );
    assert.equal(error.status, 503);
    assert.equal(flaky.count('PUT'), 1);
    assert.equal(flaky.count('GET'), 0);
    const flakyRemove = failing(globalThis.fetch, bucket, [503, 503], isObjectDelete);
    const removal = await storeErrorOf(operations(flakyRemove.fetch).remove(target, '"any"'));
    assert.equal(removal.status, 503);
    assert.equal(flakyRemove.count('DELETE'), 1);
  });

  define('re-issues a conditional write once and no more', async () => {
    const target = key('lost/twice');
    const lossy = losing(globalThis.fetch, bucket, 'before', isObjectWrite, true);
    await storeErrorOf(operations(lossy.fetch).put(target, bytesOf('caller'), { kind: 'absent' }));
    assert.equal(lossy.count('PUT'), 2);
    assert.equal(await plain.read(target), undefined);
  });

  define('raises when the read that resolves a lost write fails', async () => {
    const target = key('lost/unreadable');
    const lossy = losing(globalThis.fetch, bucket, 'before', isObjectWrite);
    const denied = wrap(
      lossy.fetch,
      bucket,
      async () => injected(403),
      (method) => method === 'GET',
    );
    const error = await storeErrorOf(
      operations(denied.fetch).put(target, bytesOf('caller'), { kind: 'absent' }),
    );
    assert.equal(error.status, 403);
    assert.equal(lossy.count('PUT'), 1);
  });

  async function cleanup(): Promise<void> {
    await abortIncompleteUploads(multipart(), prefix, {
      startedBefore: new Date(8_640_000_000_000_000),
    });
    for (let token: string | undefined; ;) {
      const page = await plain.list(prefix, token);
      for (const object of page.objects) {
        await retrying(retryPolicy(retry), async () => {
          const response = await fetch(presigner(object.key, { method: 'DELETE' }), {
            method: 'DELETE',
          });
          const text = await response.text();
          if (response.ok || response.status === 404) return;
          throw failure(
            response.status,
            errorCodeFromBody(text, response.status),
            'DELETE',
            object.key,
          );
        });
      }
      token = page.nextContinuationToken;
      if (token === undefined) return;
    }
  }

  return { prefix, cases, cleanup };
}

function isUploadPart(method: string, _path: string, search: URLSearchParams): boolean {
  return method === 'PUT' && search.has('uploadId');
}
