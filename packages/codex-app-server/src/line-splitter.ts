import { StringDecoder } from 'node:string_decoder';

import { CodexLineLimitError } from './errors.ts';

/**
 * Splits a byte stream into newline-delimited lines. A multi-byte character split across two chunks
 * is decoded whole, a line split across chunks is joined, and a chunk holding several lines yields
 * all of them. A pending line past `limit` bytes throws `CodexLineLimitError`, whether or not its
 * newline has arrived, so a peer that never sends one cannot grow the buffer without bound.
 */
export class LineSplitter {
  readonly #decoder = new StringDecoder('utf8');
  readonly #limit: number;
  #pending = '';
  #pendingBytes = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** The complete, non-empty lines that `chunk` finishes. */
  push(chunk: Uint8Array | string): string[] {
    const text = typeof chunk === 'string' ? chunk : this.#decoder.write(Buffer.from(chunk));
    const lines: string[] = [];
    let start = 0;
    let newline = text.indexOf('\n', start);
    while (newline !== -1) {
      const line = this.#take(text.slice(start, newline));
      if (line.length > 0) lines.push(line);
      start = newline + 1;
      newline = text.indexOf('\n', start);
    }
    this.#append(text.slice(start));
    return lines;
  }

  #take(piece: string): string {
    this.#append(piece);
    const line = this.#pending.trim();
    this.#pending = '';
    this.#pendingBytes = 0;
    return line;
  }

  #append(piece: string): void {
    this.#pending += piece;
    this.#pendingBytes += Buffer.byteLength(piece);
    if (this.#pendingBytes > this.#limit) throw new CodexLineLimitError(this.#limit);
  }
}
