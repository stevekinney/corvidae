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

/** The header that carries a CRC-32 checksum: the base64 of the 4-byte big-endian value. */
export const CHECKSUM_CRC32_HEADER = 'x-amz-checksum-crc32';

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

/**
 * The base64 CRC-32 (ISO-HDLC) of `bytes`, the value of `x-amz-checksum-crc32`. R2 rejects a
 * SHA-256 checksum on `UploadPart`, so parts carry this one.
 */
export function checksumCrc32(bytes: Uint8Array): string {
  let value = 0xffffffff;
  for (const byte of bytes) value = (CRC32_TABLE[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8);
  const crc = (value ^ 0xffffffff) >>> 0;
  return base64(new Uint8Array([crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff]));
}

/**
 * Whether a checksum the store reported covers the whole object. A multipart object reports a
 * composite value, a checksum of its part checksums with a `-<parts>` suffix, which says nothing
 * about the bytes.
 */
export function isWholeObjectChecksum(value: string): boolean {
  return !value.includes('-');
}
