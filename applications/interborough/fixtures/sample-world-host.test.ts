import { describe, expect, test } from 'bun:test';

import { fireScheduleAt } from './sample-world-host.ts';

describe('fireScheduleAt', () => {
  test('drives the recovered scheduler at its held occurrence before observing the run', async () => {
    const held: number[] = [];
    const ticks: number[] = [];
    let started = false;
    const runtime = {
      hold(at: number) {
        held.push(at);
      },
      resume() {
        held.push(-1);
      },
    };
    const host = {
      engine: {
        scheduler: {
          async tick(at: number) {
            ticks.push(at);
            started = true;
          },
        },
      },
    };

    await fireScheduleAt(runtime as never, host as never, 42, async () => started, 'Triage inbox');

    expect(ticks).toEqual([42]);
    expect(held).toEqual([42, -1]);
  });
});
