import { WorkflowEntrypoint, type WorkflowStep } from 'cloudflare:workers';

/** Fetch upstream, sleep for a day, then summarize what came back. */
export class UpstreamFlow extends WorkflowEntrypoint {
  async run(_event: unknown, step: WorkflowStep): Promise<{ first: string; second: string }> {
    const first = await step.do('fetch-upstream', async () => {
      const response = await fetch('https://upstream.test/');
      return response.text();
    });
    await step.sleep('wait-a-day', '1 day');
    const second = await step.do('summarize', () => `summary of ${first}`);
    return { first, second };
  }
}

/** One step and no sleep, so an instance completes with nothing mocked. */
export class QuickFlow extends WorkflowEntrypoint {
  async run(_event: unknown, step: WorkflowStep): Promise<string> {
    return step.do('answer', () => 'forty-two');
  }
}
