/**
 * Measure the storage work Weft does per workflow step on a SQLite-backed Durable Object.
 *
 * Run it from `testing/weft-cloudflare` with `bun run bench` (or `bun src/weft-storage-cost.bench.ts`;
 * the Worker entry must lie under the working directory). It starts a local workerd through
 * Miniflare, runs each workload in its own object, and prints one table per workload with the
 * statements, rows read, rows written, transactions and bytes workerd's SQL accounting reports.
 *
 * It asserts no performance bound. A workload that does not produce the outcome it was built to
 * produce fails the run: that is a correctness check, not a measurement.
 */
import { HANG_GUARD_MILLISECONDS, afterAwakeTime } from '@lostgradient/testing/hang-guard';
import { withWorker } from '@lostgradient/workerd-testing';

import { RETENTION_MILLISECONDS } from './weft-durable-object-timing.ts';
import { difference, sumCounters, type Counters } from './weft-storage-cost-meter.ts';
import type { WorkloadReport, WorkloadRequest } from './weft-storage-cost.worker.ts';

type Binding = 'PLAIN' | 'RETAINING';

type Plan = {
  name: string;
  binding: Binding;
  request: WorkloadRequest;
  /** Check the outcome the workload reports, so a measurement of the wrong thing fails. */
  expect: (report: WorkloadReport) => boolean;
};

const CONCURRENT_STARTS = 8;
const SEQUENCE_STEPS = [10, 50];

function print(line = ''): void {
  process.stdout.write(`${line}\n`);
}

/** The greeting activity's input and result, as the engine records them. */
function payloadBytes(step: number): number {
  const encoder = new TextEncoder();
  return (
    encoder.encode(JSON.stringify(`cost ${step}`)).byteLength +
    encoder.encode(JSON.stringify(`hello cost ${step}`)).byteLength
  );
}

const plans: Plan[] = [
  {
    name: 'sleep (a 1 second durable timer)',
    binding: 'PLAIN',
    request: { workload: 'sleep' },
    expect: (report) => report.observed['result'] === 'awake',
  },
  ...SEQUENCE_STEPS.map((steps): Plan => ({
    name: `${steps} sequential activities`,
    binding: 'PLAIN',
    request: { workload: 'sequence', steps },
    expect: (report) => report.observed['result'] === `hello cost ${steps - 1}`,
  })),
  {
    name: 'signal wait (park, then deliver one signal)',
    binding: 'PLAIN',
    request: { workload: 'signal' },
    expect: (report) => report.observed['result'] === 'payload',
  },
  {
    name: 'parked run (one run waits on a one-hour timer)',
    binding: 'PLAIN',
    request: { workload: 'parked-timer' },
    // The case passes when no alarm wakes the object before the timer is due, and fails the run
    // (a non-zero exit) when one does.
    expect: (report) =>
      report.observed['status'] === 'running' &&
      report.observed['alarmAt'] === report.observed['dueAt'] &&
      report.observed['alarmWakesBeforeDue'] === 0,
  },
  {
    name: 'idle runMaintenance() and alarm, nothing due (no retention configured)',
    binding: 'PLAIN',
    request: { workload: 'idle-maintenance' },
    expect: () => true,
  },
  {
    name: 'idle runMaintenance() and alarm, nothing due (retention configured)',
    binding: 'RETAINING',
    request: { workload: 'idle-maintenance' },
    expect: () => true,
  },
  {
    name: `maintenance pass with a retention sweep (${RETENTION_MILLISECONDS} ms window)`,
    binding: 'RETAINING',
    request: { workload: 'retention-sweep' },
    expect: (report) =>
      report.observed['statusBeforeSweep'] === 'completed' && report.observed['swept'] === true,
  },
];

const COLUMNS: ReadonlyArray<readonly [string, (counters: Counters) => number]> = [
  ['statements', (counters) => counters.statements],
  ['write statements', (counters) => counters.writeStatements],
  ['rows read', (counters) => counters.rowsRead],
  ['rows written', (counters) => counters.rowsWritten],
  ['bytes bound in writes', (counters) => counters.bytesBound],
  ['write groups', (counters) => counters.writeGroups],
  ['transaction statements', (counters) => counters.transactionStatements],
  ['alarms set', (counters) => counters.alarmsSet],
  ['alarms deleted', (counters) => counters.alarmsDeleted],
];

const NOTHING: Counters = {
  statements: 0,
  writeStatements: 0,
  rowsRead: 0,
  rowsWritten: 0,
  bytesBound: 0,
  writeGroups: 0,
  transactionStatements: 0,
  alarmsSet: 0,
  alarmsDeleted: 0,
  byKeyword: {},
};

/** The sections of one label, summed, and how many there were. */
function groupSections(report: WorkloadReport): Map<string, { count: number; counters: Counters }> {
  const grouped = new Map<string, { count: number; counters: Counters }>();
  for (const section of report.sections) {
    const existing = grouped.get(section.label);
    if (existing === undefined)
      grouped.set(section.label, { count: 1, counters: section.counters });
    else {
      existing.count += 1;
      existing.counters = sumCounters(existing.counters, section.counters);
    }
  }
  return grouped;
}

/**
 * What the workload cost Weft: everything from its start, less the bench's own `observe` reads.
 * The host calls in `sections` account for part of it; the rest, `outside`, is work done between
 * host calls, such as a workflow's first turn after `start()` returns.
 */
function workloadCost(report: WorkloadReport): { cost: Counters; outside: Counters } {
  const grouped = groupSections(report);
  const cost = difference(report.total, grouped.get('observe')?.counters ?? NOTHING);
  let attributed = NOTHING;
  for (const [label, { counters }] of grouped) {
    if (label !== 'observe') attributed = sumCounters(attributed, counters);
  }
  return { cost, outside: difference(cost, attributed) };
}

