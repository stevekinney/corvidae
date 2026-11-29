import {
  completeMultipartUpload,
  presignObjectUpload,
  presignUploadPart,
  startMultipartUpload,
} from './multipart.ts';
import { createSigV4Presigner } from './presign.ts';

const presigner = createSigV4Presigner({
  endpoint: 'https://account.r2.cloudflarestorage.com',
  region: 'auto',
  accessKeyId: 'fixture-key',
  secretAccessKey: 'fixture-secret',
  bucket: 'bucket',
  now: () => new Date('2026-11-28T12:00:00.000Z'),
});

/** A Worker that presigns uploads and drives a two-part multipart upload through its outbound fetch. */
export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/presign') {
      return new Response(
        presignObjectUpload(presigner, 'screens/a b.png', {
          expiresIn: 900,
          contentType: 'image/png',
        }),
      );
    }
    const uploadId = await startMultipartUpload({ presigner }, 'video.mp4', {
      contentType: 'video/mp4',
    });
    const parts = [];
    for (const partNumber of [1, 2]) {
      const url = presignUploadPart(presigner, 'video.mp4', { uploadId, partNumber });
      const response = await fetch(url, { method: 'PUT', body: `part-${partNumber}` });
      parts.push({ partNumber, etag: response.headers.get('etag') ?? '' });
    }
    await completeMultipartUpload({ presigner }, 'video.mp4', { uploadId, parts });
    return Response.json({ uploadId, parts });
  },
};
