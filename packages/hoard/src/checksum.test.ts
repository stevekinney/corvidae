import { describe, expect, test } from 'bun:test';
import { checksumCrc32 } from './checksum.ts';

const encoder = new TextEncoder();

describe('checksumCrc32', () => {
  test('matches the CRC-32/ISO-HDLC check value, base64 of 0xCBF43926 big-endian', () => {
    expect(checksumCrc32(encoder.encode('123456789'))).toBe('y/Q5Jg==');
  });

  test('is zero for no bytes and matches a second known vector', () => {
    expect(checksumCrc32(new Uint8Array())).toBe('AAAAAA==');
    // CRC-32 of "The quick brown fox jumps over the lazy dog" is 0x414FA339.
    expect(checksumCrc32(encoder.encode('The quick brown fox jumps over the lazy dog'))).toBe(
      'QU+jOQ==',
    );
  });
});
