/**
 * An in-process S3-compatible object store for tests of code that talks to S3.
 *
 * It answers path-style `GET`, `HEAD`, `PUT`, and `DELETE` on objects and ListObjectsV2 on the
 * bucket, with the statuses the COR-1759 probe recorded from a real store, plus the multipart
 * calls (`CreateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`, `AbortMultipartUpload`
 * and `ListMultipartUploads`), SHA-256 checksums, and queued failures. By default it never checks
 * a signature: a header-signed request (`Authorization`) and a presigned one (`X-Amz-*` query
 * parameters) are both accepted, and so is an unsigned one. With `verifySignatures` it checks a
 * presigned request's signature and expiry. It is a protocol double, not a security boundary, so
 * it binds loopback only.
 *
 * What it models of Cloudflare R2's S3 API cites the compatibility page,
 * https://developers.cloudflare.com/r2/api/s3/api/, and its error codes,
 * https://developers.cloudflare.com/r2/api/error-codes/, because it stands in for the live store.
 */

import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { verifyPresignedRequest } from './s3-signature.ts';

/** The most keys one ListObjectsV2 page holds, which is also S3's own limit. */
export const S3_LIST_PAGE_SIZE = 1000;

/** The most uploads one ListMultipartUploads page holds, which is also S3's own limit. */
export const S3_UPLOAD_PAGE_SIZE = 1000;

const BUCKET_REGION = 'us-east-1';
const ACCESS_KEY_ID = 'test-access-key-id';
const SECRET_ACCESS_KEY = 'test-secret-access-key';
const CHECKSUM_HEADER = 'x-amz-checksum-sha256';

interface StoredObject {
  readonly bytes: Uint8Array;
  readonly etag: string;
  readonly lastModified: Date;
  readonly contentType: string;
  /** The base64 SHA-256 a single-object writer declared; a multipart object has none. */
  readonly checksum?: string;
}

interface StoredPart {
  readonly bytes: Uint8Array;
  readonly etag: string;
  /** The base64 CRC-32 the part's writer declared. */
  readonly checksumCrc32?: string;
}

const CRC32_HEADER = 'x-amz-checksum-crc32';

interface MultipartUpload {
  readonly key: string;
  readonly uploadId: string;
  readonly initiated: Date;
  readonly contentType: string;
  readonly parts: Map<number, StoredPart>;
}

interface QueuedFailure {
  readonly method: string | undefined;
  readonly status: number;
  readonly code: string;
  remaining: number;
}

interface ServerState {
  readonly bucket: string;
  readonly store: Map<string, StoredObject>;
  readonly uploads: Map<string, MultipartUpload>;
  readonly failures: QueuedFailure[];
  readonly now: () => Date;
  readonly verifySignatures: boolean;
  nextUpload: number;
}

/** A failure the server answers, once or `times` times, instead of handling the next matching request. */
export interface S3TestServerFailure {
  /** The HTTP status, such as 500, 503 or 429. */
  readonly status: number;
  /** The S3 error code. Defaults to the code R2 documents for the status. */
  readonly code?: string;
  /** Only a request of this method fails. Defaults to every method. */
  readonly method?: string;
  /** How many matching requests fail. Defaults to 1. */
  readonly times?: number;
}

/** An upload that was started and neither completed nor aborted. */
export interface S3TestServerUpload {
  readonly key: string;
  readonly uploadId: string;
  readonly initiated: Date;
}

/** R2's documented error codes for a transient failure (https://developers.cloudflare.com/r2/api/error-codes/). */
const FAILURE_CODES: Readonly<Record<number, string>> = {
  429: 'TooManyRequests',
  500: 'InternalError',
  503: 'ServiceUnavailable',
};

/** The options that make a `Bun.S3Client` talk to an {@link S3TestServer}. */
export interface S3TestServerClientOptions {
  /** The server's base URL, `http://127.0.0.1:<port>`. */
  readonly endpoint: string;
  /** The only bucket the server answers for. */
  readonly bucket: string;
  /** A region name; the server does not read it. */
  readonly region: string;
  /** A credential; the server does not check it. */
  readonly accessKeyId: string;
  /** A credential; the server does not check it. */
  readonly secretAccessKey: string;
}

