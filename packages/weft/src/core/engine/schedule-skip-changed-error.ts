import { WeftError } from '../weft-error.ts';

/**
 * Thrown by `unskipScheduleOccurrence` when the caller named a `skipIdentity` and the occurrence is
 * skipped by another skip than that one, or by one with no identity (COR-3748). Nothing was written.
 * Read the schedule again and decide from the skip it has now.
 *
 * @example
 * ```ts
 * import { Engine, ScheduleSkipChangedError, workflow } from '@lostgradient/weft';
 *
 * const engine = new Engine();
 * engine.register(workflow({ name: 'report' }).execute(async function* () { return 'ok'; }));
 * await engine.schedule('report', null, '0 9 * * *', { id: 'daily-report' });
 * await engine.skipNextScheduleOccurrence('daily-report');
 * const [occurrence = 0] = (await engine.getSchedule('daily-report'))?.skippedOccurrences ?? [];
 * try {
 *   await engine.unskipScheduleOccurrence('daily-report', { occurrence, skipIdentity: 'another' });
 * } catch (error) {
 *   if (error instanceof ScheduleSkipChangedError) console.error(error.scheduleId, error.occurrence);
 * }
 * engine[Symbol.dispose]();
 * ```
 */
export class ScheduleSkipChangedError extends WeftError<'ScheduleSkipChangedError'> {
  /** The id of the schedule whose skip was to be taken back. */
  readonly scheduleId: string;
  /** The skipped occurrence the caller named, in milliseconds since the epoch. */
  readonly occurrence: number;

  constructor(scheduleId: string, occurrence: number) {
    super(
      'ScheduleSkipChangedError',
      `The run of schedule "${scheduleId}" at ${occurrence} is skipped by another skip than the ` +
        'one named. It changed after it was read; read it again.',
    );
    this.scheduleId = scheduleId;
    this.occurrence = occurrence;
  }
}
