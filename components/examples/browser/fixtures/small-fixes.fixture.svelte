<script lang="ts">
  import { CodeBlock, SearchField, StatusDot, TerminalOutput } from '@lostgradient/cinder';

  // COR-3639 and COR-3661: one page for the status dot, code direction and search icons.
  const query = new URLSearchParams(globalThis.location.search);
  const direction = query.get('dir') === 'rtl' ? 'rtl' : 'ltr';
  const code = 'const total = sum(items) + 1;';
  // Long enough to take two lines at every width here, and it ends in punctuation.
  const note =
    'هذا السطر يجمع كل القيم في القائمة ثم يضيف واحدا إلى المجموع، فراجعه جيدا قبل الإصدار القادم (هذا مهم).';
  const long = `${code}\nconst label = 'a line long enough to scroll sideways at every width this page is read at, and then some';`;

  let search = $state('workers');

  $effect(() => {
    document.documentElement.dir = direction;
  });
</script>

<div class="small-fixes gap-4">
  <div data-testid="status" class="small-fixes-narrow">
    <StatusDot status="warning" label="Waiting for the reviewer to answer the question" />
  </div>
  <div data-testid="status-small" class="small-fixes-narrow">
    <StatusDot size="sm" status="danger" label="Stopped because the worker lost its connection" />
  </div>
  <div data-testid="status-pill" class="small-fixes-narrow">
    <StatusDot connectionState="connecting" label="Connecting to the worker in the other room" />
  </div>
  <div data-testid="status-short"><StatusDot status="success" label="Done" /></div>
  <div data-testid="status-bare"><StatusDot status="success" labelVisible={false} /></div>

  <div data-testid="code"><CodeBlock {code} copyable /></div>
  <div data-testid="code-long">
    <CodeBlock filename="source/total.ts" lineNumbers highlightedLines={[2]} code={long} copyable />
  </div>
  <div data-testid="code-floating"><CodeBlock code={long} copyable copyFloating /></div>
  <div data-testid="code-wrapped"><CodeBlock code={long} copyable copyFloating wrap /></div>
  <div data-testid="code-language">
    <CodeBlock {code} language="typescript" copyable copyFloating />
  </div>
  <div data-testid="code-notes">
    <CodeBlock
      code={long}
      lineNumbers
      highlightedLines={[2]}
      annotations={[
        { line: 1, message: note, tone: 'warning' },
        { line: 2, message: note, tone: 'info' },
      ]}
    />
  </div>
  <p data-testid="inline">ثم شغّل <code>sum(items);</code> مرة.</p>
  <div data-testid="terminal"><TerminalOutput value={'$ bun test --watch;\n'} /></div>

  <div data-testid="search-small">
    <SearchField id="search-sm" size="sm" bind:value={search} aria-label="Search small" />
  </div>
  <div data-testid="search">
    <SearchField id="search-md" bind:value={search} aria-label="Search" />
  </div>
  <div data-testid="search-large">
    <SearchField id="search-lg" size="lg" bind:value={search} aria-label="Search large" />
  </div>
</div>

<style>
  .small-fixes {
    display: flex;
    flex-direction: column;
    max-inline-size: var(--cinder-content-width-narrow);
  }

  .small-fixes-narrow {
    max-inline-size: var(--cinder-space-24);
  }
</style>
