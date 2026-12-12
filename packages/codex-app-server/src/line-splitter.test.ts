import { describe, expect, test } from 'bun:test';

import { CodexLineLimitError } from './errors.ts';
import { LineSplitter } from './line-splitter.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('LineSplitter', () => {
  test('joins a line split across two chunks', () => {
    const splitter = new LineSplitter(1024);
    expect(splitter.push(bytes('{"a":'))).toEqual([]);
    expect(splitter.push(bytes('1}\n'))).toEqual(['{"a":1}']);
  });

  test('yields both lines when one chunk holds two', () => {
    expect(new LineSplitter(1024).push(bytes('{"a":1}\n{"b":2}\n'))).toEqual([
      '{"a":1}',
      '{"b":2}',
    ]);
  });

  test('drops blank lines and carriage returns', () => {
    expect(new LineSplitter(1024).push(bytes('\r\n{"a":1}\r\n\n'))).toEqual(['{"a":1}']);
  });

  test('decodes a character split across chunks', () => {
    const splitter = new LineSplitter(1024);
    const encoded = bytes('"é"\n');
    expect(splitter.push(encoded.slice(0, 2))).toEqual([]);
    expect(splitter.push(encoded.slice(2))).toEqual(['"é"']);
  });

  test('throws once a pending line passes the limit, before its newline arrives', () => {
    const splitter = new LineSplitter(8);
    expect(splitter.push(bytes('12345678'))).toEqual([]);
    expect(() => splitter.push(bytes('9'))).toThrow(CodexLineLimitError);
  });

  test('throws for a complete line longer than the limit', () => {
    expect(() => new LineSplitter(8).push(bytes('123456789\n'))).toThrow(CodexLineLimitError);
  });
});
