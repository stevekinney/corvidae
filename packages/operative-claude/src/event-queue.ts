/** Carries events out of the dispatched call to the runner's iterator. */
export interface EventQueue<Value> extends AsyncIterable<Value> {
  push(value: Value): void;
  /** No more values: the iterator ends once it has yielded what was pushed. */
  close(): void;
}

export function createEventQueue<Value>(): EventQueue<Value> {
  const values: Value[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  const signal = (): void => {
    wake?.();
    wake = undefined;
  };
  return {
    push(value) {
      if (closed) return;
      values.push(value);
      signal();
    },
    close() {
      closed = true;
      signal();
    },
    async *[Symbol.asyncIterator]() {
      let next = 0;
      for (;;) {
        if (next < values.length) {
          yield values[next++] as Value;
          continue;
        }
        if (closed) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}
