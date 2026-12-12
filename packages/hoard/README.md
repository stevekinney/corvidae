# `@lostgradient/hoard`

The shared contract lists objects, reads bytes with their opaque quoted ETag, and performs conditional writes. An `absent` write succeeds only once; an `etag` write succeeds only when that ETag is current. A stale condition leaves stored bytes unchanged.

`createS3ObjectOperations` signs S3-compatible `fetch` requests and additionally exposes conditional `remove`: a stale ETag preserves the object and a matching ETag removes it. `createR2ObjectOperations` returns the shared operations plus `deleteUnconditionally(key)` (the `R2ObjectStoreOperations` type). R2's binding has no conditional delete, so this delete ignores the object's ETag, succeeds for an absent key, and is named to say so; there is no `remove`, and a conditional delete is never approximated with a read followed by delete. Conditional R2 writes are verified against a local Miniflare R2 binding.

## Presigned uploads to R2

A server can hand a client URLs it uploads to directly, so the bytes never pass through a Worker. Both paths target R2's S3-compatible endpoint (`https://<account>.r2.cloudflarestorage.com`, region `auto`) and read no process state: the credentials and the `fetch` are arguments.

```ts
import {
  abortMultipartUpload,
  completeMultipartUpload,
  createSigV4Presigner,
  presignObjectUpload,
  presignUploadPart,
  startMultipartUpload,
} from '@lostgradient/hoard';

const presigner = createSigV4Presigner({
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  region: 'auto',
  accessKeyId,
  secretAccessKey,
  bucket: 'screenshots',
});
```

**Single part.** `presignObjectUpload` returns a `PUT` URL. A `contentType` is part of the signature, so the client must send exactly that `Content-Type`. `expiresIn` is a whole number of seconds from 1 to 604800 (default 3600).

```ts
const url = presignObjectUpload(presigner, 'runs/42/home.png', {
  expiresIn: 900,
  contentType: 'image/png',
});
// The client: await fetch(url, { method: 'PUT', headers: { 'content-type': 'image/png' }, body });
```

**Multipart.** The server starts the upload, signs one URL per part, and completes (or aborts) it. Starting, completing and aborting are signed requests the server makes itself with `fetch`; only the parts are uploaded by the client. Part numbers run from 1 to 10000. The client reads each part's `ETag` response header and returns it to the server.

```ts
const options = { presigner }; // optionally { presigner, fetch } to inject a fetch
const uploadId = await startMultipartUpload(options, 'runs/42/video.mp4', {
  contentType: 'video/mp4',
});
const partUrl = presignUploadPart(presigner, 'runs/42/video.mp4', { uploadId, partNumber: 1 });
// The client PUTs part bytes to partUrl and reports the ETag it receives.
await completeMultipartUpload(options, 'runs/42/video.mp4', {
  uploadId,
  parts: [{ partNumber: 1, etag: '"9b2cf535f27731c974343645a3985328"' }],
});
// To discard an upload instead: await abortMultipartUpload(options, key, { uploadId });
```

An invalid part number, an empty part list, or an expiry over 604800 seconds throws a `TypeError` before any request. A failed request raises `ObjectStoreError`, whose message holds no URL, signature or credential.

## Integrity, signed downloads and abandoned uploads

**Certified target.** Cloudflare R2's S3-compatible endpoint (`https://<account>.r2.cloudflarestorage.com`, region `auto`) is the certified target. AWS S3, MinIO and LocalStack are not certified. The conformance suite below runs against the in-repository S3 test server on every change; a run against a live R2 bucket is COR-3047.

