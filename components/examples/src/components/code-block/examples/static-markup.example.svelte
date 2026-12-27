<script lang="ts" module>
  export const title = 'Highlighted code for a static page';
  export const description =
    'Code highlighted ahead of time, as a page that is not Svelte would hold it. Copy needs a script: the markup only keeps its place, and `@lostgradient/cinder/enhance` draws the button there.';
</script>

<script lang="ts">
  import { CodeBlock } from '@lostgradient/cinder';

  const code = `export function total(prices: number[]) {
  return prices.reduce((sum, price) => sum + price, 0);
}`;

  const highlightedHtml = [
    '<pre class="shiki shiki-themes github-light github-dark" style="--shiki-light:#24292E;--shiki-dark:#E1E4E8" tabindex="0"><code>',
    '<span class="line"><span style="--shiki-light:#D73A49;--shiki-dark:#F97583">export function</span><span style="--shiki-light:#6F42C1;--shiki-dark:#B392F0"> total</span><span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8">(prices: number[]) {</span></span>\n',
    '<span class="line"><span style="--shiki-light:#D73A49;--shiki-dark:#F97583">  return</span><span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8"> prices.reduce((sum, price) => sum + price, 0);</span></span>\n',
    '<span class="line"><span style="--shiki-light:#24292E;--shiki-dark:#E1E4E8">}</span></span>',
    '</code></pre>',
  ].join('');
</script>

<CodeBlock {code} {highlightedHtml} language="typescript" copyable />
