<script lang="ts">
  import {
    Badge,
    Button,
    Card,
    CopyButton,
    DataTable,
    Link,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
    type TableDensity,
  } from '@lostgradient/cinder';

  const showCurrent = new URLSearchParams(globalThis.location.search).has('current');
  const stackedCard = new URLSearchParams(globalThis.location.search).get('stackedCard') === '1';
  const enlargedCard = new URLSearchParams(globalThis.location.search).get('enlargedCard') === '1';
  const plainField = new URLSearchParams(globalThis.location.search).get('plainField') === '1';
  const longNamespace = 'longunbrokenidentifierforanamespacewithaparticularlylongname';
  const stackedSelection = new URLSearchParams(globalThis.location.search).has('stackedSelection');
  let openContributor = $state('ada');
  const headerTokens = new URLSearchParams(globalThis.location.search).get('header-tokens') === '1';
  const densities = ['comfortable', 'condensed', 'spacious'] as const satisfies TableDensity[];

  const contributors = [
    { name: 'Ada Lovelace', role: 'Mathematician', commits: 142 },
    { name: 'Grace Hopper', role: 'Computer Scientist', commits: 98 },
    { name: 'Alan Turing', role: 'Cryptanalyst', commits: 76 },
  ];

  /** One unbroken 2,000-character value, the length of the longest storage key Interborough shows. */
  const longKey = `storage-key-${'k'.repeat(1988)}`;
  const storedValues = [
    { key: longKey, size: '4 KB' },
    { key: 'settings', size: '1 KB' },
  ];

  // COR-2769: the Connection checks shape, a Result badge and a sentence of about 120 characters.
  const fitButton = new URLSearchParams(globalThis.location.search).get('fitButton') === '1';
  const fitColumns = new URLSearchParams(globalThis.location.search).has('fitColumns');
  const rowHeaderWeight =
    new URLSearchParams(globalThis.location.search).get('rowHeaderWeight') === '1';
  const connectionChecks = [
    {
      check: 'Frontend',
      result: 'Passed',
      tone: 'success',
      found:
        'The frontend answered on port 7233 within a second and listed every namespace the worker is configured to poll.',
    },
    {
      check: 'Namespace access',
      result: 'Not reached',
      tone: 'warning',
      found:
        'The namespace list call timed out after thirty seconds, so the remaining checks for this connection were not run.',
    },
    {
      check: 'TLS',
      result: 'Passed',
      tone: 'success',
      found:
        'The certificate is valid until March and its name matches the address the worker uses.',
    },
  ] as const;
  // COR-2808: a `fit` table whose `content` cells hold a control. Cinder draws the touch reach of
  // a control outside its box, and the cell's text wrapper and the cell itself both clip.
  const cellControls = new URLSearchParams(globalThis.location.search).has('cellControls');
  // cinder#1633: rows whose cells differ in height, top-aligned and in the default (middle) form.
  const verticalAlign = new URLSearchParams(globalThis.location.search).has('verticalAlign');
  const verticalAlignForms = ['top', 'middle'] as const;
  const cellControlRows = ['first', 'controls', 'last'] as const;
  const emptyControls = new URLSearchParams(globalThis.location.search).has('emptyControls');
  const emptyControlRows = ['absent', 'empty', 'populated'] as const;
  /** A name longer than half of any viewport the test uses, which its column must cut at half. */
  const longName = `Workflow ${'very-long-segment-'.repeat(12)}name`;
  const workflowNames = [longName, 'Daily import'];
  let selectedWorkflows = $state<string[]>([]);
</script>