/** What {@link createS3TestServer} accepts. */
export interface S3TestServerOptions {
  /** The bucket to serve. Defaults to `test-bucket`. A request for any other bucket is a 404. */
  readonly bucket?: string;
  /**
   * Verify the signature and expiry of a presigned request (one with `X-Amz-Signature`) against
   * the credentials in `clientOptions()`. A bad signature is `403 SignatureDoesNotMatch` and an
   * expired URL is `403 AccessDenied`. Defaults to false.
   */
  readonly verifySignatures?: boolean;
  /** The clock for `LastModified`, a multipart upload's `Initiated` and presigned expiry. Defaults to the real time. */
  readonly now?: () => Date;
}

/** A running in-process S3-compatible server. Dispose it with `await using`. */
export interface S3TestServer {
  /** The loopback address the server is bound to, always `127.0.0.1`. */
  readonly hostname: string;
  /** The ephemeral port the operating system assigned. */
  readonly port: number;
  /** The server's base URL, `http://127.0.0.1:<port>`. */
  readonly endpoint: string;
  /** The only bucket the server answers for. */
  readonly bucket: string;
  /** Options for `new Bun.S3Client(...)`. Path-style addressing is the only style the server answers. */
  clientOptions(): S3TestServerClientOptions;
  /**
   * A snapshot of the bucket: key to a copy of the bytes. Changing the returned map or its
   * arrays does not change the bucket; use {@link S3TestServer.put} for that.
   */
  objects(): Map<string, Uint8Array>;
  /**
   * Store an object directly, bypassing every request condition, and return its quoted ETag.
   * Replaces an existing object of the same key.
   */
  put(key: string, bytes: Uint8Array | string, contentType?: string): string;
  /** Answer the next matching request or requests with an error before any handling. */
  failNext(failure: S3TestServerFailure): void;
  /** A snapshot of the uploads that were started and neither completed nor aborted. */
  incompleteUploads(): S3TestServerUpload[];
  /** Stop listening and drop open connections. Safe to call more than once. */
  stop(): Promise<void>;
  /** Same as {@link S3TestServer.stop}, so `await using` disposes the server. */
  [Symbol.asyncDispose](): Promise<void>;
}

function quotedEtag(bytes: Uint8Array): string {
  return `"${new Bun.CryptoHasher('md5').update(bytes).digest('hex')}"`;
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function xmlResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, {
    status,
    headers: { 'content-type': 'application/xml', ...headers },
  });
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  method: string,
  resource: string,
): Response {
  // A HEAD response has no body, and the probe recorded the same for a missing key.
  if (method === 'HEAD') return new Response(null, { status });
  return xmlResponse(
    status,
    `<Error><Code>${code}</Code><Message>${escapeXml(message)}</Message><Resource>${escapeXml(resource)}</Resource></Error>`,
  );
}

/** The ETags named by an `If-Match` or `If-None-Match` header value. */
function conditionTags(value: string): readonly string[] {
  return value.split(',').map((tag) => tag.trim());
}

function tagsMatch(header: string, etag: string): boolean {
  const tags = conditionTags(header);
  return tags.includes('*') || tags.includes(etag) || tags.includes(`W/${etag}`);
}

/**
 * Evaluate a request's conditions against the stored object, or `null` when the object is absent.
 * Returns the failing response, or `null` when the request may proceed. `If-Match` is evaluated
 * first, as RFC 9110 orders it; an absent object under `If-Match` is a 404, as the probe recorded.
 */
