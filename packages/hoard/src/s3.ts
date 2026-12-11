import { SaxesParser } from 'saxes';
import { CHECKSUM_SHA256_HEADER, checksumSha256, isWholeObjectChecksum } from './checksum.ts';
import {
  failure,
  guarded,
  ObjectStoreError,
  retrying,
  retryPolicy,
  type ListedObject,
  type ListedPage,
  type RetryOptions,
  type S3ObjectStoreOperations,
} from './operations.ts';
import type { ObjectPresigner } from './presign.ts';

const PRESIGNED_URL_LIFETIME_SECONDS = 300;
/** Asks the store to report the object's checksum on a read. R2 and S3 name it `x-amz-checksum-mode`. */
const CHECKSUM_MODE_HEADER = 'x-amz-checksum-mode';

export async function drain(response: Response): Promise<number> {
  await response.arrayBuffer();
  return response.status;
}

type XmlNode = { readonly name: string; readonly children: XmlNode[]; text: string };

/** Parse the listing as XML so malformed tokens and nested extension fields cannot impersonate root fields. */
export function parseXml(xml: string): XmlNode {
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    const node: XmlNode = { name: tag.name, children: [], text: '' };
    if (stack.length === 0) {
      if (root !== undefined) throw new Error('MalformedListing');
      root = node;
    } else {
      stack.at(-1)?.children.push(node);
    }
    stack.push(node);
  });
  const appendText = (text: string): void => {
    const current = stack.at(-1);
    if (current !== undefined) current.text += text;
    else if (text.trim() !== '') throw new Error('MalformedListing');
  };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', () => {
    if (stack.pop() === undefined) throw new Error('MalformedListing');
  });
  try {
    parser.write(xml).close();
  } catch {
    throw new Error('MalformedListing');
  }
  if (root === undefined || stack.length !== 0) throw new Error('MalformedListing');
  return root;
}

export function direct(node: XmlNode, name: string): readonly XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

export function field(node: XmlNode, name: string, required = false): string | undefined {
  const fields = direct(node, name);
  if (fields.length > 1 || (required && fields.length !== 1)) throw new Error('MalformedListing');
  const found = fields[0];
  if (found === undefined) return undefined;
  if (found.children.length !== 0) throw new Error('MalformedListing');
  return found.text;
}

function parseListing(xml: string): ListedPage {
  const root = parseXml(xml);
  if (root.name !== 'ListBucketResult') throw new Error('MalformedListing');
  const truncated = field(root, 'IsTruncated', true);
  if (truncated !== 'true' && truncated !== 'false') throw new Error('MalformedListing');
  const objects: ListedObject[] = [];
  for (const contents of direct(root, 'Contents')) {
    const key = field(contents, 'Key', true);
    if (key === undefined || key === '') throw new Error('MalformedListing');
    const size = field(contents, 'Size');
    objects.push({
      key,
      etag: field(contents, 'ETag') ?? '',
      size: size !== undefined && /^\d+$/.test(size) ? Number(size) : 0,
    });
  }
  const token = field(root, 'NextContinuationToken');
  if (truncated === 'true' && (token === undefined || token === ''))
    throw new Error('MalformedListing');
  const keyCount = field(root, 'KeyCount');
  if (keyCount !== undefined && (!/^\d+$/.test(keyCount) || Number(keyCount) !== objects.length))
    throw new Error('MalformedListing');
  return { objects, ...(token === undefined ? {} : { nextContinuationToken: token }) };
}

export type CreateS3ObjectOperationsOptions = {
  readonly presigner: ObjectPresigner;
  readonly bucket: string;
  readonly contentType: string;
  readonly fetch?: typeof globalThis.fetch;
  /** Bounds and delay for the requests that are safe to repeat: `read` and `list`. */
  readonly retry?: RetryOptions;
};

type WriteCondition = Parameters<S3ObjectStoreOperations['put']>[2];
type WriteResult = Awaited<ReturnType<S3ObjectStoreOperations['put']>>;
type StoredObject = { readonly bytes: Uint8Array; readonly etag: string };

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Create conditional S3 operations. All object reads and writes use signed fetch requests.
 *
 * A write carries an `x-amz-checksum-sha256` of its body, signed into the request, and a read
 * verifies the checksum the store reports for a whole object. `read` and `list` are retried on a
 * network error, a 5xx or a 429. A conditional `put` or `remove` is never re-issued blindly: when
 * its response is lost (a network error, so no HTTP response arrived) the key is read to learn
 * whether the write landed, and the request is re-issued at most once, only when the key is as it
 * was. A 5xx or 429 that did arrive is raised as an `ObjectStoreError` for the caller to resolve:
 * `@lostgradient/bungalow` reports such a write as `unknown`, and a retry here would hide it.
 */
