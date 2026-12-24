import { toBase64Url } from './encoding.ts';

/** A new VAPID key pair as the two unpadded base64url strings `sendWebPush` accepts. */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  // A P-256 JWK's `d` is the 32-byte scalar, unpadded base64url (RFC 7518 section 6.2.2.1).
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  if (d === undefined) throw new Error('The runtime exported no private key');
  return { publicKey: toBase64Url(publicKey), privateKey: d };
}
