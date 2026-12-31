/**
 * Whose a workflow is that a workflow file starts, where it takes a store on a disk or a network to
 * tell: a run that must not begin, and two Bureaus over one store and one directory of files, one of
 * which saves as the other does. `run-starter-stores.test.ts` runs these on SQLite and
 * `run-starter-stores.integration.test.ts` on PostgreSQL.
 */
import type { Storage } from '@lostgradient/storage';
import { afterEach, describe, expect, it } from 'bun:test';
import { readFile as readDiskFile, writeFile as writeDiskFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { RunStarter } from '../run-starter.ts';
import { cleanUp } from './expired-reviews.test-support.ts';
import {
  anHourLater,
  type Automation,
  definitionOf,
  ended,
  FILE_RECORD,
  openAutomation,
  PLUGIN_TRIGGER,
  readFile,
  retryDoesNothing,
  saveFile,
  SCHEDULE,
  startedBy,
  switchFile,
  unreadable,
  type Who,
  workflowDirectory,
} from './automation.test-support.ts';

/** Each host holds the workflows it started, as the hosts of one deployment do. */
const SEVERAL_HOSTS = { durableOwnership: { ownership: 'workflow-lease' } } as const;

/** One host of two, whose writes of a file wait to be let through. */
interface Host {
  readonly automation: Automation;
  /** Has the next write of a file wait: `arrives` once it is there, and goes on once `released`. */
  hold(): { readonly arrives: Promise<void>; release(): void };
  /** Called as a file is written, before the host hears of it. */
  whenWritten: (() => void) | undefined;
}

/**
 * Declares the tests on a store. `openStore` makes a new store, and resolves how to open one more
 * handle on it; each is closed by `cleanUp`.
 */
export function describeRunStarterOn(name: string, openStore: () => () => Storage): void {
  describe(`a workflow that a workflow file starts, on ${name}`, () => {
    afterEach(cleanUp);

    it('does nothing when who wrote the file cannot be read, and says so', async () => {
      const automation = await openAutomation({ storage: openStore()() });
      await saveFile(automation, 'key', 'made', definitionOf(SCHEDULE));
      await unreadable(automation);

      const instance = await startedBy(automation, 'made', () => anHourLater(automation.bureau));

      expect(await ended(automation, instance)).toBe('failed');
      expect(automation.ran).toEqual([]);
      expect(automation.reported).toContainEqual(
        expect.stringContaining('Could not tell who last wrote workflow "made"'),
      );
      await retryDoesNothing(automation, instance);
    });

    it('does nothing when whose it is cannot be saved with it', async () => {
      const automation = await openAutomation({ storage: openStore()() });
      await saveFile(automation, 'key', 'made', definitionOf(SCHEDULE));
      automation.store.refuses = 'bureau-run-key-words:';

      const instance = await startedBy(automation, 'made', () => anHourLater(automation.bureau));

      expect(await ended(automation, instance)).toBe('failed');
      expect(automation.ran).toEqual([]);
      automation.store.refuses = undefined;
      await retryDoesNothing(automation, instance);
    });

    const WANTED = definitionOf(PLUGIN_TRIGGER, 'wanted');

    /** Two hosts over one store and one directory, whose file `made` is a person's. */
    async function twoHosts() {
      const openHandle = openStore();
      const workflows = await workflowDirectory();
      const host = async (): Promise<Host> => {
        let gate: { arrive(): void; readonly released: Promise<void> } | undefined;
        const hears: Pick<Host, 'whenWritten'> = { whenWritten: undefined };
        return Object.assign(hears, {
          hold() {
            const arrival = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            gate = { arrive: arrival.resolve, released: release.promise };
            return { arrives: arrival.promise, release: release.resolve };
          },
          automation: await openAutomation({
            storage: openHandle(),
            workflows,
            bureauOptions: SEVERAL_HOSTS,
            source: (source) => ({
              ...source,
              async write(...given) {
                const held = gate;
                gate = undefined;
                held?.arrive();
                await held?.released;
                const written = await source.write(...given);
                hears.whenWritten?.();
                return written;
              },
            }),
          }),
        });
      };
      const [one, other] = [await host(), await host()];
      await saveFile(one.automation, 'administrator', 'made', definitionOf(PLUGIN_TRIGGER));
      return {
        one,
        other,
        /** The bytes of the file `made`, read and written past both hosts. */
        readDisk: () => readDiskFile(join(workflows, 'made.json'), 'utf8'),
        writeDisk: (text: string) => writeDiskFile(join(workflows, 'made.json'), text),
        /** Who a run of the file belongs to on a host that opens once both have stopped. */
        async runBelongsTo(): Promise<RunStarter | undefined> {
          await one.automation.stop();
          await other.automation.stop();
          const next = await openAutomation({
            storage: openHandle(),
            workflows,
            bureauOptions: SEVERAL_HOSTS,
          });
          const instance = await startedBy(next, 'made', () => next.ticker.fire(null));
          return next.bureau.internals.runStarter(instance);
        },
      };
    }

    const save = ({ automation }: Host, who: Who, expectedHash: string) =>
      automation.served.rpc(who, 'bureau.workflows.update', {
        id: 'made',
        definition: WANTED,
        expectedHash,
      });

    type Row = {
      /** Who saves on each host, in the order they get as far as the file. */
      readonly by: readonly [Who, Who];
      readonly wins: 0 | 1;
      /** Whether a key saved the same content before, and a person another since. */
      readonly savedBefore: boolean;
      /** Whether the host that is refused stops there. */
      readonly stops?: boolean;
    };
    // A key that got as far as the file can still write it, so whoever wins, the content counts as
    // the key's until a person switches it on again.
    const ROWS: readonly Row[] = [false, true].flatMap((savedBefore): Row[] => [
      { by: ['key', 'key'], wins: 0, savedBefore },
      { by: ['key', 'key'], wins: 1, savedBefore },
      { by: ['key', 'administrator'], wins: 1, savedBefore },
      { by: ['administrator', 'key'], wins: 0, savedBefore },
      { by: ['key', 'administrator'], wins: 0, savedBefore },
      { by: ['administrator', 'key'], wins: 1, savedBefore },
      { by: ['key', 'administrator'], wins: 0, savedBefore, stops: true },
      { by: ['administrator', 'key'], wins: 1, savedBefore, stops: true },
    ]);

    for (const { by, wins, savedBefore, stops = false } of ROWS) {
      it(`belongs to a key when the ${by[0]} and then the ${by[1]} save the same content, the ${wins === 0 ? 'first' : 'second'} is taken${stops ? ' and the other host stops' : ''}${savedBefore ? ', which a key saved before' : ''}`, async () => {
        const hosts = await twoHosts();
        const { one, other } = hosts;
        if (savedBefore) {
          await saveFile(one.automation, 'key', 'made', WANTED);
          await saveFile(
            one.automation,
            'administrator',
            'made',
            definitionOf(PLUGIN_TRIGGER, 'since'),
          );
        }
        const { hash } = await readFile(one.automation, 'made');
        const pair = [one, other] as const;
        const saves = [];
        for (const [index, host] of pair.entries()) {
          const { arrives, release } = host.hold();
          const answered = save(host, by[index]!, hash);
          await arrives;
          saves.push({ answered, release });
        }
        if (stops) pair[1 - wins]!.automation.store.refuses = '';

        const [taken, refused] = [saves[wins]!, saves[1 - wins]!];
        taken.release();
        const { error: ofTheTaken } = await taken.answered;
        expect(ofTheTaken).toBeUndefined();
        refused.release();
        const { error: ofTheRefused } = await refused.answered;
        expect(ofTheRefused?.data?.httpStatus).toBe(409);
        pair[1 - wins]!.automation.store.refuses = undefined;

        expect(await hosts.runBelongsTo()).toBe('api-key');
      });
    }

    it('belongs to the key who resumes what a person saves paused, however late that save ends', async () => {
      const hosts = await twoHosts();
      const { one, other } = hosts;
      await saveFile(one.automation, 'key', 'made', WANTED);
      await saveFile(
        one.automation,
        'administrator',
        'made',
        definitionOf(PLUGIN_TRIGGER, 'since'),
      );
      const resumed = Promise.withResolvers<void>();
      const written = Promise.withResolvers<void>();
      one.whenWritten = () => {
        one.automation.store.holds = { fragment: FILE_RECORD, until: resumed.promise };
        written.resolve();
      };
      const saved = saveFile(one.automation, 'administrator', 'made', { ...WANTED, paused: true });
      await written.promise;
      await switchFile(other.automation, 'key', 'made', 'resume');
      resumed.resolve();
      await saved;

      expect(await hosts.runBelongsTo()).toBe('api-key');
    });

    it('belongs to the key whose file is written after a person’s, though the person’s save ends last', async () => {
      const hosts = await twoHosts();
      const { one, other } = hosts;
      await saveFile(one.automation, 'administrator', 'made', { ...WANTED, paused: true });
      const paused = await hosts.readDisk();
      // The key has said it is about to resume the file, and its write waits.
      const byKey = other.hold();
      const resumedByKey = switchFile(other.automation, 'key', 'made', 'resume');
      await byKey.arrives;
      // A person resumes the file and puts it back by hand. The record of the resume waits.
      const written = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<void>();
      one.whenWritten = () => {
        one.whenWritten = undefined;
        one.automation.store.holds = { fragment: FILE_RECORD, until: ended.promise };
        written.resolve();
      };
      const resumedByPerson = switchFile(one.automation, 'administrator', 'made', 'resume');
      await written.promise;
      await hosts.writeDisk(paused);
      byKey.release();
      await resumedByKey;
      ended.resolve();
      await resumedByPerson;

      expect(await hosts.runBelongsTo()).toBe('api-key');
    });

    it('belongs to the key whose file is written after a person’s save has ended, though its host stops there', async () => {
      const hosts = await twoHosts();
      const { one, other } = hosts;
      await saveFile(one.automation, 'administrator', 'made', { ...WANTED, paused: true });
      const paused = await hosts.readDisk();
      const byKey = other.hold();
      const resumedByKey = switchFile(other.automation, 'key', 'made', 'resume');
      await byKey.arrives;
      await switchFile(one.automation, 'administrator', 'made', 'resume');
      await hosts.writeDisk(paused);
      other.whenWritten = () => {
        other.automation.store.refuses = '';
      };
      byKey.release();
      await resumedByKey.catch(() => undefined);
      other.automation.store.refuses = undefined;

      expect(await hosts.runBelongsTo()).toBe('api-key');
    });

    it('is a person’s again once they switch on what a key began to save and did not', async () => {
      const hosts = await twoHosts();
      const { one, other } = hosts;
      const { hash } = await readFile(one.automation, 'made');
      const byKey = other.hold();
      const refused = save(other, 'key', hash);
      await byKey.arrives;
      await saveFile(one.automation, 'administrator', 'made', WANTED);
      byKey.release();
      const { error } = await refused;
      expect(error?.data?.httpStatus).toBe(409);
      await switchFile(one.automation, 'administrator', 'made', 'pause');
      await switchFile(one.automation, 'administrator', 'made', 'resume');

      expect(await hosts.runBelongsTo()).toBeUndefined();
    });

    for (const [who, belongsTo] of [
      ['administrator', 'api-key'],
      ['key', 'api-key'],
    ] as const) {
      it(`belongs to a key when the host stops as the ${who} has saved what a key saved before`, async () => {
        const hosts = await twoHosts();
        const { one } = hosts;
        await saveFile(one.automation, 'key', 'made', WANTED);
        await saveFile(
          one.automation,
          'administrator',
          'made',
          definitionOf(PLUGIN_TRIGGER, 'since'),
        );
        const { hash } = await readFile(one.automation, 'made');
        one.whenWritten = () => {
          one.automation.store.refuses = '';
        };
        await save(one, who, hash);
        one.automation.store.refuses = undefined;

        expect(await hosts.runBelongsTo()).toBe(belongsTo);
      });
    }
  });
}
