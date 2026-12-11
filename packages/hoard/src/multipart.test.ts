import { describe, expect, test } from 'bun:test';
import { createHash, createHmac } from 'node:crypto';

import {
  abortIncompleteUploads,
  abortMultipartUpload,
  completeMultipartUpload,
  listIncompleteUploads,
  presignObjectDownload,
  presignObjectUpload,
  presignUploadPart,
  startMultipartUpload,
} from './multipart.ts';
import { ObjectStoreError } from './operations.ts';
import { createSigV4Presigner } from './presign.ts';

const presigner = createSigV4Presigner({
  endpoint: 'https://acct.r2.cloudflarestorage.com',
  region: 'auto',
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET',
  bucket: 'bkt',
  now: () => new Date('2026-11-28T12:00:00.000Z'),
});

type Call = { readonly url: URL; readonly init: RequestInit | undefined; readonly body: string };

function stubFetch(responses: readonly Response[]) {
  const calls: Call[] = [];
  const remaining = [...responses];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: new URL(input instanceof Request ? input.url : input),
      init,
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return remaining.shift() ?? new Response('', { status: 500 });
  }) as unknown as typeof globalThis.fetch;
  return { calls, options: { presigner, fetch } };
}

async function rejectionOf(action: Promise<unknown>): Promise<unknown> {
  return action.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('presigned single-part upload', () => {
  test('matches the fixed-clock AWS Signature Version 4 vector, which Bun.S3Client also produces', () => {
    expect(presignObjectUpload(presigner, 'a/b c.png', { expiresIn: 900 })).toBe(
      'https://acct.r2.cloudflarestorage.com/bkt/a/b%20c.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261128%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261128T120000Z&X-Amz-Expires=900&X-Amz-Signature=9fe8757dcad62d0546cab05a508c08655f29ea6b5964590876943b9bd91b3ad3&X-Amz-SignedHeaders=host',
    );
  });

  test('binds Content-Type into the signature', () => {
    const url = presignObjectUpload(presigner, 'a/b c.png', {
      expiresIn: 900,
      contentType: 'image/png',
    });
    expect(url).toContain('X-Amz-SignedHeaders=content-type%3Bhost');
    expect(url).toContain(
      'X-Amz-Signature=4eebee1ee3248d6fab34e2db5adbd42ae1af80896f55090ade954785dc2105da',
    );
    // Recompute the signature without the package to prove the canonical request.
    const query =
      'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261128%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261128T120000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=content-type%3Bhost';
    const canonical = [
      'PUT',
      '/bkt/a/b%20c.png',
      query,
      'content-type:image/png\nhost:acct.r2.cloudflarestorage.com\n',
      'content-type;host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const scope = '20261128/auto/s3/aws4_request';
    const toSign = [
      'AWS4-HMAC-SHA256',
      '20261128T120000Z',
      scope,
      createHash('sha256').update(canonical).digest('hex'),
    ].join('\n');
    let key = createHmac('sha256', 'AWS4SECRET').update('20261128').digest();
    for (const part of ['auto', 's3', 'aws4_request']) {
      key = createHmac('sha256', key).update(part).digest();
    }
    expect(url).toContain(
      `X-Amz-Signature=${createHmac('sha256', key).update(toSign).digest('hex')}`,
    );
  });

  test('presigns an UploadPart URL with its part number and upload ID', () => {
    expect(
      presignUploadPart(presigner, 'a/b c.png', {
        uploadId: 'up/1',
        partNumber: 2,
        expiresIn: 900,
      }),
    ).toBe(
      'https://acct.r2.cloudflarestorage.com/bkt/a/b%20c.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKID%2F20261128%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261128T120000Z&X-Amz-Expires=900&X-Amz-Signature=0c4863f674cb0f4c0794b9cc234b446ff22c9a8e386c25c429d07702dbc5faeb&X-Amz-SignedHeaders=host&partNumber=2&uploadId=up%2F1',
    );
  });
});

describe('multipart requests', () => {
  test('starts an upload and returns its upload ID', async () => {
    const { calls, options } = stubFetch([
      new Response(
        '<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>bkt</Bucket><Key>k</Key><UploadId>abc&amp;1</UploadId></InitiateMultipartUploadResult>',
      ),
    ]);
    expect(await startMultipartUpload(options, 'k', { contentType: 'video/mp4' })).toBe('abc&1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.url.pathname).toBe('/bkt/k');
    expect(calls[0]?.url.searchParams.has('uploads')).toBe(true);
    expect(calls[0]?.url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect(new Headers(calls[0]?.init?.headers).get('content-type')).toBe('video/mp4');
  });

  test('completes an upload with sorted parts and an XML body', async () => {
    const { calls, options } = stubFetch([
      new Response(
        '<CompleteMultipartUploadResult><Location>x</Location><ETag>"final"</ETag></CompleteMultipartUploadResult>',
      ),
    ]);
    await completeMultipartUpload(options, 'k', {
      uploadId: 'up1',
      parts: [
        { partNumber: 2, etag: '"b&"' },
        { partNumber: 1, etag: '"a"' },
      ],
    });
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.url.searchParams.get('uploadId')).toBe('up1');
    expect(calls[0]?.body).toBe(
      '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"a"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"b&amp;"</ETag></Part></CompleteMultipartUpload>',
    );
  });

  test('aborts an upload with DELETE and its upload ID', async () => {
    const { calls, options } = stubFetch([new Response(null, { status: 204 })]);
    await abortMultipartUpload(options, 'k', { uploadId: 'up1' });
    expect(calls[0]?.init?.method).toBe('DELETE');
    expect(calls[0]?.url.searchParams.get('uploadId')).toBe('up1');
  });
});

describe('multipart validation', () => {
  test.each([0, 10_001, 1.5, Number.NaN])('rejects part number %p', (partNumber) => {
    expect(() => presignUploadPart(presigner, 'k', { uploadId: 'u', partNumber })).toThrow(
      TypeError,
    );
  });

  test('accepts the part number bounds', () => {
    expect(() => presignUploadPart(presigner, 'k', { uploadId: 'u', partNumber: 1 })).not.toThrow();
    expect(() =>
      presignUploadPart(presigner, 'k', { uploadId: 'u', partNumber: 10_000 }),
    ).not.toThrow();
  });

  test('rejects an empty key and an empty upload ID', async () => {
    expect(() => presignObjectUpload(presigner, '')).toThrow(TypeError);
    expect(() => presignUploadPart(presigner, '', { uploadId: 'u', partNumber: 1 })).toThrow(
      TypeError,
    );
    expect(() => presignUploadPart(presigner, 'k', { uploadId: '', partNumber: 1 })).toThrow(
      TypeError,
    );
    const { calls, options } = stubFetch([]);
    expect(await rejectionOf(startMultipartUpload(options, ''))).toBeInstanceOf(TypeError);
    expect(await rejectionOf(abortMultipartUpload(options, 'k', { uploadId: '' }))).toBeInstanceOf(
      TypeError,
    );
    expect(calls).toHaveLength(0);
  });

  test('rejects an expiry over 604800 seconds', () => {
    expect(() => presignObjectUpload(presigner, 'k', { expiresIn: 604_801 })).toThrow(TypeError);
    expect(() =>
      presignUploadPart(presigner, 'k', { uploadId: 'u', partNumber: 1, expiresIn: 604_801 }),
    ).toThrow(TypeError);
    expect(() => presignObjectUpload(presigner, 'k', { expiresIn: 604_800 })).not.toThrow();
  });

  test('rejects an empty part list, a bad part and a duplicate before any request', async () => {
    const { calls, options } = stubFetch([]);
    expect(
      await rejectionOf(completeMultipartUpload(options, 'k', { uploadId: 'u', parts: [] })),
    ).toBeInstanceOf(TypeError);
    expect(
      await rejectionOf(
        completeMultipartUpload(options, 'k', {
          uploadId: 'u',
          parts: [{ partNumber: 0, etag: '"a"' }],
        }),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      await rejectionOf(
        completeMultipartUpload(options, 'k', {
          uploadId: 'u',
          parts: [
            { partNumber: 1, etag: '"a"' },
            { partNumber: 1, etag: '"b"' },
          ],
        }),
      ),
    ).toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });
});

describe('multipart failures', () => {
  const failing = () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });

  test.each([
    [
      'start',
      (options: ReturnType<typeof stubFetch>['options']) => startMultipartUpload(options, 'k'),
    ],
    [
      'complete',
      (options: ReturnType<typeof stubFetch>['options']) =>
        completeMultipartUpload(options, 'k', {
          uploadId: 'u',
          parts: [{ partNumber: 1, etag: '"a"' }],
        }),
    ],
    [
      'abort',
      (options: ReturnType<typeof stubFetch>['options']) =>
        abortMultipartUpload(options, 'k', { uploadId: 'u' }),
    ],
  ])('%s raises a redacted ObjectStoreError', async (_name, run) => {
    const { options } = stubFetch([failing()]);
    const error = await rejectionOf(run(options));
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect((error as ObjectStoreError).code).toBe('AccessDenied');
    expect((error as ObjectStoreError).status).toBe(403);
    const text = String(error);
    for (const secret of ['AKID', 'SECRET', 'X-Amz', 'Signature', 'cloudflarestorage', '?']) {
      expect(text).not.toContain(secret);
    }
  });

  test('a network failure is redacted too', async () => {
    const options = {
      presigner,
      fetch: (async () => {
        throw new Error('connect failed https://acct.r2.cloudflarestorage.com/?X-Amz-Signature=x');
      }) as unknown as typeof globalThis.fetch,
    };
    const error = await rejectionOf(startMultipartUpload(options, 'k'));
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect(String(error)).not.toContain('cloudflarestorage');
    expect(String(error)).not.toContain('Signature');
  });

  test('a 200 completion that carries an Error body fails', async () => {
    const { options } = stubFetch([
      new Response('<Error><Code>InternalError</Code></Error>', { status: 200 }),
    ]);
    const error = await rejectionOf(
      completeMultipartUpload(options, 'k', {
        uploadId: 'u',
        parts: [{ partNumber: 1, etag: '"a"' }],
      }),
    );
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect((error as ObjectStoreError).code).toBe('InternalError');
  });

  test('a start response without an upload ID fails', async () => {
    const { options } = stubFetch([new Response('<InitiateMultipartUploadResult/>')]);
    const error = await rejectionOf(startMultipartUpload(options, 'k'));
    expect((error as ObjectStoreError).code).toBe('MalformedResponse');
  });
});

describe('presigned download', () => {
  test('presigns a GET with the requested lifetime and signs it', () => {
    const url = new URL(presignObjectDownload(presigner, 'a/b.png', { expiresIn: 90 }));
    expect(url.searchParams.get('X-Amz-Expires')).toBe('90');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(
      new URL(presignObjectDownload(presigner, 'a/b.png')).searchParams.get('X-Amz-Expires'),
    ).toBe('3600');
  });

  test.each([0, -1, 1.5, 604_801, Number.NaN])(
    'rejects expiresIn %p with a TypeError',
    (expiresIn) => {
      expect(() => presignObjectDownload(presigner, 'k', { expiresIn })).toThrow(TypeError);
    },
  );

  test('signs a part checksum into the URL and refuses one that is not a SHA-256 digest', () => {
    const checksum = 'n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=';
    const url = presignUploadPart(presigner, 'k', {
      uploadId: 'u',
      partNumber: 1,
      checksumSha256: checksum,
    });
    expect(url).toContain('x-amz-checksum-sha256');
    expect(() =>
      presignUploadPart(presigner, 'k', { uploadId: 'u', partNumber: 1, checksumSha256: 'nope' }),
    ).toThrow(TypeError);
  });
});

describe('incomplete uploads', () => {
  const listing = (uploads: string, tail = '<IsTruncated>false</IsTruncated>') =>
    `<ListMultipartUploadsResult>${tail}${uploads}</ListMultipartUploadsResult>`;
  const upload = (key: string, id: string, initiated: string) =>
    `<Upload><Key>${key}</Key><UploadId>${id}</UploadId><Initiated>${initiated}</Initiated></Upload>`;

  test('parses a page and its markers', async () => {
    const { options } = stubFetch([
      new Response(
        listing(
          upload('a', 'u1', '2026-12-11T10:00:00.000Z'),
          '<IsTruncated>true</IsTruncated><NextKeyMarker>a</NextKeyMarker><NextUploadIdMarker>u1</NextUploadIdMarker>',
        ),
      ),
    ]);
    const page = await listIncompleteUploads(options, 'p/');
    expect(page.uploads).toEqual([
      { key: 'a', uploadId: 'u1', initiated: new Date('2026-12-11T10:00:00.000Z') },
    ]);
    expect(page.nextKeyMarker).toBe('a');
    expect(page.nextUploadIdMarker).toBe('u1');
  });

  test.each([
    ['a truncated page without a marker', listing('', '<IsTruncated>true</IsTruncated>')],
    [
      'an upload with no start time',
      listing('<Upload><Key>a</Key><UploadId>u</UploadId></Upload>'),
    ],
    ['an upload with an unreadable start time', listing(upload('a', 'u', 'yesterday'))],
  ])('raises MalformedResponse for %s', async (_name, body) => {
    const { options } = stubFetch([new Response(body)]);
    const error = await rejectionOf(listIncompleteUploads(options, 'p/'));
    expect((error as ObjectStoreError).code).toBe('MalformedResponse');
  });

  test('aborts only uploads before the cutoff, across pages, and counts a vanished upload as aborted', async () => {
    const { calls, options } = stubFetch([
      new Response(
        listing(
          upload('a', 'old', '2026-12-11T10:00:00.000Z'),
          '<IsTruncated>true</IsTruncated><NextKeyMarker>a</NextKeyMarker><NextUploadIdMarker>old</NextUploadIdMarker>',
        ),
      ),
      new Response('', { status: 204 }),
      new Response(
        listing(
          upload('b', 'gone', '2026-12-11T10:00:01.000Z') +
            upload('c', 'new', '2026-12-11T10:00:09.000Z'),
        ),
      ),
      new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 }),
    ]);
    const aborted = await abortIncompleteUploads(options, 'p/', {
      startedBefore: new Date('2026-12-11T10:00:05.000Z'),
    });
    expect(aborted.map(({ uploadId }) => uploadId)).toEqual(['old', 'gone']);
    expect(calls.map(({ init }) => init?.method ?? 'GET')).toEqual([
      'GET',
      'DELETE',
      'GET',
      'DELETE',
    ]);
    expect(calls[2]?.url.searchParams.get('key-marker')).toBe('a');
    expect(calls[2]?.url.searchParams.get('upload-id-marker')).toBe('old');
  });

  test('compares against the cutoff as it was when called, not as the caller changes it later', async () => {
    const cutoff = new Date('2026-12-11T10:00:05.000Z');
    const { calls, options } = stubFetch([
      new Response(
        listing(
          upload('a', 'old', '2026-12-11T10:00:00.000Z') +
            upload('b', 'newer', '2026-12-11T10:00:09.000Z'),
        ),
      ),
      new Response('', { status: 204 }),
    ]);
    const original = options.fetch;
    const mutating = (async (...parameters: Parameters<typeof globalThis.fetch>) => {
      const response = await original(...parameters);
      cutoff.setTime(Date.parse('2026-12-11T11:00:00.000Z'));
      return response;
    }) as unknown as typeof globalThis.fetch;
    const aborted = await abortIncompleteUploads({ ...options, fetch: mutating }, 'p/', {
      startedBefore: cutoff,
    });
    expect(aborted.map(({ uploadId }) => uploadId)).toEqual(['old']);
    expect(calls.map(({ init }) => init?.method ?? 'GET')).toEqual(['GET', 'DELETE']);
  });

  test('refuses an invalid cutoff and a page size out of range before any request', async () => {
    const { calls, options } = stubFetch([]);
    expect(
      await rejectionOf(
        abortIncompleteUploads(options, 'p/', { startedBefore: new Date(Number.NaN) }),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      await rejectionOf(listIncompleteUploads(options, 'p/', { maximumUploads: 1_001 })),
    ).toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });

  test('aborting an upload that does not exist succeeds but another 404 does not', async () => {
    const { options } = stubFetch([
      new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 }),
      new Response('<Error><Code>NoSuchBucket</Code></Error>', { status: 404 }),
    ]);
    await abortMultipartUpload(options, 'k', { uploadId: 'u' });
    const error = await rejectionOf(abortMultipartUpload(options, 'k', { uploadId: 'u' }));
    expect((error as ObjectStoreError).code).toBe('NoSuchBucket');
  });
});

describe('retries on multipart requests', () => {
  test('abort and listing retry a 5xx, 429 or network error, while start and complete do not', async () => {
    const delays: number[] = [];
    const retry = { delay: async (retry: number) => void delays.push(retry) };
    const flaky = stubFetch([
      new Response('', { status: 503 }),
      new Response('', { status: 429 }),
      new Response('', { status: 204 }),
    ]);
    await abortMultipartUpload({ ...flaky.options, retry }, 'k', { uploadId: 'u' });
    expect(flaky.calls).toHaveLength(3);
    expect(delays).toEqual([1, 2]);
    const start = stubFetch([new Response('', { status: 503 }), new Response('<x/>')]);
    expect(
      await rejectionOf(startMultipartUpload({ ...start.options, retry }, 'k')),
    ).toBeInstanceOf(ObjectStoreError);
    expect(start.calls).toHaveLength(1);
    const complete = stubFetch([new Response('', { status: 503 })]);
    await rejectionOf(
      completeMultipartUpload({ ...complete.options, retry }, 'k', {
        uploadId: 'u',
        parts: [{ partNumber: 1, etag: '"a"' }],
      }),
    );
    expect(complete.calls).toHaveLength(1);
  });
});