function failedCondition(
  request: Request,
  existing: StoredObject | undefined,
  resource: string,
): Response | null {
  const { method, headers } = request;
  const ifMatch = headers.get('if-match');
  const ifNoneMatch = headers.get('if-none-match');
  if (ifMatch !== null) {
    if (existing === undefined)
      return errorResponse(404, 'NoSuchKey', 'The specified key does not exist.', method, resource);
    if (!tagsMatch(ifMatch, existing.etag))
      return errorResponse(
        412,
        'PreconditionFailed',
        'At least one of the pre-conditions you specified did not hold.',
        method,
        resource,
      );
  }
  if (ifNoneMatch !== null && existing !== undefined && tagsMatch(ifNoneMatch, existing.etag)) {
    // A read answers 304; a write is refused with 412, which is what S3 does for `If-None-Match: *`.
    if (method === 'GET' || method === 'HEAD')
      return new Response(null, { status: 304, headers: { etag: existing.etag } });
    return errorResponse(
      412,
      'PreconditionFailed',
      'At least one of the pre-conditions you specified did not hold.',
      method,
      resource,
    );
  }
  return null;
}

function objectHeaders(object: StoredObject): Record<string, string> {
  return {
    etag: object.etag,
    'content-length': String(object.bytes.byteLength),
    'content-type': object.contentType,
    'last-modified': object.lastModified.toUTCString(),
    'accept-ranges': 'bytes',
    // The stored checksum of a single-object write comes back on every plain GET and HEAD, with
    // no `x-amz-checksum-mode` needed. A completed multipart object carries no `x-amz-checksum-*`
    // header at all (observed live against R2, COR-3047, 2026-12-12), so it stores none.
    ...(object.checksum !== undefined
      ? { [CHECKSUM_HEADER]: object.checksum, 'x-amz-checksum-type': 'COMPOSITE' }
      : {}),
  };
}

function noSuchKey(method: string, resource: string): Response {
  return errorResponse(404, 'NoSuchKey', 'The specified key does not exist.', method, resource);
}

function readObject(request: Request, existing: StoredObject | undefined, key: string): Response {
  const resource = `/${key}`;
  const refused = failedCondition(request, existing, resource);
  if (refused !== null) return refused;
  if (existing === undefined) return noSuchKey(request.method, resource);
  const headers = objectHeaders(existing);
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(existing.bytes.slice(), { status: 200, headers });
}

function encodeContinuationToken(lastKey: string): string {
  return Buffer.from(lastKey, 'utf8').toString('base64url');
}

function decodeContinuationToken(token: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(token)) return null;
  return Buffer.from(token, 'base64url').toString('utf8');
}

function parseMaxKeys(value: string | null): number | null {
  if (value === null) return S3_LIST_PAGE_SIZE;
  if (!/^\d+$/.test(value)) return null;
  return Math.min(Number(value), S3_LIST_PAGE_SIZE);
}

function listObjects(
  store: ReadonlyMap<string, StoredObject>,
  bucket: string,
  query: URLSearchParams,
): Response {
  const resource = `/${bucket}`;
  const prefix = query.get('prefix') ?? '';
  const maxKeys = parseMaxKeys(query.get('max-keys'));
  if (maxKeys === null)
    return errorResponse(
      400,
      'InvalidArgument',
      'Provided max-keys not an integer or within integer range.',
      'GET',
      resource,
    );
  const token = query.get('continuation-token');
  let after = query.get('start-after') ?? '';
  if (token !== null && token !== '') {
    const decoded = decodeContinuationToken(token);
    if (decoded === null)
      return errorResponse(
        400,
        'InvalidArgument',
        'The continuation token provided is incorrect.',
        'GET',
        resource,
      );
    after = decoded;
  }
  const matching = [...store.keys()]
    .filter((key) => key.startsWith(prefix) && (after === '' || key > after))
    .toSorted();
  const page = matching.slice(0, maxKeys);
  const truncated = matching.length > page.length;
  const contents = page
    .map((key) => {
      const object = store.get(key);
      if (object === undefined) return '';
      return `<Contents><Key>${escapeXml(key)}</Key><LastModified>${object.lastModified.toISOString()}</LastModified><ETag>${escapeXml(object.etag)}</ETag><Size>${object.bytes.byteLength}</Size><StorageClass>STANDARD</StorageClass></Contents>`;
    })
    .join('');
  const continuation =
    truncated && page.length > 0
      ? `<NextContinuationToken>${encodeContinuationToken(page[page.length - 1] ?? '')}</NextContinuationToken>`
      : '';
  return xmlResponse(
    200,
    `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${escapeXml(bucket)}</Name><Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${maxKeys}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${continuation}${contents}</ListBucketResult>`,
  );
}

