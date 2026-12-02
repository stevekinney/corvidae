declare module 'cloudflare:workers' {
  /** The Worker's bindings, readable from any module without a request in hand. */
  export const env: Record<string, unknown>;

  /** What a Workflow's `run` receives as `step`. */
  export interface WorkflowStep {
    do<Result>(name: string, callback: () => Promise<Result> | Result): Promise<Result>;
    sleep(name: string, duration: string | number): Promise<void>;
    sleepUntil(name: string, timestamp: Date | number): Promise<void>;
  }

  export abstract class WorkflowEntrypoint<Environment = unknown, Params = unknown> {
    protected env: Environment;
    constructor(ctx: unknown, env: Environment);
    abstract run(
      event: Readonly<{ payload: Params; timestamp: Date; instanceId: string }>,
      step: WorkflowStep,
    ): Promise<unknown>;
  }

  export class DurableObject {
    protected ctx: {
      storage: {
        sql: { exec(query: string): { toArray(): Record<string, unknown>[] } };
        get(key: string): Promise<unknown>;
        put(key: string, value: unknown): Promise<void>;
      };
    };
    constructor(ctx: unknown, env: unknown);
  }
}

declare module 'virtual:workerd-testing-fixture-dependency' {
  /** The original dependency. A test replaces it through `modules`, so the original never loads. */
  export const label: string;
}
