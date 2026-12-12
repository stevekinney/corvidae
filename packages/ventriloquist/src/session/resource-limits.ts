import { ResourceDeclarationError, readPlainFields } from './resource-declaration.ts';

/** Every limit a launch may declare (RES-3). */
export const RESOURCE_LIMIT_NAMES = [
  'wallClockMilliseconds',
  'totalOutputBytes',
  'cpuMilliseconds',
  'memoryBytes',
  'processCount',
] as const;

/** The name of one limit a launch may declare. */
export type ResourceLimitName = (typeof RESOURCE_LIMIT_NAMES)[number];

/**
 * The limits one launch declares. An absent field means no limit was declared. Every declared value
 * is a positive whole number: a limit of zero would end the session before it began, so it is
 * refused rather than read as "none".
 */
export type ResourceLimits = {
  /** The most time a session may run, counted from its start on the injected clock. The core enforces it. */
  readonly wallClockMilliseconds?: number;
  /** The most output bytes a session may read from its sources, dropped bytes included. The core enforces it. */
  readonly totalOutputBytes?: number;
  /** The most processor time the process tree may use. The backend enforces it. */
  readonly cpuMilliseconds?: number;
  /** The most memory the process tree may hold. The backend enforces it. */
  readonly memoryBytes?: number;
  /** The most processes the tree may hold at once. The backend enforces it. */
  readonly processCount?: number;
};

/** The limits the session core enforces itself (RES-4). A backend need not list them in `enforcedLimits`. */
export const CORE_ENFORCED_LIMITS = [
  'wallClockMilliseconds',
  'totalOutputBytes',
] as const satisfies readonly ResourceLimitName[];

/**
 * What a session used, in the closing summary and the record (RES-5). The first two the core always
 * measures. The others come from the backend and are absent, never zero, when it cannot measure them.
 */
export type ResourceUsage = {
  /** Time from the session's start to its close, on the injected clock. Zero when it never started. */
  readonly wallClockMilliseconds: number;
  /** Bytes the session read from its sources, including those it dropped. */
  readonly outputBytes: number;
  /** Processor time the backend measured, when it can. */
  readonly cpuMilliseconds?: number;
  /** The most memory the backend measured the process tree holding, when it can. */
  readonly peakMemoryBytes?: number;
};

/** What a backend may report about its process tree. A figure it cannot measure is left out. */
export type BackendUsage = {
  /** Processor time the process tree used, in whole milliseconds. */
  readonly cpuMilliseconds?: number;
  /** The most memory the process tree held, in whole bytes. */
  readonly peakMemoryBytes?: number;
};

/**
 * Validate and copy a launch's limits, refusing anything but known keys holding positive safe
 * integers. Throws `ResourceDeclarationError` (`invalid-limits`) naming the field, never its value,
 * and returns a frozen copy no later change to the input can reach.
 */
export function parseResourceLimits(value: unknown): ResourceLimits {
  const fields = readPlainFields(value, 'limits', 'invalid-limits', [], RESOURCE_LIMIT_NAMES);
  const limits: { -readonly [Name in ResourceLimitName]?: number } = {};
  for (const name of RESOURCE_LIMIT_NAMES) {
    if (!fields.has(name)) continue;
    const declared = fields.get(name);
    if (typeof declared !== 'number' || !Number.isSafeInteger(declared) || declared < 1) {
      throw new ResourceDeclarationError(
        'invalid-limits',
        `limits.${name}`,
        'must be a positive safe integer',
      );
    }
    limits[name] = declared;
  }
  return Object.freeze(limits);
}

/**
 * The declared limits neither the core nor the backend enforces. A launch with any of them cannot
 * be honored, and fails startup as `unsupported-runtime` so a limit is never silently ignored.
 */
export function unenforcedLimits(
  limits: ResourceLimits | undefined,
  enforcedByBackend: readonly ResourceLimitName[] | undefined,
): readonly ResourceLimitName[] {
  if (limits === undefined) return [];
  const enforced: readonly string[] = [
    ...CORE_ENFORCED_LIMITS,
    ...(Array.isArray(enforcedByBackend) ? (enforcedByBackend as readonly string[]) : []),
  ];
  return RESOURCE_LIMIT_NAMES.filter(
    (name) => Object.hasOwn(limits, name) && !enforced.includes(name),
  );
}

/** The backend's report, reduced to the figures that are non-negative safe integers. Anything else is absent. */
export function readBackendUsage(reported: unknown): BackendUsage {
  if (typeof reported !== 'object' || reported === null) return {};
  const usage: { -readonly [Name in keyof BackendUsage]?: number } = {};
  for (const name of ['cpuMilliseconds', 'peakMemoryBytes'] as const) {
    const figure: unknown = Object.getOwnPropertyDescriptor(reported, name)?.value;
    if (typeof figure === 'number' && Number.isSafeInteger(figure) && figure >= 0) {
      usage[name] = figure;
    }
  }
  return usage;
}
