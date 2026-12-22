/**
 * Transform-level tests for {@link stripExampleHarness} — the strip that removes
 * the doc-page mount-isolation harness (`mountIdPrefix` / `$props.id()`) from an
 * example's source so the reader-facing snippet shows clean idiomatic consumer
 * usage (#399).
 *
 * This is the canonical owner of the transform's regression suite. The playground
 * owns the function (`strip-example-harness.ts`) and its server consumes it for the
 * `/example-src/` route; a copy of the transform used to live beside Cinder's
 * manifest generator, and the duplication is deliberate so no workspace reaches
 * across a package boundary for it.
 *
 * Two further test layers live beside it: `strip-example-harness.test.ts` holds the
 * `exampleSnippetResponse` route-glue tests and a full-corpus sweep that strips and
 * compiles every real harnessed example file.
 */

import { describe, expect, it } from 'bun:test';

import { stripExampleHarness } from './strip-example-harness.ts';

describe('stripExampleHarness — fixtures', () => {
  it('keeps the example’s own typed inputs beside the mount prefix', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix, loading = false }: { mountIdPrefix?: string; loading?: boolean } = $props();
  const uid = $props.id();
  const controlId = $derived(\`\${mountIdPrefix ?? uid}-control\`);
</script>
<Control id={controlId} {loading} />`;
    expect(stripExampleHarness(source, 'control/loading')).toBe(`<script lang="ts">
  let { loading = false }: { loading?: boolean } = $props();
</script>
<Control id="control" {loading} />`);
  });

  it('strips the harness and rewrites a single suffix-form id (input/basic)', () => {
    const source = `<script lang="ts">
  import { Input } from '@lostgradient/cinder/input';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(\`\${mountIdPrefix ?? uid}-field\`);

  let name = $state('');
</script>

<Input id={fieldId} bind:value={name} label="Full name" placeholder="Jane Smith" />
`;
    const stripped = stripExampleHarness(source, 'input/basic');
    expect(stripped).toBe(`<script lang="ts">
  import { Input } from '@lostgradient/cinder/input';

  let name = $state('');
</script>

<Input id="field" bind:value={name} label="Full name" placeholder="Jane Smith" />
`);
  });

  it('rewrites a bare prefix used inside quoted ids (date-picker/states)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const prefix = $derived(mountIdPrefix ?? uid);
</script>

<DatePicker id="{prefix}-empty" label="Start date" />
`;
    expect(stripExampleHarness(source, 'date-picker/states')).toBe(`<script lang="ts">
</script>

<DatePicker id="empty" label="Start date" />
`);
  });

  it('rewrites a suffix-form prefix used inside quoted ids (contact-methods)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  const prefix = $derived(\`\${mountIdPrefix ?? uid}-contact\`);
</script>

<Input id="{prefix}-first-name" label="First name" />
`;
    expect(stripExampleHarness(source, 'contact-methods/contact-section')).toContain(
      '<Input id="contact-first-name" label="First name" />',
    );
  });

  it('rewrites a script that looks its element up by the derived id', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let popoverId = $derived(\`\${mountIdPrefix ?? uid}-popover\`);

  function isFocused() {
    return document.getElementById(popoverId)?.contains(document.activeElement);
  }
</script>

<SelectionPopover id={popoverId} />
`;
    const stripped = stripExampleHarness(source, 'selection-popover/basic');
    expect(stripped).toContain("document.getElementById('popover')?.contains");
    expect(stripped).toContain('<SelectionPopover id="popover" />');
    expect(stripped).not.toContain('popoverId');
  });

  it('keeps a template that also interpolates a per-row value', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let actionsId = $derived(\`\${mountIdPrefix ?? uid}-actions\`);
</script>

<Dropdown id={\`\${actionsId}-\${row.id}\`} />
`;
    const stripped = stripExampleHarness(source, 'list-detail/chats');
    expect(stripped).toContain('<Dropdown id={`actions-${row.id}`} />');
  });

  it('rewrites multiple suffix-form ids (modal/basic shape)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let nameId = $derived(\`\${mountIdPrefix ?? uid}-name\`);
  let emailId = $derived(\`\${mountIdPrefix ?? uid}-email\`);
</script>

<Input id={nameId} />
<Input id={emailId} />
`;
    const stripped = stripExampleHarness(source, 'modal/basic');
    expect(stripped).toContain('<Input id="name" />');
    expect(stripped).toContain('<Input id="email" />');
    expect(stripped).not.toContain('mountIdPrefix');
    expect(stripped).not.toContain('$props.id()');
  });

  it('rewrites a name= binding (radio-group shape)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let groupId = $derived(\`\${mountIdPrefix ?? uid}-plan\`);
</script>

<RadioGroup name={groupId} id={groupId}>x</RadioGroup>
`;
    const stripped = stripExampleHarness(source, 'radio-group/basic');
    expect(stripped).toContain('<RadioGroup name="plan" id="plan">');
    expect(stripped).not.toContain('groupId');
  });

  it('rewrites template interpolation and attribute bindings (skip-link/basic)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let mainId = $derived(\`\${mountIdPrefix ?? uid}-main\`);
</script>

<SkipLink target={mainId} />
<a href={\`#\${mainId}\`}>Home</a>
<main id={mainId}>x</main>
<section aria-labelledby={mainId}>x</section>
<button aria-controls={mainId}>Toggle</button>
`;
    const stripped = stripExampleHarness(source, 'skip-link/basic');
    expect(stripped).toContain('<SkipLink target="main" />');
    expect(stripped).toContain('<a href="#main">Home</a>');
    expect(stripped).toContain('<main id="main">');
    expect(stripped).toContain('<section aria-labelledby="main">');
    expect(stripped).toContain('<button aria-controls="main">Toggle</button>');
    expect(stripped).not.toContain('mainId');
  });

  it('rewrites the ariaLabelledby prop of a component named by a label id (button-group/input-with-button)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let labelId = $derived(\`\${mountIdPrefix ?? uid}-api-key-label\`);
</script>

<ButtonGroup ariaLabelledby={labelId}>x</ButtonGroup>
`;
    const stripped = stripExampleHarness(source, 'button-group/input-with-button');
    expect(stripped).toContain('<ButtonGroup ariaLabelledby="api-key-label">');
    expect(stripped).not.toContain('labelId');
  });

  it('rewrites script object-literal id values (table-of-contents explicit-items shape)', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let apiOverviewId = $derived(\`\${mountIdPrefix ?? uid}-api-overview\`);
</script>

<TableOfContents items={[{ id: apiOverviewId, label: 'Overview' }]} />
<h2 id={apiOverviewId}>Overview</h2>
`;
    const stripped = stripExampleHarness(source, 'table-of-contents/explicit-items');
    expect(stripped).toContain(`items={[{ id: 'api-overview', label: 'Overview' }]}`);
    expect(stripped).toContain('<h2 id="api-overview">Overview</h2>');
    expect(stripped).not.toContain('apiOverviewId');
  });

  it('leaves a harness-free example untouched', () => {
    const source = `<script lang="ts">
  import { Button } from '@lostgradient/cinder/button';
</script>

<Button label="Click me" />
`;
    expect(stripExampleHarness(source, 'button/basic')).toBe(source);
  });

  it('fails closed when a removed identifier survives an unhandled binding', () => {
    // `data-foo={fieldId}` is not one of the rewritten binding forms, so the
    // identifier survives — the strip must throw rather than ship broken code.
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(\`\${mountIdPrefix ?? uid}-field\`);
</script>

<Input data-foo={fieldId} />
`;
    expect(() => stripExampleHarness(source, 'input/basic')).toThrow(/still referenced/);
  });

  it('fails closed on a $-prefixed identifier the word-boundary check would miss', () => {
    // `$rootId` ends and begins with characters `\b` does not treat as a word
    // boundary; identifier boundaries must still catch the surviving reference.
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let $rootId = $derived(\`\${mountIdPrefix ?? uid}-root\`);
</script>

<Thing data-x={$rootId} />
`;
    expect(() => stripExampleHarness(source, 'thing/basic')).toThrow(/still referenced/);
  });

  it('strips a multiline derived id declaration', () => {
    const source = `<script lang="ts">
  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(
    \`\${mountIdPrefix ?? uid}-field\`,
  );
</script>

<Input id={fieldId} />
`;
    const stripped = stripExampleHarness(source, 'input/basic');
    expect(stripped).toContain('<Input id="field" />');
    expect(stripped).not.toContain('mountIdPrefix');
    expect(stripped).not.toContain('$props.id()');
    expect(stripped).not.toContain('fieldId');
  });
});
