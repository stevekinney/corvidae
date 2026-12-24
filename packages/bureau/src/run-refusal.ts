/**
 * COR-3502 — why a host refused a run something it needed, as a fixed code: never a message, a
 * person, an account or a provider's words. A host records it while the run is going
 * (`Bureau.recordRunRefusal`), the task record keeps it with a failed settlement, and only
 * `bureau.tasks.get` and `bureau.tasks.explain` answer it, to a caller the host lets read it at the
 * time of the read (`BureauHandlerOptions.readsRunRefusals`). No task view carries it, so nothing
 * else that reads a run can.
 *
 * @module run-refusal
 */

/** The codes. */
export const RUN_REFUSALS = ['plan-not-for-this-run'] as const;

/** Why a host refused a run. */
export type RunRefusal = (typeof RUN_REFUSALS)[number];

/** A stored value as a code, or `undefined` for one this build does not know. */
export function runRefusalOf(value: unknown): RunRefusal | undefined {
  return RUN_REFUSALS.find((refusal) => refusal === value);
}

/** What `bureau.tasks.explain` says of each, to a caller who may read it. */
export const RUN_REFUSAL_EXPLANATIONS: Readonly<
  Record<RunRefusal, { readonly summary: string; readonly remediation: string }>
> = {
  'plan-not-for-this-run': {
    summary:
      'The run was refused the plan its model runs on, because of how it was started or changed, or who has written in its chat.',
    remediation:
      'Give those people access to the plan and run it again, start it without them, or choose another model.',
  },
};
