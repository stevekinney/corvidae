/** Unpadded base64url (RFC 4648 section 5). */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** The bytes of an unpadded base64url string, or `undefined` when the value is not one. */
export function fromBase64Url(value: unknown): Uint8Array<ArrayBuffer> | undefined {
  // `atob` skips whitespace and accepts padding, so the alphabet is checked first.
  if (typeof value !== 'string' || value.length % 4 === 1 || !/^[A-Za-z0-9_-]*$/.test(value)) {
    return undefined;
  }
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Joins byte arrays into one. */
export function concatenate(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
