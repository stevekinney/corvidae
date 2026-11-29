import { failure, guarded, ObjectStoreError } from './operations.ts';
import type { ObjectPresigner } from './presign.ts';
import { drain, errorCodeFromBody, field, parseXml } from './s3.ts';

const MAXIMUM_EXPIRES_IN_SECONDS = 604_800;
const DEFAULT_UPLOAD_URL_LIFETIME_SECONDS = 3_600;
const REQUEST_LIFETIME_SECONDS = 300;
const MAXIMUM_PART_NUMBER = 10_000;

export type PresignedUploadOptions = {
  /** Seconds the URL stays valid, from 1 to 604800. Defaults to one hour. */
  readonly expiresIn?: number;
  /** When present it is part of the signature, so the client must send the same `Content-Type`. */
  readonly contentType?: string;
};

export type PresignedUploadPartOptions = {
  readonly uploadId: string;
  /** A whole number from 1 to 10000. */
  readonly partNumber: number;
  readonly expiresIn?: number;
};

export type MultipartUploadOptions = {
  readonly presigner: ObjectPresigner;
  readonly fetch?: typeof globalThis.fetch;
};

export type UploadedPart = {
  readonly partNumber: number;
  /** The `ETag` the store returned for the part, quoted exactly as received. */
  readonly etag: string;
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
  return presigner(key, {
    method: 'PUT',
    expiresIn,
    ...(options.contentType === undefined
      ? {}
      : { headers: { 'content-type': options.contentType } }),
  });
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
  return presigner(key, { method: 'PUT', expiresIn, query: { partNumber, uploadId } });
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
    .map(({ partNumber, etag }) => {
      partNumberOf(partNumber);
      if (typeof etag !== 'string' || etag === '') {
        throw new TypeError('Each part needs a non-empty etag.');
      }
      return { partNumber, etag };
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
        ({ partNumber, etag }) =>
          `<Part><PartNumber>${partNumber}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`,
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
  await guarded('ABORT_MULTIPART_UPLOAD', key, async () => {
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
    throw failure(
      response.status,
      errorCodeFromBody(text, response.status),
      'ABORT_MULTIPART_UPLOAD',
      key,
    );
  });
}
