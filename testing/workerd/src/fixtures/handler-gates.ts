type Gate = { promise: Promise<void>; open(): void };

function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Two gates the fixture Worker's `/wait-until` route waits on, so a test controls when they settle. */
export const gates: Record<'first' | 'second', Gate> = { first: gate(), second: gate() };

/** The names of the gates whose `waitUntil` promise has settled, in the order they did. */
export const settled: string[] = [];
