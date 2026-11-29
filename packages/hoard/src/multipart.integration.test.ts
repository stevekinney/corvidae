import { withWorker } from '@lostgradient/workerd-testing';
import { expect, test } from 'bun:test';

const entry = new URL('./multipart-fixture.test-support.ts', import.meta.url).pathname;

test('presigns inside workerd and completes a two-part upload against an outbound S3 stub', async () => {
  const seen: string[] = [];
  let completionBody = '';
  await withWorker(
    {
      entry,
      outboundService: async (request) => {
        const url = new URL(request.url);
        seen.push(
          `${request.method} ${url.pathname}${url.search.includes('uploads') ? '?uploads' : ''}`,
        );
        if (request.method === 'POST' && url.searchParams.has('uploads')) {
          return new Response(
            '<InitiateMultipartUploadResult><UploadId>upload-1</UploadId></InitiateMultipartUploadResult>',
          );
        }
        if (request.method === 'PUT') {
          const part = url.searchParams.get('partNumber');
          expect(url.searchParams.get('uploadId')).toBe('upload-1');
          return new Response(null, { headers: { etag: `"etag-${part}"` } });
        }
        if (request.method === 'POST' && url.searchParams.get('uploadId') === 'upload-1') {
          completionBody = await request.text();
          return new Response(
            '<CompleteMultipartUploadResult><ETag>"done"</ETag></CompleteMultipartUploadResult>',
          );
        }
        return new Response('unexpected', { status: 500 });
      },
    },
    async ({ dispatchFetch }) => {
      const presignResponse = await dispatchFetch('https://fixture.test/presign');
      const presigned = await presignResponse.text();
      expect(presigned).toStartWith(
        'https://account.r2.cloudflarestorage.com/bucket/screens/a%20b.png?',
      );
      expect(presigned).toContain('X-Amz-SignedHeaders=content-type%3Bhost');
      expect(presigned).toMatch(/X-Amz-Signature=[0-9a-f]{64}/);

      const response = await dispatchFetch('https://fixture.test/multipart');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        uploadId: 'upload-1',
        parts: [
          { partNumber: 1, etag: '"etag-1"' },
          { partNumber: 2, etag: '"etag-2"' },
        ],
      });
    },
  );
  expect(seen).toEqual([
    'POST /bucket/video.mp4?uploads',
    'PUT /bucket/video.mp4',
    'PUT /bucket/video.mp4',
    'POST /bucket/video.mp4',
  ]);
  expect(completionBody).toBe(
    '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"etag-1"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"etag-2"</ETag></Part></CompleteMultipartUpload>',
  );
});
