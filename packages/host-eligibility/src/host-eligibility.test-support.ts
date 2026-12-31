/**
 * One call of a connection the way production makes it (COR-3248): `bind`, then the bound
 * admission's `dispatch`, which `operative-openai/connection` runs the request through. It answers
 * with the value, or with the refusal's reason and class of cause.
 */
import { explain } from './host-eligibility.ts';
import type { HostEligibility, HostWorkload, SafeExplanation } from './port.ts';

/** What one bound call ended in. */
export type BoundCall<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly reason: string; readonly explanation: SafeExplanation };

/** Binds the connection and dispatches `run` under the admission production uses. */
export async function callBound<Value>(
  eligibility: HostEligibility,
  connectionId: string,
  workload: HostWorkload,
  run: (credential: string) => Promise<Value>,
): Promise<BoundCall<Value>> {
  const bound = await eligibility.bind(connectionId, workload);
  if (!bound.ok) return { ok: false, reason: bound.reason, explanation: bound.explanation };
  const result = await bound.admission.dispatch(bound.connection, bound.request, (handle) =>
    run(handle.reveal() ?? ''),
  );
  if (result.ok) return { ok: true, value: result.value };
  const { reason } = result.record;
  return { ok: false, reason, explanation: explain(reason) };
}
