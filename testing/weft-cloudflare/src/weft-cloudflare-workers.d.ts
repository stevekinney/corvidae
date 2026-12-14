declare module 'cloudflare:workers' {
  /** The Worker's bindings, readable from any module without a request in hand. */
  export const env: Record<string, unknown>;

  /** The slice of a Durable Object's state that the engine host uses. */
  export interface DurableObjectStateSlice {
    storage: {
      sql: unknown;
      setAlarm(scheduledTime: number): Promise<void>;
      deleteAlarm(): Promise<void>;
      getAlarm(): Promise<number | null>;
      /** Resolves once every write so far is durable. */
      sync(): Promise<void>;
    };
    /** The object's name, when it was addressed by name. */
    id: { toString(): string };
    blockConcurrencyWhile<Result>(callback: () => Promise<Result>): Promise<Result>;
    /** Resets the object: its next request constructs a new instance from storage. */
    abort(reason?: string): void;
  }

  export class DurableObject {
    protected ctx: DurableObjectStateSlice;
    constructor(ctx: DurableObjectStateSlice, env: unknown);
  }
}
