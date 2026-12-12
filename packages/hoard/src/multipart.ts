import { CHECKSUM_CRC32_HEADER, CHECKSUM_SHA256_HEADER, checksumCrc32 } from './checksum.ts';
import {
  failure,
  guarded,
  ObjectStoreError,
  retrying,
  retryPolicy,
  type RetryOptions,
} from './operations.ts';
import type { ObjectPresigner } from './presign.ts';
import { direct, drain, errorCodeFromBody, field, parseXml } from './s3.ts';

const MAXIMUM_EXPIRES_IN_SECONDS = 604_800;
const DEFAULT_UPLOAD_URL_LIFETIME_SECONDS = 3_600;
const REQUEST_LIFETIME_SECONDS = 300;
const MAXIMUM_PART_NUMBER = 10_000;

export type PresignedUploadOptions = {
  /** Seconds the URL stays valid, from 1 to 604800. Defaults to one hour. */
  readonly expiresIn?: number;
  /** When present it is part of the signature, so the client must send the same `Content-Type`. */
  readonly contentType?: string;
  /**
   * The base64 SHA-256 of the body (see `checksumSha256`). It is signed, so the client must send
   * it as `x-amz-checksum-sha256` and the store rejects a body that does not match.
   */
  readonly checksumSha256?: string;
};

export type PresignedUploadPartOptions = {
  readonly uploadId: string;
  /** A whole number from 1 to 10000. */
  readonly partNumber: number;
  readonly expiresIn?: number;
  /**
   * The base64 CRC-32 of the part (see `checksumCrc32`), signed so the client must send it as
   * `x-amz-checksum-crc32`. R2 rejects a SHA-256 on `UploadPart`.
   */
  readonly checksumCrc32?: string;
};

export type PresignedDownloadOptions = {
  /** Seconds the URL stays valid, from 1 to 604800. Defaults to one hour. */
  readonly expiresIn?: number;
};

export type MultipartUploadOptions = {
  readonly presigner: ObjectPresigner;
  readonly fetch?: typeof globalThis.fetch;
  /** Bounds and delay for the requests that are safe to repeat: aborting and listing uploads. */
  readonly retry?: RetryOptions;
};

export type UploadedPart = {
  readonly partNumber: number;
  /** The `ETag` the store returned for the part, quoted exactly as received. */
  readonly etag: string;
  /** The base64 CRC-32 of the part; when present it is sent in the completion for the store to check. */
  readonly checksumCrc32?: string;
};

/** An upload that was started and neither completed nor aborted. */
export type IncompleteUpload = {
  readonly key: string;
  /**
   * Opaque: R2 returns a different string for the same upload in each response, and accepts any of
   * them, so match uploads by `key`, never by comparing upload IDs.
   */
  readonly uploadId: string;
  /** When the store recorded the upload as started. */
  readonly initiated: Date;
};

export type IncompleteUploadPage = {
  readonly uploads: readonly IncompleteUpload[];
  /** Pass both back to `listIncompleteUploads` for the next page; absent on the last page. */
  readonly nextKeyMarker?: string | undefined;
  readonly nextUploadIdMarker?: string | undefined;
};

export type IncompleteUploadMarkers = {
  readonly keyMarker?: string;
  readonly uploadIdMarker?: string;
  /** At most this many uploads per page, 1 to 1000. */
  readonly maximumUploads?: number;
};

function expiry(expiresIn: number | undefined): number {
  const seconds = expiresIn ?? DEFAULT_UPLOAD_URL_LIFETIME_SECONDS;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAXIMUM_EXPIRES_IN_SECONDS) {
    throw new TypeError('expiresIn must be a whole number of seconds from 1 to 604800.');
  }
  return seconds;
}

function partNumberOf(partNumber: number): string {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAXIMUM_PART_NUMBER) {
    throw new TypeError('partNumber must be a whole number from 1 to 10000.');
  }
  return String(partNumber);
}

function requireKey(key: string): void {
  if (typeof key !== 'string' || key === '') throw new TypeError('key must be a non-empty string.');
}

function uploadIdOf(uploadId: string): string {
  if (typeof uploadId !== 'string' || uploadId === '') {
    throw new TypeError('uploadId must be a non-empty string.');
  }
  return uploadId;
}

function escapeXml(text: string): string {
  return text.replace(
    /[&<>]/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character,
  );
}

/** Presign a single-part `PUT` upload of one object. A `contentType` becomes part of the signature. */
export function presignObjectUpload(
  presigner: ObjectPresigner,
  key: string,
  options: PresignedUploadOptions = {},
): string {
  requireKey(key);
  const expiresIn = expiry(options.expiresIn);
  const headers = {
    ...(options.contentType === undefined ? {} : { 'content-type': options.contentType }),
    ...checksumHeader(options.checksumSha256),
  };
  return presigner(key, {
    method: 'PUT',
    expiresIn,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
  });
}