{#if headerTokens}
  {#each densities as density (density)}
    <Table caption={`Contributors (${density})`} {density} stickyHeader>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Name" column="name" sortable>Name</TableHeaderCell>
          <TableHeaderCell label="Role">Role</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each contributors as contributor (contributor.name)}
          <TableRow>
            <TableCell>{contributor.name}</TableCell>
            <TableCell>{contributor.role}</TableCell>
          </TableRow>
        {/each}
        <TableRow>
          <TableCell>Automation</TableCell>
          <TableCell>{longKey}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  {/each}
{/if}

{#if emptyControls}
  <Table caption="Versions with optional actions" fit>
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Version" sizing="fill">Version</TableHeaderCell>
        <TableHeaderCell label="Status">Status</TableHeaderCell>
        <TableHeaderCell label="Actions" sizing="content">Actions</TableHeaderCell>
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each emptyControlRows as row (row)}
        <TableRow data-testid={`version-${row}`}>
          <TableCell as="th"><Link href="/versions">Version 1</Link></TableCell>
          <TableCell>{row === 'populated' ? 'Drained' : 'Ready'}</TableCell>
          {#if row !== 'absent'}
            <TableCell controls="fit">
              {#if row === 'populated'}<Button size="sm">Remove</Button>{/if}
            </TableCell>
          {/if}
        </TableRow>
      {/each}
    </TableBody>
  </Table>
{/if}

<div class="table-fixture">
  <Table caption="Recent contributors">
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Name">Name</TableHeaderCell>
        <TableHeaderCell label="Role">Role</TableHeaderCell>
        <TableHeaderCell label="Commits" align="right">Commits</TableHeaderCell>
        <TableHeaderCell label="Actions"
          ><span class="cinder-sr-only">Actions</span></TableHeaderCell
        >
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each contributors as contributor (contributor.name)}
        <TableRow>
          <TableCell>{contributor.name}</TableCell>
          <TableCell>{contributor.role}</TableCell>
          <TableCell align="right">{contributor.commits}</TableCell>
          <TableCell controls="fit">
            <Button aria-label={`View ${contributor.name}`}>View</Button>
          </TableCell>
        </TableRow>
      {/each}
    </TableBody>
  </Table>

  <Table caption="Build history" class="table-fixture-table">
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Name">Name</TableHeaderCell>
        <TableHeaderCell label="Role">Role</TableHeaderCell>
        <TableHeaderCell label="Commits" align="right">Commits</TableHeaderCell>
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each contributors as contributor (contributor.name)}
        <TableRow>
          <TableCell>{contributor.name}</TableCell>
          <TableCell>{contributor.role}</TableCell>
          <TableCell align="right">{contributor.commits}</TableCell>
        </TableRow>
      {/each}
    </TableBody>
  </Table>

  <!-- `stackBelow={false}`: this table is the fitted, truncating form (row 16c, COR-2365). A fit table
       stacks below 640px (COR-2771) and a stacked row wraps a long value whole, so on a phone this
       fixture holds the table to its columns to keep showing the ellipsis and the tooltip. -->
  <Table caption="Stored values" fit stackBelow={false}>
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Key">Key</TableHeaderCell>
        <TableHeaderCell label="Size" align="right">Size</TableHeaderCell>
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each storedValues as stored (stored.key)}
        <TableRow>
          <TableCell truncate>{stored.key}</TableCell>
          <TableCell align="right">{stored.size}</TableCell>
        </TableRow>
      {/each}
    </TableBody>
  </Table>

  <!-- A Table inside a Card (COR-2449): frameless by default, since the card is the frame, and
       beside it the `framed` opt-in that draws the table's own frame within the card. -->
  <div data-testid="table-in-card" class="table-in-card gap-6 margin-block-start-6">
    <div data-testid="table-in-card-flat">
      <Card title="Contributors">
        <Table caption="Contributors in a card">
          <TableHeader>
            <TableRow>
              <TableHeaderCell label="Name">Name</TableHeaderCell>
              <TableHeaderCell label="Commits" align="right">Commits</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each contributors as contributor (contributor.name)}
              <TableRow>
                <TableCell>{contributor.name}</TableCell>
                <TableCell align="right">{contributor.commits}</TableCell>
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </Card>
    </div>
    <div data-testid="table-in-card-framed">
      <Card title="Contributors">
        <Table caption="Contributors in a card, framed" framed>
          <TableHeader>
            <TableRow>
              <TableHeaderCell label="Name">Name</TableHeaderCell>
              <TableHeaderCell label="Commits" align="right">Commits</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each contributors as contributor (contributor.name)}
              <TableRow>
                <TableCell>{contributor.name}</TableCell>
                <TableCell align="right">{contributor.commits}</TableCell>
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </Card>
    </div>
  </div>
</div>

