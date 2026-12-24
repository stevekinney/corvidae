/**
 * Web Push message encryption: RFC 8291 key derivation over the `aes128gcm` content coding of
 * RFC 8188, as one record.
 *
 * This module is not an export of the package. It takes the salt and the sender's key pair as
 * arguments so a test can reproduce the RFC 8291 example; `sendWebPush` draws both fresh for every
 * message, and nothing a caller passes to it reaches them.
 */

import { concatenate } from './encoding.ts';

/** RFC 8291 section 4: 4096 octets, less the header, the delimiter and the tag. */
export const MAXIMUM_PAYLOAD_BYTES = 3993;

const RECORD_SIZE = 4096;
const encoder = new TextEncoder();

/** The subscription's side: its P-256 public key, as bytes and imported, and its secret. */
export type Recipient = {
  publicKeyBytes: Uint8Array<ArrayBuffer>;
  publicKey: CryptoKey;
  authenticationSecret: Uint8Array<ArrayBuffer>;
};

/** What one message is encrypted under. Never reused. */
export type MessageKeys = {
  salt: Uint8Array<ArrayBuffer>;
  senderPrivateKey: CryptoKey;
  senderPublicKeyBytes: Uint8Array<ArrayBuffer>;
};

/** A fresh salt and a fresh ECDH key pair. */
export async function createMessageKeys(): Promise<MessageKeys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  return {
    salt: crypto.getRandomValues(new Uint8Array(16)),
    senderPrivateKey: pair.privateKey,
    senderPublicKeyBytes: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

/** HKDF with SHA-256: the extract and expand steps of RFC 5869. */
async function derive(
  inputKeyingMaterial: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', inputKeyingMaterial, 'HKDF', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8),
  );
}

/** The request body: the content-coding header followed by the single encrypted record. */
export async function encryptPayload(
  plaintext: Uint8Array,
  recipient: Recipient,
  keys: MessageKeys,
): Promise<Uint8Array<ArrayBuffer>> {
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: recipient.publicKey },
      keys.senderPrivateKey,
      256,
    ),
  );
  // RFC 8291 section 3.3.
  const inputKeyingMaterial = await derive(
    sharedSecret,
    recipient.authenticationSecret,
    concatenate(
      encoder.encode('WebPush: info\0'),
      recipient.publicKeyBytes,
      keys.senderPublicKeyBytes,
    ),
    32,
  );
  // RFC 8188 sections 2.2 and 2.3. The record's sequence number is zero, so the nonce is used as is.
  const contentKey = await derive(
    inputKeyingMaterial,
    keys.salt,
    encoder.encode('Content-Encoding: aes128gcm\0'),
    16,
  );
  const nonce = await derive(
    inputKeyingMaterial,
    keys.salt,
    encoder.encode('Content-Encoding: nonce\0'),
    12,
  );
  const aesKey = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      aesKey,
      // 0x02 marks the last record (RFC 8188 section 2).
      concatenate(plaintext, new Uint8Array([2])),
    ),
  );
  // RFC 8188 section 2.1: salt, record size, key identifier length, key identifier.
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE);
  return concatenate(
    keys.salt,
    recordSize,
    new Uint8Array([keys.senderPublicKeyBytes.length]),
    keys.senderPublicKeyBytes,
    ciphertext,
  );
}