/**
 * Write an object. The body is read before any condition is evaluated, and the condition check
 * and the store write then run with no `await` between them. Reading the body second would let two
 * `If-None-Match: *` writes both observe an absent key and both succeed.
 */
async function writeObject(state: ServerState, request: Request, key: string): Promise<Response> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  const resource = `/${key}`;
  const declared = declaredChecksum(request, bytes, resource);
  if (declared instanceof Response) return declared;
  const refused = failedCondition(request, state.store.get(key), resource);
  if (refused !== null) return refused;
  const etag = quotedEtag(bytes);
  state.store.set(key, {
    bytes,
    etag,
    lastModified: state.now(),
    contentType: request.headers.get('content-type') ?? 'application/octet-stream',
    ...(declared === undefined ? {} : { checksum: declared }),
  });
  return new Response(null, {
    status: 200,
    headers: { etag, ...(declared === undefined ? {} : { [CHECKSUM_HEADER]: declared }) },
  });
}

function sha256Base64(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('base64');
}

/**
 * The checksum a write declares in `x-amz-checksum-sha256`, `undefined` when it declares none, or
 * the error response: `400 InvalidDigest` for a value that is not a base64 SHA-256 digest and
 * `400 BadDigest` when the body does not hash to it. Both codes are in R2's error table
 * (https://developers.cloudflare.com/r2/api/error-codes/).
 */
function declaredChecksum(
  request: Request,
  bytes: Uint8Array,
  resource: string,
): string | undefined | Response {
  const declared = request.headers.get(CHECKSUM_HEADER);
  if (declared === null) return undefined;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(declared)) {
    return errorResponse(
      400,
      'InvalidDigest',
      'The checksum you specified is not valid.',
      request.method,
      resource,
    );
  }
  if (sha256Base64(bytes) !== declared) {
    return errorResponse(
      400,
      'BadDigest',
      'The SHA256 you specified did not match the calculated checksum.',
      request.method,
      resource,
    );
  }
  return declared;
}

function deleteObject(store: Map<string, StoredObject>, request: Request, key: string): Response {
  const existing = store.get(key);
  const resource = `/${key}`;
  const refused = failedCondition(request, existing, resource);
  if (refused !== null) return refused;
  store.delete(key);
  return new Response(null, { status: 204 });
}

function noSuchUpload(method: string, resource: string): Response {
  return errorResponse(
    404,
    'NoSuchUpload',
    'The specified multipart upload does not exist. The upload ID might be invalid, or the multipart upload might have been aborted or completed.',
    method,
    resource,
  );
}

/**
 * An upload ID is an opaque token, and R2 returns a different string for the same upload in each
 * response (observed live against R2, COR-3047, 2026-12-12): CreateMultipartUpload's ID and
 * ListMultipartUploads' ID for one upload differ, and every operation accepts either. The fake
 * keeps a stable internal ID and issues it with a per-response `_<suffix>`, which `internalUploadId`
 * strips (the internal ID never holds `_`).
 */
function issuedUploadId(uploadId: string): string {
  return `${uploadId}_${crypto.randomUUID()}`;
}

function internalUploadId(issued: string): string {
  const separator = issued.indexOf('_');
  return separator === -1 ? issued : issued.slice(0, separator);
}

function uploadFor(state: ServerState, key: string, uploadId: string): MultipartUpload | undefined {
  const upload = state.uploads.get(internalUploadId(uploadId));
  return upload !== undefined && upload.key === key ? upload : undefined;
}

