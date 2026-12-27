/**
 * COR-3643 — a model call that says who it bills. The route that sends a call knows it, so it states it
 * on the call's own usage, where the run's accounting reads it. The value is the one held when the call
 * is sent: a connection changed or removed while the model answers changes nothing.
 */
import type { BillingSource, GenerateResponse, TokenUsage } from '@lostgradient/operative';

/**
 * The answer of `send` with `billing` on its usage, and on the usage of the error it fails with. A
 * usage that already says who it bills keeps that: the ChatGPT plan is a provider with no key, and
 * says `plan` itself. An answer with no usage is left as it is, and the run records that it does not
 * know who the call billed. An error with no usage is left as it is too, and the run records nothing
 * for that call: only the calls that were recorded count, and one refused before it was sent is none.
 */
export async function billedTo(
  billing: BillingSource,
  send: () => Promise<GenerateResponse>,
): Promise<GenerateResponse> {
  let response: GenerateResponse;
  try {
    response = await send();
  } catch (error) {
    if (error instanceof Error && 'usage' in error && isUsage(error.usage)) {
      Object.assign(error, { usage: { billing, ...error.usage } });
    }
    throw error;
  }
  return response.usage === undefined
    ? response
    : { ...response, usage: { billing, ...response.usage } };
}

function isUsage(value: unknown): value is TokenUsage {
  return typeof value === 'object' && value !== null && 'prompt' in value;
}