function checksumHeader(checksum: string | undefined): Record<string, string> {
  if (checksum === undefined) return {};
  if (!/^[A-Za-z0-9+/]{43}=$/.test(checksum)) {
    throw new TypeError('checksumSha256 must be the base64 of a 32-byte SHA-256 digest.');
  }
  return { [CHECKSUM_SHA256_HEADER]: checksum };
}

function crc32Header(checksum: string | undefined): Record<string, string> {
  if (checksum === undefined) return {};
  if (!/^[A-Za-z0-9+/]{6}==$/.test(checksum)) {
    throw new TypeError('checksumCrc32 must be the base64 of a 4-byte CRC-32 value.');
  }
  return { [CHECKSUM_CRC32_HEADER]: checksum };
}

/**
 * Presign a `GET` download URL that a client can fetch with no credentials. `expiresIn` is a whole
 * number of seconds from 1 to 604800 (default 3600); anything else throws a `TypeError`.
 */
export function presignObjectDownload(
  presigner: ObjectPresigner,
  key: string,
  options: PresignedDownloadOptions = {},
): string {
  requireKey(key);
  return presigner(key, { method: 'GET', expiresIn: expiry(options.expiresIn) });
}

/** Presign the `UploadPart` request for one part of a multipart upload. */
export function presignUploadPart(
  presigner: ObjectPresigner,
  key: string,
  options: PresignedUploadPartOptions,
): string {
  requireKey(key);
  const partNumber = partNumberOf(options.partNumber);
  const uploadId = uploadIdOf(options.uploadId);
  const expiresIn = expiry(options.expiresIn);
  const headers = crc32Header(options.checksumCrc32);
  return presigner(key, {
    method: 'PUT',
    expiresIn,
    query: { partNumber, uploadId },
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
  });
}

/**
 * Upload one part from the server with a signed `UploadPart` request that carries the part's
 * CRC-32 checksum, and return what `completeMultipartUpload` needs. Uploading a part number again
 * replaces the part, so a caller may repeat a failed call.
 */
export async function uploadPart(
  options: MultipartUploadOptions,
  key: string,
  part: { readonly uploadId: string; readonly partNumber: number; readonly bytes: Uint8Array },
): Promise<UploadedPart> {
  const { uploadId, partNumber } = part;
  const bytes = new Uint8Array(part.bytes);
  const checksum = checksumCrc32(bytes);
  const url = presignUploadPart(options.presigner, key, {
    uploadId,
    partNumber,
    expiresIn: REQUEST_LIFETIME_SECONDS,
    checksumCrc32: checksum,
  });
  const send = options.fetch ?? globalThis.fetch;
  return guarded('UPLOAD_PART', key, async () => {
    const response = await send(url, {
      method: 'PUT',
      headers: { [CHECKSUM_CRC32_HEADER]: checksum },
      body: bytes,
    });
    const text = await response.text();
    if (!response.ok) {
      throw failure(response.status, errorCodeFromBody(text, response.status), 'UPLOAD_PART', key);
    }
    const etag = response.headers.get('etag');
    if (etag === null || etag === '') {
      throw new ObjectStoreError('MalformedResponse', undefined, 'UPLOAD_PART', key);
    }
    return { partNumber, etag, checksumCrc32: checksum };
  });
}

/** Start a multipart upload with a signed `CreateMultipartUpload` request and return its upload ID. */
export async function startMultipartUpload(
  options: MultipartUploadOptions,
  key: string,
  start: { readonly contentType?: string } = {},
): Promise<string> {
  requireKey(key);
  const send = options.fetch ?? globalThis.fetch;
  return guarded('CREATE_MULTIPART_UPLOAD', key, async () => {
    const headers =
      start.contentType === undefined ? undefined : { 'content-type': start.contentType };
    const response = await send(
      options.presigner(key, {
        method: 'POST',
        expiresIn: REQUEST_LIFETIME_SECONDS,
        query: { uploads: '' },
        ...(headers === undefined ? {} : { headers }),
      }),
      { method: 'POST', ...(headers === undefined ? {} : { headers }) },
    );
    const text = await response.text();
    if (!response.ok) {
      throw failure(
        response.status,
        errorCodeFromBody(text, response.status),
        'CREATE_MULTIPART_UPLOAD',
        key,
      );
    }
    try {
      const root = parseXml(text);
      const uploadId = root.name === 'InitiateMultipartUploadResult' ? field(root, 'UploadId') : '';
      if (uploadId === undefined || uploadId === '') throw new Error('Malformed');
      return uploadId;
    } catch {
      throw new ObjectStoreError('MalformedResponse', undefined, 'CREATE_MULTIPART_UPLOAD', key);
    }
  });
}