{#if showCurrent}
  <div data-testid="plain-current">
    <Table aria-label="Current contributor">
      <TableHeader
        ><TableRow><TableHeaderCell label="Name">Name</TableHeaderCell></TableRow></TableHeader
      >
      <TableBody>
        <TableRow current><TableCell>Ada Lovelace</TableCell></TableRow>
        <TableRow><TableCell>Grace Hopper</TableCell></TableRow>
      </TableBody>
    </Table>
  </div>
  <div data-testid="data-open">
    <DataTable
      columns={[{ key: 'name', label: 'Name' }]}
      rows={[{ id: 'ada', name: 'Ada Lovelace' }]}
      openRowId={openContributor}
      onRowOpen={(row) => (openContributor = row.id)}
    />
  </div>
  <div data-testid="stacked-current">
    <Table aria-label="Current contributor at narrow width" fit>
      <TableHeader
        ><TableRow><TableHeaderCell label="Name">Name</TableHeaderCell></TableRow></TableHeader
      >
      <TableBody>
        <TableRow current><TableCell>Ada Lovelace</TableCell></TableRow>
        <TableRow><TableCell>Grace Hopper</TableCell></TableRow>
      </TableBody>
    </Table>
  </div>
{/if}

{#if fitButton}
  <div data-testid="fit-button">
    <Table caption="Workflow retry" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Summary" sizing="fill">Summary</TableHeaderCell>
          <TableHeaderCell label="Action" sizing="content">Action</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>{connectionChecks[1].found}</TableCell>
          <TableCell><Button label="Retry workflow check" /></TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
{/if}

{#if fitColumns}
  <!-- COR-2769: a fit table shaped like the Temporal UI's Connection checks: two short columns
       sized to their content and a prose column that takes the rest. -->
  <div data-testid="fit-columns">
    <Table caption="Connection checks" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Check" sizing="content">Check</TableHeaderCell>
          <TableHeaderCell label="Result" sizing="content">Result</TableHeaderCell>
          <TableHeaderCell label="What it found" sizing="fill">What it found</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each connectionChecks as check (check.check)}
          <TableRow>
            <TableCell as="th">{check.check}</TableCell>
            <TableCell><Badge variant={check.tone}>{check.result}</Badge></TableCell>
            <TableCell>{check.found}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <!-- A content value longer than half the table, and a truncating value in the fill column. -->
  <div data-testid="fit-columns-long">
    <Table caption="Long values" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Name" sizing="content">Name</TableHeaderCell>
          <TableHeaderCell label="Key" sizing="fill">Key</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>{longName}</TableCell>
          <TableCell truncate>{longKey}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
{/if}

{#if rowHeaderWeight}
  <div data-testid="row-header-weight">
    <Table caption="Workflow identifiers" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Workflow ID">Workflow ID</TableHeaderCell>
          <TableHeaderCell label="Status">Status</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell as="th" weight="regular">
            <Link href="/workflows/order-1024"
              ><code class="workflow-identifier">order-1024</code></Link
            >
          </TableCell>
          <TableCell>Running</TableCell>
        </TableRow>
        <TableRow>
          <TableCell as="th">
            <Link href="/workflows/order-1025"
              ><code class="workflow-identifier">order-1025</code></Link
            >
          </TableCell>
          <TableCell>Completed</TableCell>
        </TableRow>
        <TableRow>
          <TableCell as="th">A workflow with no page of its own</TableCell>
          <TableCell>Completed</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
{/if}

{#if verticalAlign}
  <!-- cinder#1633: a name over its provider, a figure with a note under it, and a list of price
       versions sit in one row. The `top` table keeps their first lines on one line; the default
       (`middle`) one centres each cell. -->
  {#each verticalAlignForms as form (form)}
    <div data-testid={`vertical-align-${form}`}>
      <Table
        caption={`Models, ${form}`}
        {...form === 'top' ? { verticalAlign: 'top' as const } : {}}
      >
        <TableHeader>
          <TableRow>
            <TableHeaderCell label="Model">Model</TableHeaderCell>
            <TableHeaderCell label="Failed calls" align="right">Failed calls</TableHeaderCell>
            <TableHeaderCell label="Price versions">Price versions</TableHeaderCell>
            <TableHeaderCell label="Status">Status</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>
              claude-sonnet-5-5
              {#snippet detail()}<div>Anthropic</div>{/snippet}
            </TableCell>
            <TableCell align="right">
              1,204
              {#snippet detail()}<div>Partial data</div>{/snippet}
            </TableCell>
            <TableCell>
              <div>pv-2026-07</div>
              <div>pv-2026-09</div>
              <div>pv-2026-11</div>
            </TableCell>
            <TableCell>Failing</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  {/each}
{/if}

{#if cellControls}
  <!-- COR-2808: only the middle row holds controls, so no neighbouring control's reach overlaps a
       tap. The fill column's truncating cell holds a value longer than the column. -->
  <div data-testid="cell-controls">
    <Table caption="Controls in cut cells" fit>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Link" sizing="content">Link</TableHeaderCell>
          <TableHeaderCell label="Small" sizing="content">Small</TableHeaderCell>
          <TableHeaderCell label="Extra small" sizing="content">Extra small</TableHeaderCell>
          <TableHeaderCell label="Address" sizing="content">Address</TableHeaderCell>
          <TableHeaderCell label="Value" sizing="fill">Value</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each cellControlRows as row (row)}
          <TableRow>
            <TableCell>
              {#if row === 'controls'}
                <Link href="/reviews" variant="more">Open Reviews</Link>
              {:else}
                Open Reviews
              {/if}
            </TableCell>
            <TableCell>
              {#if row === 'controls'}
                <Button size="sm">Retry</Button>
              {:else}
                Retry
              {/if}
            </TableCell>
            <TableCell>
              {#if row === 'controls'}
                <Button size="xs">Skip</Button>
              {:else}
                Skip
              {/if}
            </TableCell>
            <TableCell>
              <span data-testid={`cell-controls-value-${row}`}>localhost:7233</span>
              {#if row === 'controls'}
                <CopyButton value="localhost:7233" label="Copy address" />
              {/if}
            </TableCell>
            <TableCell truncate>{longKey}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}

{#if stackedCard}
  <section data-testid="stacked-card" class={{ 'enlarged-card': enlargedCard }}>
    <h2 class="stacked-card-heading">Workflow executions</h2>
    <div class="stacked-card-table">
      <Table fit labelStackedTitle selectable={stackedSelection}>
        <TableHeader
          allSelected={selectedWorkflows.length === workflowNames.length}
          someSelected={selectedWorkflows.length > 0}
          onSelectAll={(next) => (selectedWorkflows = next ? workflowNames : [])}
        >
          <TableRow>
            <TableHeaderCell label="Workflow ID">Workflow ID</TableHeaderCell>
            <TableHeaderCell label="Status">Status</TableHeaderCell>
            <TableHeaderCell label="Namespace">Namespace</TableHeaderCell>
            {#if plainField}
              <TableHeaderCell label="Worker">Worker</TableHeaderCell>
            {/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each workflowNames as name (name)}
            <TableRow
              selected={selectedWorkflows.includes(name)}
              onSelectedChange={(next) =>
                (selectedWorkflows = next
                  ? [...selectedWorkflows, name]
                  : selectedWorkflows.filter((selected) => selected !== name))}
              selectionLabel={`Select ${name}`}
            >
              <TableCell as="th"><Link href="#workflow">{name}</Link></TableCell>
              <TableCell stack="status">Running</TableCell>
              <TableCell>
                <Link href="#namespace" touchTarget={enlargedCard}
                  >{enlargedCard && name === workflowNames.at(-1) ? longNamespace : 'default'}</Link
                >
              </TableCell>
              {#if plainField}
                <TableCell>Batch</TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  </section>
{/if}

<style>
  .enlarged-card {
    padding-inline: var(--cinder-space-3);
  }

  .stacked-card-heading {
    margin: 0;
  }

  .stacked-card-table {
    margin-block-start: var(--cinder-space-6);
  }

  .table-fixture {
    max-inline-size: 42rem;
  }

  .table-in-card {
    display: grid;
  }

  .workflow-identifier {
    font-family: var(--cinder-font-mono);
  }

  :global(.table-fixture-table) {
    min-inline-size: 48rem;
  }
</style>
