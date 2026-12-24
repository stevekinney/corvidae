/**
 * A browser's side of a subscription, written against `node:crypto` so it shares no code with the
 * sender: it decrypts what `sendWebPush` posted, following RFC 8291 section 3.4 as a user agent.
 */

import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { generateVapidKeys } from './generate-keys.ts';
import type { PushSubscription, SendWebPushOptions } from './send.ts';

export type SentRequest = { url: string; init: RequestInit; headers: Headers; body: Buffer };

export function createSubscriber(endpoint = 'https://push.example.net/push/secret-capability') {
  const userAgent = createECDH('prime256v1');
  const publicKey = userAgent.generateKeys();
  const authenticationSecret = randomBytes(16);
  const subscription: PushSubscription = {
    endpoint,
    keys: {
      p256dh: publicKey.toString('base64url'),
      auth: authenticationSecret.toString('base64url'),
    },
  };

  function decrypt(body: Buffer): Buffer {
    const salt = body.subarray(0, 16);
    const senderPublicKey = body.subarray(21, 21 + body.readUInt8(20));
    const record = body.subarray(21 + body.readUInt8(20));
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), publicKey, senderPublicKey]);
    const inputKeyingMaterial = Buffer.from(
      hkdfSync(
        'sha256',
        userAgent.computeSecret(senderPublicKey),
        authenticationSecret,
        keyInfo,
        32,
      ),
    );
    const derive = (info: string, length: number) =>
      Buffer.from(hkdfSync('sha256', inputKeyingMaterial, salt, info, length));
    const decipher = createDecipheriv(
      'aes-128-gcm',
      derive('Content-Encoding: aes128gcm\0', 16),
      derive('Content-Encoding: nonce\0', 12),
    );
    decipher.setAuthTag(record.subarray(-16));
    const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
    if (padded.at(-1) !== 2) throw new Error('The record does not end with the last-record mark');
    return padded.subarray(0, -1);
  }

  return { subscription, decrypt };
}

/** A push service that records each request and answers with `respond`. */
export function createPushService(respond: () => Response | Promise<Response>) {
  const requests: SentRequest[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    requests.push({
      url,
      init,
      headers: new Headers(init.headers),
      body: Buffer.from(init.body as Uint8Array),
    });
    return respond();
  };
  return { requests, fetch };
}

export async function createVapid(): Promise<SendWebPushOptions['vapid']> {
  return { ...(await generateVapidKeys()), subject: 'mailto:push@example.com' };
}