**Checksums.** `createS3ObjectOperations` sends an `x-amz-checksum-sha256` of the body with every `put`, signed into the request, so a body altered in transit is rejected by the store. The rejection (`400 BadDigest`) is an `ObjectStoreError`, never `refused`. A `read` asks the store to report the object's checksum and throws `ObjectStoreError` with code `ChecksumMismatch` when the returned bytes do not match it; a response with no checksum, or the composite checksum of a multipart object (`<digest>-<parts>`), is returned as it is. `checksumSha256(bytes)` computes the header value and `presignObjectUpload` accepts it as `checksumSha256` (signed, so the client must send the same header). Parts use CRC32 instead, because R2 rejects `x-amz-checksum-sha256` on `UploadPart` with `501 NotImplemented`: `checksumCrc32(bytes)` computes the `x-amz-checksum-crc32` value, `presignUploadPart` accepts it as `checksumCrc32` (signed), and `uploadPart(options, key, { uploadId, partNumber, bytes })` uploads a part from the server with its CRC32 and returns the `UploadedPart` that `completeMultipartUpload` takes. A part's `checksumCrc32` is sent in the completion as `<ChecksumCRC32>` for the store to check. R2 reports no checksum header for a completed multipart object.

**Signed downloads.** `presignObjectDownload(presigner, key, { expiresIn })` returns a `GET` URL any client can fetch with no credentials. `expiresIn` is a whole number of seconds from 1 to 604800 (default 3600); anything else throws a `TypeError`.

**Abandoned multipart uploads.** `listIncompleteUploads(options, prefix, { keyMarker, uploadIdMarker, maximumUploads })` returns one page of `{ key, uploadId, initiated }` and the markers for the next page. `abortIncompleteUploads(options, prefix, { startedBefore })` aborts every upload under the prefix that the store recorded as started before that instant and returns them; completed objects and later uploads are untouched. Aborting an upload that no longer exists counts as success. An upload ID is opaque: R2 returns a different string for the same upload in each response (the one from `startMultipartUpload` differs from the one a listing returns) and accepts any of them, so match uploads by key, never by comparing IDs.

**Retries.** Requests whose repetition is safe, `read`, `list`, `abortMultipartUpload` and `listIncompleteUploads`, are retried on a network error, a 5xx or a 429, up to `retry.maximumRetries` times (default 3, at most 10), waiting `retry.delay(n)` before retry `n` (default exponential from 100 ms to 2 s). A 4xx other than 429 is never retried. Pass `retry` to `createS3ObjectOperations` or to the multipart options; tests inject a `delay` that resolves at once. Starting and completing an upload are not retried.

**A lost response on a conditional write.** `put` and `remove` are never re-issued blindly after a network error (no HTTP response arrived), because the write may have landed. Hoard reads the key and decides:

| Request        | Key afterwards             | Result                          |
| -------------- | -------------------------- | ------------------------------- |
| `absent` write | holds the caller's bytes   | `written`, with the stored ETag |
| `absent` write | absent                     | re-issued once                  |
| `absent` write | holds other bytes          | `refused`                       |
| `etag` write   | holds the caller's bytes   | `written`, with the stored ETag |
| `etag` write   | still at the expected ETag | re-issued once                  |
| `etag` write   | at another ETag, or absent | `refused`                       |
| `remove`       | absent                     | `removed`                       |
| `remove`       | at the expected ETag       | re-issued once                  |
| `remove`       | at another ETag            | `refused`                       |

If the resolving read fails, or the single re-issue also fails, the call throws `ObjectStoreError`. A 5xx or 429 that did arrive is not resolved this way: `put` and `remove` throw `ObjectStoreError` with that status and issue no second request, so a caller such as `@lostgradient/bungalow` can report the write as unknown.

**Conformance suite.** `src/conformance.test-support.ts` exports `createConformanceSuite({ endpoint, region, bucket, accessKeyId, secretAccessKey, advanceClock })`, a list of named cases covering everything above plus the conditional-write contract. Failures are injected by wrapping `fetch`, so the same cases run against any endpoint. `src/conformance.test.ts` runs them against the S3 test server in `@lostgradient/testing/s3-server`, which models R2's documented checksum, multipart, listing and error behaviour and verifies presigned signatures. To run them against a live bucket, set `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` and run `bun packages/hoard/scripts/conformance.ts`. It exits 3 with one line naming any missing variable (never a value), and writes and removes only keys under a per-run `conformance/<id>/` prefix. The suite's multipart case uploads one 5 MiB part.
