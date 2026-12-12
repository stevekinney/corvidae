/** The header that carries a SHA-256 checksum: the base64 of the 32-byte digest. */
export const CHECKSUM_SHA256_HEADER = 'x-amz-checksum-sha256';

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The base64 SHA-256 digest of `bytes`, the value of `x-amz-checksum-sha256`. */
export async function checksumSha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return base64(new Uint8Array(digest));
}

/**
 * Whether a checksum the store reported covers the whole object. A multipart object reports a
 * composite value, a checksum of its part checksums with a `-<parts>` suffix, which says nothing
 * about the bytes.
 */
export function isWholeObjectChecksum(value: string): boolean {
  return !value.includes('-');
}
