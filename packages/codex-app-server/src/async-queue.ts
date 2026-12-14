/**
 * An unbounded single-consumer queue that is also an async iterable. `end()` lets the consumer
 * drain what is already queued and then finish; `end(error)` does the same and then throws `error`
 * from the iteration. Both are idempotent, and a push after the end is dropped.
 */
export class AsyncQueue<Value> implements AsyncIterable<Value> {
  readonly #values: Value[] = [];
  #waiting: { resolve: () => void } | undefined;
  #ended = false;
  #failure: { error: unknown } | undefined;

  get ended(): boolean {
    return this.#ended;
  }

  push(value: Value): void {
    if (this.#ended) return;
    this.#values.push(value);
    this.#wake();
  }

  end(error?: unknown): void {
    if (this.#ended) return;
    this.#ended = true;
    if (error !== undefined) this.#failure = { error };
    this.#wake();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Value, void> {
    for (;;) {
      if (this.#values.length > 0) {
        yield this.#values.shift() as Value;
        continue;
      }
      if (this.#ended) {
        if (this.#failure !== undefined) throw this.#failure.error;
        return;
      }
      await new Promise<void>((resolve) => {
        this.#waiting = { resolve };
      });
    }
  }

  #wake(): void {
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.resolve();
  }
}
