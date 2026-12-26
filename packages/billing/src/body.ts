/** Reading a request body from anyone, within a size and a time. */

/** How long a body may take to arrive. */
const BODY_TIMEOUT = 10_000;

/**
 * The bytes of a body, or the status that refuses it: 413 once it is longer than `limit` bytes, or
 * 408 once it has taken too long, leaving the rest unread.
 */
export async function bytesOf(
  request: Request,
  limit: number,
): Promise<Uint8Array<ArrayBuffer> | 408 | 413> {
  if (Number(request.headers.get('content-length')) > limit) {
    // Not waited for either: nothing promises that it settles.
    void request.body?.cancel().catch(() => {});
    return 413;
  }
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const late = Promise.withResolvers<'late'>();
  const timer = setTimeout(() => late.resolve('late'), BODY_TIMEOUT);
  /** Not waited for, since a sender that has stopped can keep it from settling. */
  const abandon = () => void reader.cancel().catch(() => {});
  try {
    for (;;) {
      const step = await Promise.race([reader.read(), late.promise]);
      if (step === 'late') {
        abandon();
        return 408;
      }
      if (step.done) break;
      size += step.value.byteLength;
      if (size > limit) {
        abandon();
        return 413;
      }
      chunks.push(step.value);
    }
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}
