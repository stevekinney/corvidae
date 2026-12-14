import { decodeBase64Url, decodeJsonSegment, textEncoder } from './encoding.ts';
import { ChatgptSignInError } from './errors.ts';

export interface JsonWebKeyWithIdentifier extends JsonWebKey {
  kid?: string;
}

export interface IdTokenExpectations {
  issuer: string;
  audience: string;
  nonce: string;
  now: number;
  /** Returns the published keys; `refresh` asks for a fresh copy after an unknown `kid`. */
  keys: (refresh: boolean) => Promise<JsonWebKeyWithIdentifier[]>;
}

export interface VerifiedIdToken {
  subject: string;
  email: string | undefined;
}

/** Clock difference tolerated when judging expiry. */
const leewayMilliseconds = 60_000;

function invalid(reason: string): ChatgptSignInError {
  return new ChatgptSignInError('id_token_invalid', `The ID token was refused: ${reason}.`);
}

function algorithmFor(
  alg: unknown,
):
  | { import: RsaHashedImportParams | EcKeyImportParams; verify: AlgorithmIdentifier | EcdsaParams }
  | undefined {
  if (alg === 'RS256')
    return {
      import: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      verify: { name: 'RSASSA-PKCS1-v1_5' },
    };
  if (alg === 'ES256')
    return {
      import: { name: 'ECDSA', namedCurve: 'P-256' },
      verify: { name: 'ECDSA', hash: 'SHA-256' },
    };
  return undefined;
}

async function signatureMatches(
  key: JsonWebKeyWithIdentifier,
  algorithm: NonNullable<ReturnType<typeof algorithmFor>>,
  signature: Uint8Array,
  signed: Uint8Array,
): Promise<boolean> {
  try {
    const { kid: _identifier, ...jwk } = key;
    const imported = await crypto.subtle.importKey('jwk', jwk, algorithm.import, false, ['verify']);
    return await crypto.subtle.verify(
      algorithm.verify,
      imported,
      signature as BufferSource,
      signed as BufferSource,
    );
  } catch {
    return false;
  }
}

/**
 * Verifies an ID token's signature against the issuer's published keys, then its issuer, audience,
 * expiry and nonce. Throws `id_token_invalid`, naming the failed check and nothing from the token.
 */
export async function verifyIdToken(
  token: string,
  expectations: IdTokenExpectations,
): Promise<VerifiedIdToken> {
  const segments = token.split('.');
  if (segments.length !== 3) throw invalid('it is not a three-part token');
  const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];
  const header = decodeJsonSegment(headerSegment);
  const payload = decodeJsonSegment(payloadSegment);
  const signature = decodeBase64Url(signatureSegment);
  if (header === undefined || payload === undefined || signature === undefined)
    throw invalid('it cannot be decoded');
  const algorithm = algorithmFor(header['alg']);
  if (algorithm === undefined) throw invalid('its signing algorithm is not accepted');
  const signed = textEncoder.encode(`${headerSegment}.${payloadSegment}`);
  const keyIdentifier = typeof header['kid'] === 'string' ? header['kid'] : undefined;
  let verified = false;
  for (const refresh of [false, true]) {
    const published = await expectations.keys(refresh);
    const candidates = published.filter(
      (key) => keyIdentifier === undefined || key.kid === keyIdentifier,
    );
    for (const candidate of candidates)
      if (await signatureMatches(candidate, algorithm, signature, signed)) {
        verified = true;
        break;
      }
    if (verified || candidates.length > 0) break;
  }
  if (!verified) throw invalid('its signature does not match a published key');
  if (payload['iss'] !== expectations.issuer) throw invalid('its issuer is not the expected one');
  const audience = payload['aud'];
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.includes(expectations.audience))
    throw invalid('its audience is not this client identifier');
  const expiry = payload['exp'];
  if (typeof expiry !== 'number' || expiry * 1000 + leewayMilliseconds <= expectations.now)
    throw invalid('it has expired');
  if (payload['nonce'] !== expectations.nonce)
    throw invalid('its nonce does not match the attempt');
  const subject = payload['sub'];
  if (typeof subject !== 'string' || subject === '') throw invalid('it names no subject');
  const email = payload['email'];
  return { subject, email: typeof email === 'string' ? email : undefined };
}
