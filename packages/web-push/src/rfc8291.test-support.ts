/**
 * The example of RFC 8291 section 5 and appendix A, and the path that reproduces it: the same
 * `encryptPayload` that `sendWebPush` calls, handed the RFC's salt and sender key.
 */

import { fromBase64Url, toBase64Url } from './encoding.ts';
import { encryptPayload } from './encryption.ts';

export const RFC_8291 = {
  plaintext: 'When I grow up, I want to be a watermelon',
  authenticationSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  receiverPublicKey:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  senderPrivateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  senderPublicKey:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: [
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT',
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  ].join(''),
};

function bytes(value: string): Uint8Array<ArrayBuffer> {
  const decoded = fromBase64Url(value);
  if (decoded === undefined) throw new Error('The RFC value is not base64url');
  return decoded;
}

/** The body this package produces for the example's inputs, as base64url. */
export async function encryptRfcExample(): Promise<string> {
  const senderPublicKeyBytes = bytes(RFC_8291.senderPublicKey);
  const senderPrivateKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(senderPublicKeyBytes.subarray(1, 33)),
      y: toBase64Url(senderPublicKeyBytes.subarray(33)),
      d: RFC_8291.senderPrivateKey,
    },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  const publicKeyBytes = bytes(RFC_8291.receiverPublicKey);
  const publicKey = await crypto.subtle.importKey(
    'raw',
    publicKeyBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const body = await encryptPayload(
    new TextEncoder().encode(RFC_8291.plaintext),
    { publicKeyBytes, publicKey, authenticationSecret: bytes(RFC_8291.authenticationSecret) },
    { salt: bytes(RFC_8291.salt), senderPrivateKey, senderPublicKeyBytes },
  );
  return toBase64Url(body);
}
