import type { Tool, ToolContext } from 'armorer';

/** One deterministic tool result, failure, or barrier. */
export type FixtureToolStep =
  | { kind: 'resolve'; result: unknown }
  | { kind: 'reject'; error: unknown }
  | { kind: 'block'; barrier: string };

/** An Armorer tool with observed calls and explicit failure injection. */
export interface FixtureTool extends Tool {
  readonly callCount: number;
  readonly calls: readonly { params: unknown; context: ToolContext }[];
  reached(barrier: string): Promise<void>;
  release(barrier: string): void;
  settled(): Promise<
    readonly { index: number; outcome: 'resolved' | 'rejected'; value?: unknown; error?: unknown }[]
  >;
}

/** Consume the declared results in call order through a normal Armorer tool. */
export declare function createScriptedTool(
  name: string,
  script: readonly FixtureToolStep[],
): FixtureTool;
