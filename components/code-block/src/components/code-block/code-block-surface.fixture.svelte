<script lang="ts">
  import { highlight, highlightReadable } from '../../test/fixtures/code-block-ssr-fixture.svelte';
  import { CodeBlock } from './index.ts';

  const code = `export function total(prices: readonly number[]): number {
  // Sum every price, then round to cents.
  const sum = prices.reduce((running, price) => running + price, 0);

  return Math.round(sum * 100) / 100;
}
`;
  const long = `const settings = { theme: 'night-owl', density: 'comfortable', locale: 'en-GB', timeZone: 'Europe/London' };
const ready = true;`;
  const annotations = [
    { line: 1, message: 'The list is never checked for NaN.', tone: 'danger' as const },
    { line: 3, message: 'A large list adds up rounding error.', tone: 'warning' as const },
    { line: 5, message: 'Rounds half away from zero.', tone: 'info' as const },
  ];
</script>

<div class="code-block-surface">
  <p>A highlighter in the component, with the theme surface.</p>
  <div data-testid="theme-highlighter">
    <CodeBlock
      {code}
      language="typescript"
      highlighter={(source) => highlightReadable(source)}
      surface="theme"
      lineNumbers
      {annotations}
      copyable
      filename="applications/storefront/src/lib/checkout/pricing/order-totals.ts"
      highlightedLines={[2, [3, 4]]}
    />
  </div>
  <p>HTML highlighted ahead of time, wrapping, with the theme surface.</p>
  <div data-testid="theme-highlighted-html">
    <CodeBlock
      code={long}
      language="typescript"
      highlightedHtml={highlight(long)}
      surface="theme"
      lineNumbers
      wrap
      copyable
      highlightedLines={[1]}
    />
  </div>
  <p>A long line that scrolls, with a floating copy button.</p>
  <div data-testid="theme-scrolling">
    <CodeBlock
      code={long}
      highlightedHtml={highlight(long)}
      surface="theme"
      copyable
      highlightedLines={[1]}
    />
  </div>
  <p>A long filename with a long last segment, over plain code, on the default surface.</p>
  <div data-testid="default-long-filename">
    <CodeBlock
      {code}
      language="typescript"
      copyable
      filename="packages/component-tooling/scripts/generate-component-artifacts-for-every-family.integration.test.ts"
      highlightedLines={[[2, 3]]}
    />
  </div>
  <p>The default surface, from HTML highlighted ahead of time.</p>
  <div data-testid="default-highlighted-html">
    <CodeBlock
      {code}
      language="typescript"
      highlightedHtml={highlight(code, 'dual')}
      lineNumbers
      {annotations}
      copyable
      highlightedLines={[2, 3]}
    />
  </div>
</div>

<style>
  .code-block-surface {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-4);
    max-inline-size: var(--cinder-content-width-narrow);
    padding: var(--cinder-space-4);
  }

  .code-block-surface > p {
    margin: 0;
  }
</style>
