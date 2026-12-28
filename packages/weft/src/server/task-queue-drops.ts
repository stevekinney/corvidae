/**
 * Tells the server which waiting tasks a `TaskQueue` dropped because they waited too long, so what it
 * tracks for them ends too (COR-3676). Kept out of the queue's exported class, whose hosts have the
 * completion callback for this.
 */
type DropListener = (operationId: string) => void;

const listeners = new WeakMap<object, DropListener>();

/** Call `listener` for each waiting task that `queue` drops. */
export function onPendingTaskDropped(queue: object, listener: DropListener): void {
  listeners.set(queue, listener);
}

/** Say that `queue` dropped a waiting task. */
export function announcePendingTaskDropped(queue: object, operationId: string): void {
  listeners.get(queue)?.(operationId);
}
