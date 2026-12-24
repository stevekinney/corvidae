/** VAPID (RFC 8292): the `Authorization` header that identifies the application server. */

import { concatenate, fromBase64Url, toBase64Url } from './encoding.ts';
import { WebPushError } from './errors.ts';

/** RFC 8292 section 2 allows at most 24 hours; half leaves room for clock skew. */
const TOKEN_LIFETIME_SECONDS = 43_200;

const encoder = new TextEncoder();

/** An application server's signing identity, checked for shape. */
export type SigningIdentity = {
  publicKey: string;
  publicKeyBytes: Uint8Array<ArrayBuffer>;
  privateKey: string;
  subject: string;
};

/** Checks the shape of the keys and the contact URI, reading each value once. */
export function parseSigningIdentity(vapid: unknown): SigningIdentity {
  if (typeof vapid !== 'object' || vapid === null) {
    throw new WebPushError('invalid-vapid-keys', 'The `vapid` option is required');
  }
  const { publicKey, privateKey, subject } = vapid as Record<string, unknown>;
  const publicKeyBytes = fromBase64Url(publicKey);
  if (publicKeyBytes?.length !== 65 || publicKeyBytes[0] !== 4) {
    throw new WebPushError(
      'invalid-vapid-keys',
      'The VAPID public key must be 65 bytes, uncompressed, as unpadded base64url',
    );
  }
  if (fromBase64Url(privateKey)?.length !== 32) {
    throw new WebPushError(
      'invalid-vapid-keys',
      'The VAPID private key must be 32 bytes as unpadded base64url',
    );
  }
  if (typeof subject !== 'string' || !/^(mailto:.|https:\/\/.)/.test(subject)) {
    throw new WebPushError('invalid-option', 'The VAPID subject must be a mailto: or https: URI');
  }
  return {
    publicKey: publicKey as string,
    publicKeyBytes,
    privateKey: privateKey as string,
    subject,
  };
}

function segment(value: object): string {
  return toBase64Url(encoder.encode(JSON.stringify(value)));
}

/** The header for one request to `audience`, the origin of the push resource. */
export async function vapidAuthorization(
  identity: SigningIdentity,
  audience: string,
  now: number,
): Promise<string> {
  const unsigned = `${segment({ typ: 'JWT', alg: 'ES256' })}.${segment({
    aud: audience,
    exp: Math.floor(now / 1000) + TOKEN_LIFETIME_SECONDS,
    sub: identity.subject,
  })}`;
  let signature: ArrayBuffer;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(identity.publicKeyBytes.subarray(1, 33)),
        y: toBase64Url(identity.publicKeyBytes.subarray(33)),
        d: identity.privateKey,
      },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      encoder.encode(unsigned),
    );
  } catch {
    throw new WebPushError('invalid-vapid-keys', 'The VAPID keys are not a P-256 key pair');
  }
  const token = `${unsigned}.${toBase64Url(concatenate(new Uint8Array(signature)))}`;
  return `vapid t=${token}, k=${identity.publicKey}`;
}