export function createS3ObjectOperations(
  options: CreateS3ObjectOperationsOptions,
): S3ObjectStoreOperations {
  const send = options.fetch ?? globalThis.fetch;
  const policy = retryPolicy(options.retry);
  const url = (
    key: string,
    method: 'GET' | 'PUT' | 'DELETE',
    extra: {
      readonly query?: Record<string, string>;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    options.presigner(key, {
      method,
      bucket: options.bucket,
      expiresIn: PRESIGNED_URL_LIFETIME_SECONDS,
      ...(extra.query === undefined ? {} : { query: extra.query }),
      ...(extra.headers === undefined ? {} : { headers: extra.headers }),
    });

  const readStored = (key: string): Promise<StoredObject | undefined> =>
    retrying(policy, async () => {
      const response = await send(
        url(key, 'GET', { headers: { [CHECKSUM_MODE_HEADER]: 'ENABLED' } }),
        { headers: { [CHECKSUM_MODE_HEADER]: 'ENABLED' } },
      );
      if (response.status === 404) {
        await drain(response);
        return undefined;
      }
      if (!response.ok) throw failure(await drain(response), undefined, 'GET', key);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const reported = response.headers.get(CHECKSUM_SHA256_HEADER);
      if (
        reported !== null &&
        isWholeObjectChecksum(reported) &&
        (await checksumSha256(bytes)) !== reported
      ) {
        throw new ObjectStoreError('ChecksumMismatch', undefined, 'GET', key);
      }
      return { bytes, etag: response.headers.get('etag') ?? '' };
    });

  const sendPut = async (
    key: string,
    bytes: Uint8Array,
    condition: WriteCondition,
    checksum: string,
  ): Promise<WriteResult> => {
    const response = await send(
      url(key, 'PUT', { headers: { [CHECKSUM_SHA256_HEADER]: checksum } }),
      {
        method: 'PUT',
        headers: {
          'content-type': options.contentType,
          [CHECKSUM_SHA256_HEADER]: checksum,
          ...(condition.kind === 'absent'
            ? { 'if-none-match': '*' }
            : { 'if-match': condition.etag }),
        },
        body: new Uint8Array(bytes),
      },
    );
    const text = await response.text();
    if (response.ok) {
      const etag = response.headers.get('etag');
      return etag === null || etag === ''
        ? ({ outcome: 'written' } as const)
        : ({ outcome: 'written', etag } as const);
    }
    const status = response.status;
    if (status === 412 || (status === 404 && condition.kind === 'etag'))
      return { outcome: 'refused' } as const;
    throw failure(status, errorCodeFromBody(text, status), 'PUT', key);
  };

  const sendRemove = async (key: string, etag: string): Promise<'removed' | 'refused'> => {
    const response = await send(url(key, 'DELETE'), {
      method: 'DELETE',
      headers: { 'if-match': etag },
    });
    const status = await drain(response);
    if (response.ok) return 'removed';
    if (status === 412 || status === 404) return 'refused';
    throw failure(status, undefined, 'DELETE', key);
  };

  return {
    async list(prefix, continuationToken) {
      return guarded('LIST', prefix, () =>
        retrying(policy, async () => {
          const response = await send(
            url('', 'GET', {
              query: {
                'list-type': '2',
                prefix,
                ...(continuationToken === undefined
                  ? {}
                  : { 'continuation-token': continuationToken }),
              },
            }),
          );
          const text = await response.text();
          if (!response.ok) {
            throw failure(
              response.status,
              errorCodeFromBody(text, response.status),
              'LIST',
              prefix,
            );
          }
          try {
            return parseListing(text);
          } catch {
            throw new ObjectStoreError('MalformedListing', undefined, 'LIST', prefix);
          }
        }),
      );
    },
    read: (key) => guarded('GET', key, () => readStored(key)),
    put: (key, callerBytes, callerCondition) =>
      guarded('PUT', key, async () => {
        // Snapshot what the caller owns before the first await: the checksum, the request and the
        // comparison with a later read must all describe the same bytes and the same condition.
        const bytes = new Uint8Array(callerBytes);
        const condition: WriteCondition =
          callerCondition.kind === 'absent'
            ? { kind: 'absent' }
            : { kind: 'etag', etag: callerCondition.etag };
        const checksum = await checksumSha256(bytes);
        try {
          return await sendPut(key, bytes, condition, checksum);
        } catch (error) {
          if (error instanceof ObjectStoreError) throw error;
        }
        // The outcome is unknown: the write may have landed. Read the key before deciding.
        const current = await readStored(key);
        if (current !== undefined && sameBytes(current.bytes, bytes)) {
          return current.etag === ''
            ? ({ outcome: 'written' } as const)
            : ({ outcome: 'written', etag: current.etag } as const);
        }
        const unchanged =
          condition.kind === 'absent'
            ? current === undefined
            : current !== undefined && current.etag === condition.etag;
        if (!unchanged) return { outcome: 'refused' } as const;
        return sendPut(key, bytes, condition, checksum);
      }),
    remove: (key, etag) =>
      guarded('DELETE', key, async () => {
        try {
          return await sendRemove(key, etag);
        } catch (error) {
          if (error instanceof ObjectStoreError) throw error;
        }
        const current = await readStored(key);
        if (current === undefined) return 'removed' as const;
        if (current.etag !== etag) return 'refused' as const;
        return sendRemove(key, etag);
      }),
  };
}

export function errorCodeFromBody(text: string, status: number): string {
  try {
    const code = field(parseXml(text), 'Code');
    return code !== undefined && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : `HTTP${status}`;
  } catch {
    return `HTTP${status}`;
  }
}