/** CreateMultipartUpload: `POST /bucket/key?uploads`. */
function createUpload(state: ServerState, request: Request, key: string): Response {
  state.nextUpload += 1;
  const uploadId = `upload-${String(state.nextUpload).padStart(6, '0')}-${crypto.randomUUID()}`;
  state.uploads.set(uploadId, {
    key,
    uploadId,
    initiated: state.now(),
    contentType: request.headers.get('content-type') ?? 'application/octet-stream',
    parts: new Map(),
  });
  return xmlResponse(
    200,
    `<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>${escapeXml(state.bucket)}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${issuedUploadId(uploadId)}</UploadId></InitiateMultipartUploadResult>`,
  );
}

/** UploadPart: `PUT /bucket/key?partNumber=N&uploadId=ID`. A part number uploaded again replaces the part. */
async function uploadPart(
  state: ServerState,
  request: Request,
  key: string,
  query: URLSearchParams,
): Promise<Response> {
  const resource = `/${key}`;
  const bytes = new Uint8Array(await request.arrayBuffer());
  const upload = uploadFor(state, key, query.get('uploadId') ?? '');
  if (upload === undefined) return noSuchUpload(request.method, resource);
  const partText = query.get('partNumber') ?? '';
  const partNumber = /^\d+$/.test(partText) ? Number(partText) : 0;
  if (partNumber < 1 || partNumber > 10_000) {
    return errorResponse(
      400,
      'InvalidArgument',
      'Part number must be an integer between 1 and 10000, inclusive.',
      request.method,
      resource,
    );
  }
  // R2 answers an UploadPart that carries `x-amz-checksum-sha256` with 501, and verifies
  // `x-amz-checksum-crc32` (observed live against R2, COR-3047, 2026-12-12).
  if (request.headers.has(CHECKSUM_HEADER)) {
    return errorResponse(
      501,
      'NotImplemented',
      'A header you provided implies functionality that is not implemented.',
      request.method,
      resource,
    );
  }
  const declared = request.headers.get(CRC32_HEADER) ?? undefined;
  if (declared !== undefined && declared !== crc32Base64(bytes)) {
    return errorResponse(
      400,
      'BadDigest',
      'The CRC32 you specified did not match the calculated checksum.',
      request.method,
      resource,
    );
  }
  const etag = quotedEtag(bytes);
  upload.parts.set(partNumber, {
    bytes,
    etag,
    ...(declared === undefined ? {} : { checksumCrc32: declared }),
  });
  return new Response(null, {
    status: 200,
    headers: { etag, ...(declared === undefined ? {} : { [CRC32_HEADER]: declared }) },
  });
}

function crc32Base64(bytes: Uint8Array): string {
  const value = Buffer.alloc(4);
  value.writeUInt32BE(crc32(bytes));
  return value.toString('base64');
}

