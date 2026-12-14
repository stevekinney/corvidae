/** The text and requested tool calls returned by a scripted model. */
export interface FixtureReply {
  content: string;
  toolCalls: { name: string; arguments: unknown }[];
}

/** One deterministic response, stream, barrier, or failure. */
export type FixtureModelStep =
  | { kind: 'respond'; response: FixtureReply }
  | { kind: 'stream'; chunks: readonly unknown[] }
  | { kind: 'block'; barrier: string }
  | { kind: 'fail'; error: unknown }
  | { kind: 'ignore-abort'; then: FixtureModelStep };

/** A scripted model that captures the context passed in by the test host. */
export interface FixtureModel<Context extends object> {
  (context: Context): Promise<FixtureReply>;
  readonly callCount: number;
  readonly calls: readonly { context: Context; traceContext: unknown }[];
  reached(barrier: string): Promise<void>;
  release(barrier: string): void;
}

/** Consume the script in call order without invoking a provider. */
export declare function createScriptedGenerate<Context extends object>(
  script: readonly FixtureModelStep[],
): FixtureModel<Context>;
