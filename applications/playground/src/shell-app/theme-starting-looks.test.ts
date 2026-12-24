import { describe, expect, test } from 'bun:test';

import { cinderThemeBase } from './theme-builder-base.ts';
import { reportFindings } from './theme-check-engine.ts';
import { groupAcrossMotion } from './theme-check-grouping.ts';
import { createEnvelope } from './theme-envelope.ts';
import { takeExportSnapshot } from './theme-export-snapshot.ts';
import { createRuntimeEvaluator } from './theme-runtime-evaluator.ts';
import { STARTING_LOOKS, startingLookState } from './theme-starting-looks.ts';

describe('the ready-made themes', () => {
  const evaluator = createRuntimeEvaluator();
  const envelope = createEnvelope('look', 'Look', cinderThemeBase());

  // A theme we ship must not open with failures of our own making, or with its export blocked.
  test.each(STARTING_LOOKS.map((look) => [look.name, look] as const))(
    '%s passes every contrast check in light and dark mode',
    async (_name, look) => {
      const result = await startingLookState({ look, envelope, evaluator, revision: 0 });
      if (!result.ok) throw new Error(result.message);
      const { report, readiness } = await takeExportSnapshot(
        { envelope: { ...envelope, ...result.state }, revision: 0 } as never,
        evaluator,
      );
      const failing = groupAcrossMotion(
        reportFindings(report).filter(({ severity }) => severity !== 'advisory'),
      ).map(({ record }) => `${record.context}: ${record.message}`);
      expect(failing).toEqual([]);
      expect(readiness).toBe('ready');
    },
  );
});
