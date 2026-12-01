import { expect, it } from 'bun:test';
import { wrap } from 'comlink';
import {
  REMOTE_HOST,
  REMOTE_IMAGE_FIXTURES,
  REMOTE_IMAGE_MATH_MARKDOWN,
} from './remote-images.test-support.ts';
import type { MarkdownWorkerApi } from './render-worker.ts';

it('renders math and sanitizes HTML in a real source worker without a DOM', async () => {
  const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });
  try {
    const renderer = wrap<MarkdownWorkerApi>(worker);
    const result = await renderer.renderMarkdown('$x^2$\n\n<script>alert(1)</script>');
    expect(result.html).toContain('katex');
    expect(result.html).not.toContain('<script>');
    expect(result.hadUnsafeContent).toBe(true);
  } finally {
    worker.terminate();
  }
});

it('suppresses remote images across the worker boundary', async () => {
  const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });
  try {
    const renderer = wrap<MarkdownWorkerApi>(worker);
    for (const fixture of REMOTE_IMAGE_FIXTURES) {
      const result = await renderer.renderMarkdown(fixture.markdown, {
        ...fixture.options,
        suppressRemoteImages: true,
      });
      expect({ name: fixture.name, html: result.html, raw: result.rawMarkdown }).toEqual({
        name: fixture.name,
        html: fixture.html,
        raw: fixture.markdown,
      });
    }
    const math = await renderer.renderMarkdown(REMOTE_IMAGE_MATH_MARKDOWN, {
      suppressRemoteImages: true,
    });
    expect(math.html).toContain('katex');
    expect(math.html).not.toContain(REMOTE_HOST);
  } finally {
    worker.terminate();
  }
});
