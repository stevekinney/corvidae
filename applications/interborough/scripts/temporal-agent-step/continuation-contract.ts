import type { StepResult } from './activity';
import type { ExecutionReference } from './lifecycle-contract';

export type DefinitionRevision = 'fixture-v1' | 'fixture-v2';

interface Session {
  readonly sessionId: string;
  readonly parkAfterResume: boolean;
}

type Start = Session & {
  readonly kind: 'start';
  readonly historyEventLimit: number;
  readonly successorTaskQueue: string;
};

export type Checkpoint = Session & {
  readonly kind: 'checkpoint';
  readonly definition: DefinitionRevision;
  readonly snapshot: StepResult['snapshot'];
  readonly checkpointRunId: string;
  readonly checkpointHistoryLength: number;
};

export type ContinuationInput = Start | Checkpoint;

export interface ContinuationResult {
  readonly execution: ExecutionReference;
  readonly definition: DefinitionRevision;
  readonly workerDefault: DefinitionRevision;
  readonly checkpointRunId: string;
  readonly checkpointHistoryLength: number;
  readonly text: string;
}

export const parkedCheckpointName = 'parked-checkpoint';