function printRow(label: string, counters: Counters, bold = false): void {
  const cells = COLUMNS.map(([, read]) =>
    bold ? `**${read(counters)}**` : String(read(counters)),
  );
  print(`| ${bold ? `**${label}**` : label} | ${cells.join(' | ')} |`);
}

function printReport(report: WorkloadReport): void {
  const header = ['section', ...COLUMNS.map(([name]) => name)];
  print(`| ${header.join(' | ')} |`);
  print(`| ${header.map(() => '---').join(' | ')} |`);
  printRow('startup (schema, engine construction, recovery; before the workload)', report.startup);
  for (const [label, { count, counters }] of groupSections(report)) {
    if (label !== 'observe') printRow(`${label} x${count}`, counters);
  }
  const { cost, outside } = workloadCost(report);
  printRow('between host calls (for example a first turn)', outside);
  printRow('workload total', cost, true);
}

type Post = (binding: Binding, name: string, request: WorkloadRequest) => Promise<WorkloadReport>;

async function main(): Promise<void> {
  const entry = new URL('./weft-storage-cost.worker.ts', import.meta.url).pathname;
  const results: Array<{ plan: string; milliseconds: number; report: WorkloadReport }> = [];
  let contention: { milliseconds: number; report: WorkloadReport } | undefined;

  await withWorker(
    {
      entry,
      durableObjects: {
        PLAIN: { className: 'PlainCostHost', useSQLite: true },
        RETAINING: { className: 'RetainingCostHost', useSQLite: true },
      },
    },
    async ({ dispatchFetch }) => {
      const post: Post = async (binding, name, request) => {
        const response = await dispatchFetch(`https://cost.test/${binding}/${name}`, {
          method: 'POST',
          body: JSON.stringify(request),
        });
        if (!response.ok) {
          throw new Error(`${request.workload}: ${response.status} ${await response.text()}`);
        }
        return (await response.json()) as WorkloadReport;
      };

      for (const [index, plan] of plans.entries()) {
        process.stderr.write(`running: ${plan.name}\n`);
        const started = performance.now();
        const report = await post(plan.binding, `workload-${index}`, plan.request);
        const milliseconds = performance.now() - started;
        if (!plan.expect(report)) {
          throw new Error(
            `${plan.name} did not produce its outcome: ${JSON.stringify(report.observed)}`,
          );
        }
        results.push({ plan: plan.name, milliseconds, report });
      }

      // Contention: several requests reach one object at once, then the object says what it holds.
      const started = performance.now();
      await Promise.all(
        Array.from({ length: CONCURRENT_STARTS }, () =>
          post('PLAIN', 'contention', { workload: 'start-one' }),
        ),
      );
      const summary = await post('PLAIN', 'contention', { workload: 'summary' });
      const milliseconds = performance.now() - started;
      if (
        summary.observed['started'] !== CONCURRENT_STARTS ||
        summary.observed['distinctIds'] !== CONCURRENT_STARTS
      ) {
        throw new Error(`Concurrent starts were not all kept: ${JSON.stringify(summary.observed)}`);
      }
      contention = { milliseconds, report: summary };
    },
  );

  print('# Weft storage cost on a SQLite-backed Durable Object (local workerd)\n');
  for (const { plan, milliseconds, report } of results) {
    print(`## ${plan}\n`);
    printReport(report);
    const sum = workloadCost(report).cost;
    const perStep = (value: number): string => (value / report.steps).toFixed(2);
    print(
      `\nLogical steps: ${report.steps}. Rows written per step: ${perStep(sum.rowsWritten)}. ` +
        `Rows read per step: ${perStep(sum.rowsRead)}. Bytes bound per step: ${perStep(sum.bytesBound)}. ` +
        `Stored bytes after: ${report.storedBytes ?? 'unreported'}. ` +
        `Local wall clock: ${milliseconds.toFixed(0)} ms (unverified for a real host).\n`,
    );
  }
  if (contention !== undefined) {
    print(`## ${CONCURRENT_STARTS} concurrent starts on one object\n`);
    printReport(contention.report);
    print(
      `\nAll ${CONCURRENT_STARTS} starts were kept with distinct ids. Local wall clock for the burst: ` +
        `${contention.milliseconds.toFixed(0)} ms (unverified for a real host).\n`,
    );
  }
  const parked = results.find(({ report }) => report.workload === 'parked-timer');
  if (parked !== undefined) {
    const { observed } = parked.report;
    print(
      `Parked run: alarm wakes before the one-hour timer's due time: ${String(observed['alarmWakesBeforeDue'])}. ` +
        `The object's alarm is set for ${String(observed['alarmAt'])}, the timer's due time ${String(observed['dueAt'])}. ` +
        `For comparison, the 500 ms open-run cadence this replaces wakes ${(30 * 24 * 3600 * 2).toLocaleString('en-US')} times in a 30-day month.\n`,
    );
  }
  print(
    `Logical payload per sequential step (input and result as JSON): about ${payloadBytes(5)} bytes.\n`,
  );
  print(`RAW ${JSON.stringify({ results, contention })}`);
}

// Not a performance bound: a workload that waits on an alarm that never comes would wait forever.
const cancelHangGuard = afterAwakeTime(HANG_GUARD_MILLISECONDS, () => {
  process.stderr.write('The bench made no progress for the hang guard period and stopped.\n');
  process.exit(1);
});
await main();
cancelHangGuard();