function unquote(etag: string): string {
  return etag.trim().replace(/^"|"$/g, '');
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

interface RequestedPart {
  readonly partNumber: number;
  readonly etag: string;
  readonly checksum: string | undefined;
}

function requestedParts(xml: string): RequestedPart[] | null {
  const parts: RequestedPart[] = [];
  for (const match of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
    const body = match[1] ?? '';
    const number = /<PartNumber>(\d+)<\/PartNumber>/.exec(body)?.[1];
    const etag = /<ETag>([\s\S]*?)<\/ETag>/.exec(body)?.[1];
    if (number === undefined || etag === undefined) return null;
    parts.push({
      partNumber: Number(number),
      etag: unescapeXml(etag),
      checksum: /<ChecksumCRC32>([\s\S]*?)<\/ChecksumCRC32>/.exec(body)?.[1],
    });
  }
  return parts.length === 0 ? null : parts;
}

/**
 * CompleteMultipartUpload: `POST /bucket/key?uploadId=ID`. Conditional headers apply to the
 * object being created (https://developers.cloudflare.com/r2/api/s3/api/, "Behaviors &
 * Limitations"). The object's ETag is the MD5 of the parts' MD5 digests with a `-<parts>` suffix,
 * and it carries no checksum (observed live against R2, COR-3047, 2026-12-12). A `<ChecksumCRC32>`
 * that differs from the stored part's is `InvalidPart`.
 */
async function completeUpload(
  state: ServerState,
  request: Request,
  key: string,
  query: URLSearchParams,
): Promise<Response> {
  const resource = `/${key}`;
  const text = await request.text();
  const upload = uploadFor(state, key, query.get('uploadId') ?? '');
  if (upload === undefined) return noSuchUpload(request.method, resource);
  const requested = requestedParts(text);
  if (requested === null) {
    return errorResponse(
      400,
      'MalformedXML',
      'The XML you provided was not well-formed or did not validate against our published schema.',
      request.method,
      resource,
    );
  }
  for (let index = 1; index < requested.length; index += 1) {
    if ((requested[index]?.partNumber ?? 0) <= (requested[index - 1]?.partNumber ?? 0)) {
      return errorResponse(
        400,
        'InvalidPartOrder',
        'The list of parts was not in ascending order.',
        request.method,
        resource,
      );
    }
  }
  const stored: StoredPart[] = [];
  for (const part of requested) {
    const held = upload.parts.get(part.partNumber);
    const checksumDiffers =
      part.checksum !== undefined &&
      held?.checksumCrc32 !== undefined &&
      part.checksum !== held.checksumCrc32;
    if (held === undefined || unquote(held.etag) !== unquote(part.etag) || checksumDiffers) {
      return errorResponse(
        400,
        'InvalidPart',
        'One or more of the specified parts could not be found. The part might not have been uploaded, or the specified entity tag might not have matched the entity tag of the part.',
        request.method,
        resource,
      );
    }
    stored.push(held);
  }
  const refused = failedCondition(request, state.store.get(key), resource);
  if (refused !== null) return refused;
  const bytes = new Uint8Array(stored.reduce((total, part) => total + part.bytes.byteLength, 0));
  let offset = 0;
  for (const part of stored) {
    bytes.set(part.bytes, offset);
    offset += part.bytes.byteLength;
  }
  const etag = `"${createHash('md5')
    .update(Buffer.concat(stored.map((part) => Buffer.from(unquote(part.etag), 'hex'))))
    .digest('hex')}-${stored.length}"`;
  state.store.set(key, {
    bytes,
    etag,
    lastModified: state.now(),
    contentType: upload.contentType,
  });
  state.uploads.delete(upload.uploadId);
  return xmlResponse(
    200,
    `<CompleteMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Location>/${escapeXml(state.bucket)}/${escapeXml(key)}</Location><Bucket>${escapeXml(state.bucket)}</Bucket><Key>${escapeXml(key)}</Key><ETag>${escapeXml(etag)}</ETag></CompleteMultipartUploadResult>`,
  );
}

/** AbortMultipartUpload: `DELETE /bucket/key?uploadId=ID`, `204`; an unknown upload is `404 NoSuchUpload`. */
function abortUpload(
  state: ServerState,
  request: Request,
  key: string,
  query: URLSearchParams,
): Response {
  const upload = uploadFor(state, key, query.get('uploadId') ?? '');
  if (upload === undefined) return noSuchUpload(request.method, `/${key}`);
  state.uploads.delete(upload.uploadId);
  return new Response(null, { status: 204 });
}

/**
 * ListMultipartUploads: `GET /bucket?uploads` with `prefix`, `key-marker`, `upload-id-marker` and
 * `max-uploads`, all of which R2 lists as supported
 * (https://developers.cloudflare.com/r2/api/s3/api/). Uploads sort by key, then upload ID. A
 * marker pair resumes after that upload; a key marker alone resumes after every upload of that key.
 */
function listUploads(state: ServerState, query: URLSearchParams): Response {
  const resource = `/${state.bucket}`;
  const prefix = query.get('prefix') ?? '';
  const maxText = query.get('max-uploads');
  if (maxText !== null && !/^\d+$/.test(maxText)) {
    return errorResponse(
      400,
      'InvalidArgument',
      'Provided max-uploads not an integer or within integer range.',
      'GET',
      resource,
    );
  }
  const maximum = Math.min(
    maxText === null ? S3_UPLOAD_PAGE_SIZE : Number(maxText),
    S3_UPLOAD_PAGE_SIZE,
  );
  const keyMarker = query.get('key-marker') ?? '';
  const uploadIdMarkerIssued = query.get('upload-id-marker') ?? '';
  const uploadIdMarker = internalUploadId(uploadIdMarkerIssued);
  const ordered = [...state.uploads.values()]
    .filter((upload) => upload.key.startsWith(prefix))
    .toSorted((left, right) =>
      left.key === right.key
        ? left.uploadId.localeCompare(right.uploadId)
        : left.key < right.key
          ? -1
          : 1,
    )
    .filter((upload) => {
      if (keyMarker === '') return true;
      if (uploadIdMarker === '') return upload.key > keyMarker;
      return (
        upload.key > keyMarker ||
        (upload.key === keyMarker && upload.uploadId.localeCompare(uploadIdMarker) > 0)
      );
    });
  const page = ordered.slice(0, maximum);
  const truncated = ordered.length > page.length;
  const last = page.at(-1);
  const next =
    truncated && last !== undefined
      ? `<NextKeyMarker>${escapeXml(last.key)}</NextKeyMarker><NextUploadIdMarker>${issuedUploadId(last.uploadId)}</NextUploadIdMarker>`
      : '';
  const uploads = page
    .map(
      (upload) =>
        `<Upload><Key>${escapeXml(upload.key)}</Key><UploadId>${issuedUploadId(upload.uploadId)}</UploadId><StorageClass>STANDARD</StorageClass><Initiated>${upload.initiated.toISOString()}</Initiated></Upload>`,
    )
    .join('');
  return xmlResponse(
    200,
    `<ListMultipartUploadsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>${escapeXml(state.bucket)}</Bucket><KeyMarker>${escapeXml(keyMarker)}</KeyMarker><UploadIdMarker>${escapeXml(uploadIdMarkerIssued)}</UploadIdMarker>${next}<MaxUploads>${maximum}</MaxUploads><IsTruncated>${truncated}</IsTruncated>${uploads}</ListMultipartUploadsResult>`,
  );
}

/** The queued failure that matches the request, consumed, or `null`. */
function takeFailure(state: ServerState, request: Request): Response | null {
  const index = state.failures.findIndex(
    (queued) => queued.method === undefined || queued.method === request.method,
  );
  const queued = state.failures[index];
  if (queued === undefined) return null;
  queued.remaining -= 1;
  if (queued.remaining <= 0) state.failures.splice(index, 1);
  return errorResponse(
    queued.status,
    queued.code,
    'The server could not complete the request.',
    request.method,
    new URL(request.url).pathname,
  );
}

function parseTarget(
  url: URL,
  bucket: string,
): { readonly key: string | null } | { readonly error: Response } {
  const segments = url.pathname.split('/');
  // `/bucket` and `/bucket/` address the bucket; `/bucket/a/b` addresses the key `a/b`.
  const requested = segments[1] ?? '';
  let name: string;
  let key: string;
  try {
    name = decodeURIComponent(requested);
    key = decodeURIComponent(segments.slice(2).join('/'));
  } catch {
    return {
      error: errorResponse(
        400,
        'InvalidURI',
        "Couldn't parse the specified URI.",
        'GET',
        url.pathname,
      ),
    };
  }
  if (name !== bucket)
    return {
      error: errorResponse(
        404,
        'NoSuchBucket',
        'The specified bucket does not exist.',
        'GET',
        `/${requested}`,
      ),
    };
  return { key: key === '' ? null : key };
}

async function handle(state: ServerState, request: Request): Promise<Response> {
  const { store, bucket } = state;
  const url = new URL(request.url);
  if (state.verifySignatures) {
    const unverified = verifyPresignedRequest(
      request,
      { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
      state.now(),
    );
    if (unverified !== null) {
      return errorResponse(
        unverified.status,
        unverified.code,
        unverified.message,
        request.method,
        url.pathname,
      );
    }
  }
  const injected = takeFailure(state, request);
  if (injected !== null) return injected;
  const target = parseTarget(url, bucket);
  if ('error' in target) return target.error;
  const { method } = request;
  const { key } = target;
  const query = url.searchParams;
  if (key === null) {
    if (method === 'GET' && query.get('list-type') === '2')
      return listObjects(store, bucket, query);
    if (method === 'GET' && query.has('uploads')) return listUploads(state, query);
    return errorResponse(
      501,
      'NotImplemented',
      'Only ListObjectsV2 and ListMultipartUploads are implemented on the bucket.',
      method,
      url.pathname,
    );
  }
  if (method === 'POST' && query.has('uploads')) return createUpload(state, request, key);
  if (method === 'POST' && query.has('uploadId')) return completeUpload(state, request, key, query);
  if (method === 'PUT' && query.has('uploadId')) return uploadPart(state, request, key, query);
  if (method === 'DELETE' && query.has('uploadId')) return abortUpload(state, request, key, query);
  if (method === 'GET' || method === 'HEAD') return readObject(request, store.get(key), key);
  if (method === 'PUT') return writeObject(state, request, key);
  if (method === 'DELETE') return deleteObject(store, request, key);
  return errorResponse(
    405,
    'MethodNotAllowed',
    'The specified method is not allowed against this resource.',
    method,
    url.pathname,
  );
}

/**
 * Start an S3-compatible server on `127.0.0.1` and an ephemeral port.
 *
 * Statuses follow the COR-1759 probe: a conditional `PUT` or `DELETE` with a stale `If-Match`
 * or an existing key under `If-None-Match` is `412 PreconditionFailed`; `If-Match` on an absent
 * key is `404 NoSuchKey`; a `DELETE` of an absent key is `204`. ETags are quoted MD5 digests and
 * round-trip verbatim into `If-Match`. Listing pages at {@link S3_LIST_PAGE_SIZE} keys with
 * `NextContinuationToken`. `Bun.S3Client.write` cannot send a condition, so a test of a conditional
 * write signs with `client.presign(...)` and sends the header with `fetch`.
 */
export function createS3TestServer(options: S3TestServerOptions = {}): S3TestServer {
  const bucket = options.bucket ?? 'test-bucket';
  if (bucket === '' || bucket.includes('/'))
    throw new TypeError(`An S3 test server needs a bucket name without slashes, got "${bucket}".`);
  const state: ServerState = {
    bucket,
    store: new Map<string, StoredObject>(),
    uploads: new Map<string, MultipartUpload>(),
    failures: [],
    now: options.now ?? (() => new Date()),
    verifySignatures: options.verifySignatures ?? false,
    nextUpload: 0,
  };
  const { store } = state;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => handle(state, request),
  });
  const hostname = server.hostname ?? '127.0.0.1';
  const port = server.port ?? 0;
  const endpoint = `http://${hostname}:${port}`;
  const stop = async (): Promise<void> => {
    await server.stop(true);
  };
  return {
    hostname,
    port,
    endpoint,
    bucket,
    clientOptions: () => ({
      endpoint,
      bucket,
      region: BUCKET_REGION,
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
    }),
    objects: () => new Map([...store].map(([key, object]) => [key, object.bytes.slice()])),
    put: (key, bytes, contentType = 'application/octet-stream') => {
      const copy = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes.slice();
      const etag = quotedEtag(copy);
      store.set(key, { bytes: copy, etag, lastModified: state.now(), contentType });
      return etag;
    },
    failNext: (failure) => {
      const times = failure.times ?? 1;
      if (!Number.isInteger(times) || times < 1) {
        throw new TypeError('A queued failure needs a whole number of times of at least 1.');
      }
      state.failures.push({
        method: failure.method?.toUpperCase(),
        status: failure.status,
        code: failure.code ?? FAILURE_CODES[failure.status] ?? `HTTP${failure.status}`,
        remaining: times,
      });
    },
    incompleteUploads: () =>
      [...state.uploads.values()].map(({ key, uploadId, initiated }) => ({
        key,
        uploadId,
        initiated: new Date(initiated),
      })),
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