/** Complete a multipart upload from its part numbers and ETags with a signed `CompleteMultipartUpload` request. */
export async function completeMultipartUpload(
  options: MultipartUploadOptions,
  key: string,
  completion: { readonly uploadId: string; readonly parts: readonly UploadedPart[] },
): Promise<void> {
  requireKey(key);
  const uploadId = uploadIdOf(completion.uploadId);
  if (completion.parts.length === 0) throw new TypeError('parts must not be empty.');
  if (completion.parts.length > MAXIMUM_PART_NUMBER) {
    throw new TypeError('parts must hold at most 10000 entries.');
  }
  const parts = completion.parts
    .map(({ partNumber, etag, checksumCrc32: checksum }) => {
      partNumberOf(partNumber);
      if (typeof etag !== 'string' || etag === '') {
        throw new TypeError('Each part needs a non-empty etag.');
      }
      crc32Header(checksum);
      return { partNumber, etag, checksum };
    })
    .toSorted((left, right) => left.partNumber - right.partNumber);
  for (let index = 1; index < parts.length; index += 1) {
    if (parts[index]?.partNumber === parts[index - 1]?.partNumber) {
      throw new TypeError('Each part number may appear only once.');
    }
  }
  const body =
    '<CompleteMultipartUpload>' +
    parts
      .map(
        ({ partNumber, etag, checksum }) =>
          `<Part><PartNumber>${partNumber}</PartNumber><ETag>${escapeXml(etag)}</ETag>${
            checksum === undefined ? '' : `<ChecksumCRC32>${checksum}</ChecksumCRC32>`
          }</Part>`,
      )
      .join('') +
    '</CompleteMultipartUpload>';
  const send = options.fetch ?? globalThis.fetch;
  await guarded('COMPLETE_MULTIPART_UPLOAD', key, async () => {
    const response = await send(
      options.presigner(key, {
        method: 'POST',
        expiresIn: REQUEST_LIFETIME_SECONDS,
        query: { uploadId },
      }),
      { method: 'POST', headers: { 'content-type': 'application/xml' }, body },
    );
    const text = await response.text();
    if (!response.ok) {
      throw failure(
        response.status,
        errorCodeFromBody(text, response.status),
        'COMPLETE_MULTIPART_UPLOAD',
        key,
      );
    }
    // S3 can answer 200 and then report a failure in the XML body.
    let root;
    try {
      root = parseXml(text);
    } catch {
      throw new ObjectStoreError('MalformedResponse', undefined, 'COMPLETE_MULTIPART_UPLOAD', key);
    }
    if (root.name !== 'CompleteMultipartUploadResult') {
      throw new ObjectStoreError(
        errorCodeFromBody(text, response.status),
        response.status,
        'COMPLETE_MULTIPART_UPLOAD',
        key,
      );
    }
  });
}

/** Abort a multipart upload with a signed `AbortMultipartUpload` request, discarding its uploaded parts. */
export async function abortMultipartUpload(
  options: MultipartUploadOptions,
  key: string,
  abort: { readonly uploadId: string },
): Promise<void> {
  requireKey(key);
  const uploadId = uploadIdOf(abort.uploadId);
  const send = options.fetch ?? globalThis.fetch;
  const policy = retryPolicy(options.retry);
  await guarded('ABORT_MULTIPART_UPLOAD', key, () =>
    retrying(policy, async () => {
      const response = await send(
        options.presigner(key, {
          method: 'DELETE',
          expiresIn: REQUEST_LIFETIME_SECONDS,
          query: { uploadId },
        }),
        { method: 'DELETE' },
      );
      if (response.ok) {
        await drain(response);
        return;
      }
      const text = await response.text();
      const code = errorCodeFromBody(text, response.status);
      // An upload that no longer exists is already gone: a retry after a lost response, or a
      // second cleaner, lands here.
      if (response.status === 404 && code === 'NoSuchUpload') return;
      throw failure(response.status, code, 'ABORT_MULTIPART_UPLOAD', key);
    }),
  );
}

