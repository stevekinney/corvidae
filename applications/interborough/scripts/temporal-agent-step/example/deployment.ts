import type { StepResult, StepSnapshot } from './whole-step';

export const exampleDefinition = 'remember-value-v1';
export const exampleWorkflowName = 'runExampleAgent';

type IncomingSnapshot = Omit<StepSnapshot, 'version'> & { readonly version: number };

export type ExampleStep = (request: {
  readonly definition: string;
  readonly input:
    | { readonly prompt: string }
    | {
        readonly snapshot: IncomingSnapshot;
        /** The result of an approved call, which replaces the parked one. */
        readonly toolResult?: { readonly callId: string; readonly content: string };
      };
}) => Promise<StepResult>;

export function deploymentOptions(args: readonly string[]) {
  const [address = '127.0.0.1:7233', namespace = 'default', taskQueue = 'corvidae-agent-example'] =
    args;
  return { address, namespace, taskQueue };
}
