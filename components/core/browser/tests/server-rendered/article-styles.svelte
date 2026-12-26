<!--
  The same components inside `.cinder-article` and outside it, and an article with a wide table and a
  long code line, server-renderable, for `article-styles.playwright.ts` (COR-3483).
-->
<script lang="ts">
  import {
    ArticleCard,
    ArticleHeader,
    Button,
    Callout,
    Card,
    CodeBlock,
    Markdown,
    Table,
  } from '@lostgradient/cinder';

  const highlighted =
    '<pre class="shiki" tabindex="0"><code><span class="line">const total = 1;</span>\n<span class="line">export { total };</span></code></pre>';
  const longLine = `bun run build ${'--define VALUE=true '.repeat(20)}`;
  const columns = ['Component', 'Default', 'Compact', 'Comfortable', 'Touch', 'Since', 'Owner'];
  const rectangle = (width: number, height: number): string =>
    `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'/%3E`;
</script>

{#snippet prose()}
  <p>A paragraph with <a href="#link">a link</a> and <code>inline code</code>.</p>
  <ul>
    <li>A list item</li>
  </ul>
{/snippet}

{#snippet components()}
  <Button>Save changes</Button>
  <Callout title="Heads up">{@render prose()}</Callout>
  <Card title="A card">{@render prose()}</Card>
  <CodeBlock code={'const total = 1;\nexport { total };'} highlightedHtml={highlighted} copyable />
  <Table caption="Contributors">
    <Table.Header>
      <Table.Row>
        <Table.HeaderCell label="Name">Name</Table.HeaderCell>
        <Table.HeaderCell label="Commits" align="right">Commits</Table.HeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      <Table.Row>
        <Table.Cell>Ada Lovelace</Table.Cell>
        <Table.Cell align="right">142</Table.Cell>
      </Table.Row>
    </Table.Body>
  </Table>
  <ArticleCard href="#card" title="An article card" excerpt="With an excerpt." date="2026-12-05" />
  <ArticleHeader title="An article header" description="With a description." />
{/snippet}

{#snippet layout()}
  <article class="cinder-article" data-testid="layout" style="max-inline-size: 52rem">
    <p>Text that keeps the measure, long enough to wrap onto a second line of the paragraph.</p>
    <ul class="contains-task-list">
      <li class="task-list-item">
        <input type="checkbox" disabled /> Give every image a <code>width</code> and a
        <code>height</code>, and write the caption as a sentence that says what to look for.
      </li>
    </ul>
    <math display="block"><mi>t</mi><mo>=</mo><mi>w</mi></math>
    <table>
      <thead>
        <tr><th>Page</th><th align="right">Weight</th><th align="right">Last checked</th></tr>
      </thead>
      <tbody>
        <tr><td>Front page</td><td align="right">212 kB</td><td align="right">2 December</td></tr>
      </tbody>
    </table>
    <figure>
      <img data-testid="small" alt="A small rectangle" src={rectangle(200, 100)} />
      <figcaption>A caption.</figcaption>
    </figure>
    <figure>
      <img data-testid="sized" alt="A sized rectangle" width="120" src={rectangle(200, 100)} />
    </figure>
    <figure>
      <img data-testid="large" alt="A large rectangle" src={rectangle(2400, 1200)} />
    </figure>
    <pre><code>short</code></pre>
    <CodeBlock code="short" language="bash" />
  </article>
{/snippet}

{@render layout()}

<div class="cinder-markdown-content" data-testid="custom-node">
  <div class="cinder-note"><p>A paragraph in a custom node.</p></div>
  <p class="cinder-note">A custom node at the end.</p>
</div>

<div data-testid="outside" style="inline-size: 46rem">{@render components()}</div>
<article class="cinder-article" data-testid="inside" style="inline-size: 46rem">
  {@render components()}
</article>

<article class="cinder-article" data-testid="article" style="max-inline-size: 60rem">
  <h1>A heading long enough to reach the end of the measure and then wrap onto a second line</h1>
  <p data-measured>
    Reading text long enough to fill the measure: the quick brown fox jumps over the lazy dog, then
    does it again so that the paragraph wraps onto a second and a third line.
  </p>
  <blockquote>
    A quotation long enough to fill the measure and wrap, the quick brown fox again and again.
  </blockquote>
  <ul>
    <li>
      A list item long enough to fill the measure and wrap, the quick brown fox jumps over the dog.
    </li>
  </ul>
  <table>
    <thead>
      <tr
        >{#each columns as column (column)}<th>{column}</th>{/each}</tr
      >
    </thead>
    <tbody>
      <tr
        >{#each columns as column (column)}<td>Unbreakable-{column}-value</td>{/each}</tr
      >
    </tbody>
  </table>
  <pre><code>{longLine}</code></pre>
  <CodeBlock code={longLine} language="bash" />
  <p>
    A long address:
    <a href="#long">https://example.com/{'a-very-long-path-segment-'.repeat(8)}</a>
  </p>
  <Markdown content={'Markdown inside an article keeps its own type.'} />
  <Card title="A card with Markdown">
    <Markdown content={'Markdown inside a card inside an article.'} />
  </Card>
</article>
