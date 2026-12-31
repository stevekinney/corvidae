/** Tokens, hashes and person ids, as every stored format of this package writes them. */
const encoder = new TextEncoder();
const maximumPersonIdBytes = 256;

/** Bytes as base64url without padding. */
export const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** Base64url as bytes. Throws when the text is not base64url. */
export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) =>
    character.charCodeAt(0),
  );

/** Random bytes as base64url. */
export const randomToken = (bytes: number) =>
  base64Url(crypto.getRandomValues(new Uint8Array(bytes)));

/** A person's id as a key holds it: base64url of its UTF-8. */
export const personSegment = (personId: string) => base64Url(encoder.encode(personId));

/** SHA-256 of a text's own characters, not of any bytes they encode, as lower-case hexadecimal. */
export async function hashText(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings in a time that depends only on their length. */
export function equalHash(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/** Throws a `TypeError` unless the id is non-empty, well-formed and at most 256 bytes of UTF-8. */
export function requirePersonId(personId: string): void {
  const valid =
    typeof personId === 'string' &&
    personId !== '' &&
    personId.isWellFormed() &&
    encoder.encode(personId).length <= maximumPersonIdBytes;
  if (!valid) throw new TypeError('Invalid person id');
}
