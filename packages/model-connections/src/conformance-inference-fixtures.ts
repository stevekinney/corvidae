import type {
  AdapterContext,
  AdapterEvent,
  ConformanceLane,
  ConformanceMode,
  ProviderAdapter,
} from './conformance-types.ts';

/**
 * A lane's fixtures: what a case sends and how it reaches the adapter. The direct-inference lane
 * and the harness lane never share one, so an adapter cannot pass one by implementing the other.
 */
export interface LaneFixture {
  readonly lane: ConformanceLane;
  /** What the request says. Distinct per mode, so a swapped or canned answer is visible. */
  content(mode: ConformanceMode): string;
  /** How many provider calls one request makes. */
  readonly units: number;
  /** The adapter's entry for this lane, or `undefined` when it has none. */
  invoke(
    adapter: ProviderAdapter,
    context: AdapterContext,
    content: string,
  ): AsyncIterable<AdapterEvent> | undefined;
}

/** Direct model inference: a prompt in, a stream of text out, one provider call per segment. */
export const inferenceFixture: LaneFixture = {
  lane: 'inference',
  content: (mode) => `inference-request-${mode} alpha beta`,
  units: 3,
  invoke: (adapter, context, content) => adapter.infer?.(context, { prompt: content, segments: 3 }),
};
