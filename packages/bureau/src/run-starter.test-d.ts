/**
 * Type-level guard: a method held through `SaysHowRunsBegin` cannot be called without saying how the
 * work begins, whether its options are written in the call, spread into it or kept in a variable.
 */
import type { BureauContexts, ContextInputRequest } from './bureau-types/contexts';
import type { BureauTasks, StartTaskOptions } from './bureau-types/tasks';
import type { SaysHowRunsBegin } from './run-starter';

declare const tasks: SaysHowRunsBegin<Pick<BureauTasks, 'start'>, 'start'>;
declare const contexts: SaysHowRunsBegin<Pick<BureauContexts, 'input'>, 'input'>;
declare const startOptions: StartTaskOptions;
declare const inputRequest: ContextInputRequest;

export const sayingIt = (): void => {
  void tasks.start('payer', 'Hello', { startedBy: undefined });
  void tasks.start('payer', 'Hello', { ...startOptions, startedBy: 'api-key' });
  void contexts.input('chat', { ...inputRequest, startedBy: undefined });
};

export const leavingItOut = (): void => {
  // @ts-expect-error: no options.
  void tasks.start('payer', 'Hello');
  // @ts-expect-error: options written in the call.
  void tasks.start('payer', 'Hello', { principal: 'owner' });
  // @ts-expect-error: options in a variable.
  void tasks.start('payer', 'Hello', startOptions);
  // @ts-expect-error: options spread into the call.
  void tasks.start('payer', 'Hello', { ...startOptions });
  // @ts-expect-error: a request in a variable.
  void contexts.input('chat', inputRequest);
};
