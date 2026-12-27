/**
 * The queue that belongs to one paired Worker (COR-3273). Every queue of this shape is reserved, so
 * the host, its engine and the Workers page agree on which sessions are a person's own Worker.
 *
 * It imports nothing, because the browser reads it too: the Workers page draws a paired Worker in a
 * section of its own, from its pairing, so whatever lists Weft's workers leaves its session out.
 *
 * @module personal-queue
 */

const PERSONAL_QUEUE = /^worker-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;

/** The queue of one installation. */
export const personalQueue = (installationId: string): string => `worker-${installationId}`;

/** The installation whose own queue this is, or `undefined` for an ordinary queue. */
export const installationOfQueue = (queue: string): string | undefined =>
  PERSONAL_QUEUE.exec(queue)?.[1];
