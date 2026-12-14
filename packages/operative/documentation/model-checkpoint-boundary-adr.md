# Operative model checkpoint proposal

Status is proposed. Any adoption decision belongs to the owner. The current supported boundary is the whole step, from generation through tools and the committed result.

## Recommendation

Keep whole-step durability as the production default. Consider a versioned model-response checkpoint only for workloads that measure a material cost from repeated provider calls. The spike avoided one provider request after an interrupted generation or tool result. It retained the same tool dispatches and required one extra record and write on every successful step.

The current rationale is recorded with the [durable runner](../src/durable/run-workflow.ts). The single loop owns the live conversation, tool registry, retries and hooks. The experiment reused the loop and placed the prototype checkpoint in the generate callback.

## Measurements

Run the spike and the existing controls from the repository root.

```sh
bun scripts/bun-test.ts packages/operative/scripts/model-checkpoint-spike.test.ts
bun scripts/bun-test.ts packages/operative/src/durable/run-workflow.test.ts packages/operative/src/cache/request-identity.test.ts
```

The spike runs a real one-step Operative agent with a synthetic provider and an Armorer tool. Each recovery creates a fresh agent. The prototype stores one serialized response keyed by version, run, step and definition. A separate synthetic provider receipt deduplicates the operation. The table counts the total work through completion, including the interrupted attempt.

| Interruption | Boundary | Provider requests | Tool dispatches | Provider effects | Checkpoint writes |
| --- | --- | --: | --: | --: | --: |
| After the model response | Whole step | 2 | 1 | 1 | 1 |
| After the model response | Model checkpoint | 1 | 1 | 1 | 2 |
| After the tool effect | Whole step | 2 | 2 | 1 | 1 |
| After the tool effect | Model checkpoint | 1 | 2 | 1 | 2 |
| After the whole-step commit | Whole step | 1 | 1 | 1 | 1 |
| After the whole-step commit | Model checkpoint | 1 | 1 | 1 | 2 |

The prototype's additional record was 231 bytes for the synthetic response. The saved provider receipt accounts for the single effect even when the tool dispatches twice. The test uses fresh agent instances and in-memory JSON round trips. It measures call and record counts. Storage latency, contention, provider billing and production crash rates require workload evidence.

## Compatibility and failure handling

Restoring a serialized response that called an older tool against the current tool definition produced a `NOT_FOUND` tool result and no effect. A fresh response under the current definition produced the intended effect. A durable response record needs the exact definition and tool scope from the original step. Recovery must reject an incompatible record or restore its pinned definition. The existing [cache](../src/cache/with-cache.ts) issues fresh tool-call IDs and clears a persisted streaming row reference on hits. A recovery checkpoint would follow its original operation identity and row history.

A production experiment would need a validated, versioned codec for provider response parts and tool calls. It would also have to preserve live conversation changes, approval and policy decisions, and usage accounting. A resumed step must maintain cancellation fences for both provider and tool calls. It also needs a durable operation receipt before any still-uncertain tool can be retried.

The current [whole-step recovery tests](../src/durable/run-workflow.test.ts) prove that committed model, tool and hook work is recovered from its memo and that an in-flight step is repeated. Keep that reader and write format for existing runs. A future checkpoint experiment should use an explicit opt-in format, qualify previous saved histories with the current reader, and document how the prior Worker and definition remain available during rollback.
