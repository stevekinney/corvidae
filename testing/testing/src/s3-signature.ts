/**
 * Presigned-query verification for the in-process S3 server, written from the AWS Signature
 * Version 4 specification and independent of any signer under test.
 *
 * Cloudflare R2 accepts SigV4 presigned URLs on its S3 endpoint
 * (https://developers.cloudflare.com/r2/api/s3/presigned-urls/) and documents `403
 * SignatureDoesNotMatch` ("Request signature does not match calculated signature") and `403
 * AccessDenied` in its error codes (https://developers.cloudflare.com/r2/api/error-codes/). R2
 * does not document the code for an expired URL; this server answers `403 AccessDenied`, as S3
 * does, and the suite asserts only the 403 status the acceptance criterion names.
 */

import { createHash, createHmac } from 'node:crypto';

export interface SignatureCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface SignatureFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const MAXIMUM_EXPIRES_IN_SECONDS = 604_800;

function encodeComponent(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function hmac(key: string | Buffer, text: string): Buffer {
  return createHmac('sha256', key).update(text, 'utf8').digest();
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

function parseAmzDate(text: string): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (match === null) return null;
  const [, year, month, day, hour, minute, second] = match;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
}

function canonicalQuery(search: string): string {
  const pairs: [string, string][] = [];
  for (const part of search.replace(/^\?/, '').split('&')) {
    if (part === '') continue;
    const separator = part.indexOf('=');
    const rawName = separator === -1 ? part : part.slice(0, separator);
    const rawValue = separator === -1 ? '' : part.slice(separator + 1);
    const name = decodeURIComponent(rawName);
    if (name === 'X-Amz-Signature') continue;
    pairs.push([encodeComponent(name), encodeComponent(decodeURIComponent(rawValue))]);
  }
  return pairs
    .toSorted(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName ? compare(leftValue, rightValue) : compare(leftName, rightName),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
}

/**
 * Check a presigned request, or return `null` when it is not one (it has no `X-Amz-Signature`
 * query parameter) or when it verifies. The signature covers the method, the path as sent, every
 * query parameter, and the signed headers' values as the request carries them.
 */
export function verifyPresignedRequest(
  request: Request,
  credentials: SignatureCredentials,
  now: Date,
): SignatureFailure | null {
  const url = new URL(request.url);
  const query = url.searchParams;
  const signature = query.get('X-Amz-Signature');
  if (signature === null) return null;
  const malformed = (message: string): SignatureFailure => ({
    status: 400,
    code: 'AuthorizationQueryParametersError',
    message,
  });
  if (query.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') {
    return malformed('X-Amz-Algorithm only supports "AWS4-HMAC-SHA256".');
  }
  const credential = query.get('X-Amz-Credential')?.split('/') ?? [];
  const [accessKeyId, day, region, service, terminator] = credential;
  if (
    credential.length !== 5 ||
    day === undefined ||
    region === undefined ||
    service !== 's3' ||
    terminator !== 'aws4_request'
  ) {
    return malformed('Error parsing the X-Amz-Credential parameter.');
  }
  const time = query.get('X-Amz-Date') ?? '';
  const signedAt = parseAmzDate(time);
  if (signedAt === null || time.slice(0, 8) !== day) {
    return malformed("X-Amz-Date must be in the ISO8601 Long Format \"yyyyMMdd'T'HHmmss'Z'\".");
  }
  const expiresText = query.get('X-Amz-Expires') ?? '';
  const expiresIn = /^\d+$/.test(expiresText) ? Number(expiresText) : 0;
  if (expiresIn < 1 || expiresIn > MAXIMUM_EXPIRES_IN_SECONDS) {
    return malformed('X-Amz-Expires must be between 1 and 604800 seconds.');
  }
  if (accessKeyId !== credentials.accessKeyId) {
    return {
      status: 403,
      code: 'InvalidAccessKeyId',
      message: 'The Access Key Id you provided does not exist in our records.',
    };
  }
  if (now.getTime() > signedAt.getTime() + expiresIn * 1000) {
    return { status: 403, code: 'AccessDenied', message: 'Request has expired.' };
  }
  const signedHeaders = (query.get('X-Amz-SignedHeaders') ?? '').split(';');
  const canonicalHeaders = signedHeaders
    .map((name) => `${name}:${(request.headers.get(name) ?? '').trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const canonicalRequest = [
    request.method,
    url.pathname,
    canonicalQuery(url.search),
    canonicalHeaders,
    signedHeaders.join(';'),
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    time,
    scope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), 's3'),
    'aws4_request',
  );
  const expected = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');
  if (expected !== signature) {
    return {
      status: 403,
      code: 'SignatureDoesNotMatch',
      message:
        'The request signature we calculated does not match the signature you provided. Check your key and signing method.',
    };
  }
  return null;
}
