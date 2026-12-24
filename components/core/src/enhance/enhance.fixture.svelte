<!--
  @component The markup `enhance` works on: code blocks over each way CodeBlock draws its code, and
  tables. Server props are data only, so the highlighter lives here and `drawn` picks it.
-->
<script lang="ts" module>
  export type FixtureBlock = {
    code: string;
    drawn?: 'plain' | 'highlighter' | 'highlightedHtml' | 'no-lines' | 'rewritten';
    lineNumbers?: boolean;
    wrap?: boolean;
    filename?: string;
    annotate?: boolean;
    highlightLine?: boolean;
    copyable?: boolean;
    /** `false` leaves the language out, so the block has no header and Copy floats. */
    language?: false;
    /** Floats Copy, and the language label with it, over a block that would have a header. */
    copyFloating?: true;
  };
</script>

<script lang="ts">
  import CodeBlock from '@lostgradient/code-block/components/code-block/code-block.svelte';
  import { highlight } from '@lostgradient/code-block/test/fixtures/code-block-ssr-fixture.svelte';
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';
  import Table from '@lostgradient/table/components/table/table.svelte';

  let {
    blocks = [],
    tables = false,
    detailed = false,
  }: {
    blocks?: FixtureBlock[];
    tables?: boolean;
    /** Gives the first row a cell detail and a line break. */
    detailed?: boolean;
  } = $props();

  const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

  function propsOf({ drawn = 'plain', annotate, highlightLine, language, ...block }: FixtureBlock) {
    return {
      copyable: true,
      ...block,
      ...(language === false ? {} : { language: 'typescript' }),
      ...(annotate ? { annotations: [{ line: 1, message: 'A note' }] } : {}),
      ...(highlightLine ? { highlightedLines: [1] } : {}),
      // `highlight` takes a theme second, where CodeBlock passes a language.
      ...(drawn === 'highlighter'
        ? { highlighter: (code: string) => highlight(code, 'dual') }
        : {}),
      ...(drawn === 'highlightedHtml' ? { highlightedHtml: highlight(block.code, 'dual') } : {}),
      ...(drawn === 'no-lines'
        ? { highlightedHtml: `<pre class="shiki"><code>${escape(block.code)}</code></pre>` }
        : {}),
      // A highlighter whose text is not the source: a shell prompt it adds.
      ...(drawn === 'rewritten'
        ? { highlightedHtml: `<pre class="shiki"><code>$ ${escape(block.code)}</code></pre>` }
        : {}),
    };
  }
</script>

{#each blocks as block, index (index)}
  <CodeBlock {...propsOf(block)} />
{/each}

{#snippet people(caption: string)}
  <Table {caption}>
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Name" column="name" sortable>Name</TableHeaderCell>
        <TableHeaderCell label="Role">Role</TableHeaderCell>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow>
        {#if detailed}
          <TableCell>
            Ada
            {#snippet detail()}Engineer{/snippet}
          </TableCell>
          <TableCell>one<br />two</TableCell>
        {:else}
          <TableCell>Ada</TableCell>
          <TableCell>Author | editor</TableCell>
        {/if}
      </TableRow>
      <TableRow>
        <TableCell>Grace &lt;3</TableCell>
        <TableCell></TableCell>
      </TableRow>
    </TableBody>
  </Table>
{/snippet}

{#if tables}
  {@render people('People')}
  <div class="cinder-sr-only">{@render people('Chart data')}</div>
{/if}