function parseUploadListing(text: string): IncompleteUploadPage {
  const root = parseXml(text);
  if (root.name !== 'ListMultipartUploadsResult') throw new Error('Malformed');
  const truncated = field(root, 'IsTruncated', true);
  if (truncated !== 'true' && truncated !== 'false') throw new Error('Malformed');
  const uploads = direct(root, 'Upload').map((node) => {
    const key = field(node, 'Key', true);
    const uploadId = field(node, 'UploadId', true);
    const initiated = new Date(field(node, 'Initiated', true) ?? '');
    if (key === undefined || key === '' || uploadId === undefined || uploadId === '') {
      throw new Error('Malformed');
    }
    if (Number.isNaN(initiated.getTime())) throw new Error('Malformed');
    return { key, uploadId, initiated };
  });
  if (truncated === 'false') return { uploads };
  const nextKeyMarker = field(root, 'NextKeyMarker');
  const nextUploadIdMarker = field(root, 'NextUploadIdMarker');
  if (nextKeyMarker === undefined || nextKeyMarker === '') throw new Error('Malformed');
  return {
    uploads,
    nextKeyMarker,
    ...(nextUploadIdMarker === undefined || nextUploadIdMarker === ''
      ? {}
      : { nextUploadIdMarker }),
  };
}

/**
 * List one page of the uploads under `prefix` that were started and neither completed nor
 * aborted, with a signed `ListMultipartUploads` request. Pass the page's `nextKeyMarker` and
 * `nextUploadIdMarker` back for the next page. The request is retried on a transient failure.
 */
export async function listIncompleteUploads(
  options: MultipartUploadOptions,
  prefix: string,
  page: IncompleteUploadMarkers = {},
): Promise<IncompleteUploadPage> {
  if (typeof prefix !== 'string') throw new TypeError('prefix must be a string.');
  const { maximumUploads } = page;
  if (
    maximumUploads !== undefined &&
    (!Number.isInteger(maximumUploads) || maximumUploads < 1 || maximumUploads > 1_000)
  ) {
    throw new TypeError('maximumUploads must be a whole number from 1 to 1000.');
  }
  const send = options.fetch ?? globalThis.fetch;
  const policy = retryPolicy(options.retry);
  return guarded('LIST_MULTIPART_UPLOADS', prefix, () =>
    retrying(policy, async () => {
      const response = await send(
        options.presigner('', {
          method: 'GET',
          expiresIn: REQUEST_LIFETIME_SECONDS,
          query: {
            uploads: '',
            prefix,
            ...(page.keyMarker === undefined ? {} : { 'key-marker': page.keyMarker }),
            ...(page.uploadIdMarker === undefined
              ? {}
              : { 'upload-id-marker': page.uploadIdMarker }),
            ...(maximumUploads === undefined ? {} : { 'max-uploads': String(maximumUploads) }),
          },
        }),
      );
      const text = await response.text();
      if (!response.ok) {
        throw failure(
          response.status,
          errorCodeFromBody(text, response.status),
          'LIST_MULTIPART_UPLOADS',
          prefix,
        );
      }
      try {
        return parseUploadListing(text);
      } catch {
        throw new ObjectStoreError(
          'MalformedResponse',
          undefined,
          'LIST_MULTIPART_UPLOADS',
          prefix,
        );
      }
    }),
  );
}

/**
 * Abort every incomplete upload under `prefix` that was started before `startedBefore`, and return
 * the ones it aborted. An upload started at or after that instant, and every completed object, is
 * left alone. An upload that disappears before its abort counts as aborted. The instant is
 * compared with the store's own recorded start time, so pick it from `listIncompleteUploads`
 * rather than the local clock when the two may differ.
 */
export async function abortIncompleteUploads(
  options: MultipartUploadOptions,
  prefix: string,
  cleanup: { readonly startedBefore: Date },
): Promise<readonly IncompleteUpload[]> {
  // Snapshot the instant before the first await: the caller owns the Date and may change it.
  const cutoff =
    cleanup.startedBefore instanceof Date ? cleanup.startedBefore.getTime() : Number.NaN;
  if (Number.isNaN(cutoff)) {
    throw new TypeError('startedBefore must be a valid Date.');
  }
  const aborted: IncompleteUpload[] = [];
  let markers: IncompleteUploadMarkers = {};
  for (;;) {
    const page = await listIncompleteUploads(options, prefix, markers);
    for (const upload of page.uploads) {
      if (upload.initiated.getTime() >= cutoff) continue;
      await abortMultipartUpload(options, upload.key, { uploadId: upload.uploadId });
      aborted.push(upload);
    }
    if (page.nextKeyMarker === undefined) return aborted;
    markers = {
      keyMarker: page.nextKeyMarker,
      ...(page.nextUploadIdMarker === undefined ? {} : { uploadIdMarker: page.nextUploadIdMarker }),
    };
  }
}
