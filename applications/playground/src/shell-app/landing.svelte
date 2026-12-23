<script lang="ts">
  /*
   * The landing page's content, inside the frame every documentation page shares.
   *
   * The black hero and footer are Lost Gradient's; everything a reader can press in between is
   * stock Cinder. The black bands are Cinder dark-theme islands, so their controls keep Cinder's
   * own dark colors.
   */
  import {
    Alert,
    Button,
    CodeBlock,
    CopyButton,
    Segment,
    SegmentedControl,
    Select,
    Slider,
    Toggle,
  } from '@lostgradient/cinder';

  import LostGradientWordmark from '../brand/lost-gradient-wordmark.svelte';
  import ScanLineControls from '../brand/scan-line-controls.svelte';
  import { depictHighlighter } from '../depict-highlighter.ts';
  import type { LandingLook } from '../native-document-data.ts';
  import { COMPONENT_SEARCH_TRIGGER_ATTRIBUTE } from './component-search-shortcut.ts';
  import { buildComponentHref } from './routing.ts';

  let { looks }: { looks: readonly LandingLook[] } = $props();

  const INSTALL_COMMAND = 'bun add @lostgradient/cinder svelte';
  const MCP_COMMAND = `claude mcp add --transport http \\
  --scope project cinder \\
  https://cinder.website/mcp`;
  const USAGE = `<script lang="ts">
  import '@lostgradient/cinder/styles';
  import Button from '@lostgradient/cinder/button';
<${'/'}script>

<Button variant="primary" label="Save changes" />`;

  const roles = [
    { value: 'viewer', label: 'Viewer' },
    { value: 'editor', label: 'Editor' },
    { value: 'owner', label: 'Owner' },
  ];

  let emailAlerts = $state(true);
  let weeklySummary = $state(false);
  let volume = $state(60);
  let range = $state('week');
  let role = $state('editor');

  /** The palette lists every component, on a phone too, where the sidebar's list is not shown. */
  function openComponentSearch(): void {
    document.querySelector<HTMLElement>(`[${COMPONENT_SEARCH_TRIGGER_ATTRIBUTE}]`)?.click();
  }
</script>

{#snippet button()}
  <Button variant="primary" label="Save changes" />
  <Button variant="secondary" label="Preview" />
{/snippet}

{#snippet toggle()}
  <div class="lg-stack">
    <Toggle
      id="landing-email-alerts"
      label="Email alerts"
      labelPosition="start"
      bind:checked={emailAlerts}
    />
    <Toggle
      id="landing-weekly-summary"
      label="Weekly summary"
      labelPosition="start"
      bind:checked={weeklySummary}
    />
  </div>
{/snippet}

{#snippet slider()}
  <div class="lg-stack">
    <Slider
      label="Volume"
      min={0}
      max={100}
      value={volume}
      onValueChange={(next) => (volume = next)}
    />
  </div>
{/snippet}

{#snippet segmentedControl()}
  <SegmentedControl id="landing-range" label="Range" labelVisible={false} bind:value={range}>
    <Segment value="day">Day</Segment>
    <Segment value="week">Week</Segment>
    <Segment value="month">Month</Segment>
  </SegmentedControl>
{/snippet}

{#snippet select()}
  <div class="lg-stack">
    <Select id="landing-role" label="Role" options={roles} bind:value={role} />
  </div>
{/snippet}

{#snippet alert()}
  <div class="lg-stack">
    <Alert variant="info">Maintenance starts on Sunday.</Alert>
  </div>
{/snippet}

<main class="lg-landing">
  <section class="lg-hero" data-theme="dark">
    <div class="lg-hero__copy">
      <h1 id="landing-title">Components for product interfaces</h1>
      <p>
        An accessible, SSR-safe Svelte 5 component library. Try the components, explore their props,
        and make the theme yours.
      </p>
      <div class="lg-install">
        <code>{INSTALL_COMMAND}</code>
        <CopyButton
          value={INSTALL_COMMAND}
          label="Copy the install command"
          copiedLabel="Install command copied"
        />
      </div>
      <div class="lg-hero__actions">
        <Button variant="primary" size="lg" aria-haspopup="dialog" onclick={openComponentSearch}>
          Browse components
        </Button>
        <Button variant="secondary" size="lg" href="/theme-builder" data-velveteen-reload>
          Open the theme builder
        </Button>
      </div>
    </div>
    <div class="lg-hero__picture"><ScanLineControls /></div>
  </section>

  <div class="lg-body">
    <section aria-labelledby="landing-try">
      <div class="lg-heading-row">
        <h2 id="landing-try">Try a few</h2>
        <Button variant="link" aria-haspopup="dialog" onclick={openComponentSearch}>
          See every component
        </Button>
      </div>
      <ul class="lg-specimens">
        {#each [{ name: 'button', title: 'Button', summary: 'Trigger an action, or link to one.', specimen: button }, { name: 'toggle', title: 'Toggle', summary: 'Turn one setting on or off.', specimen: toggle }, { name: 'slider', title: 'Slider', summary: 'Pick a value from a range.', specimen: slider }, { name: 'segmented-control', title: 'Segmented control', summary: 'Choose one of a few options.', specimen: segmentedControl }, { name: 'select', title: 'Select', summary: 'Choose one from a longer list.', specimen: select }, { name: 'alert', title: 'Alert', summary: 'Tell someone what changed.', specimen: alert }] as card (card.name)}
          <li class="lg-specimen">
            <div class="lg-specimen__stage" data-landing-specimen={card.name}>
              {@render card.specimen()}
            </div>
            <a href={buildComponentHref(card.name)}>
              <strong>{card.title}</strong>
              <span>{card.summary}</span>
            </a>
          </li>
        {/each}
      </ul>
    </section>

    <section class="lg-start" aria-labelledby="landing-start">
      <div>
        <h2 id="landing-start">Add it in two lines</h2>
        <p>
          Load the base stylesheet once, then import components one at a time. Each brings its own
          CSS. There’s no router, form library or theme provider to adopt.
        </p>
        <a class="lg-link" href="/guide">Read the full guide</a>
      </div>
      <CodeBlock highlighter={depictHighlighter} code={USAGE} language="svelte" copyable />
    </section>

    <section class="lg-start" aria-labelledby="landing-agent">
      <div>
        <h2 id="landing-agent">Works with your coding agent</h2>
        <p>
          Connect it to the Cinder MCP server, and it looks up the right component, import and props
          instead of guessing. There’s nothing to install and no API key.
        </p>
        <a class="lg-link" href="/mcp-server">Set up Claude Code, Codex, Cursor or VS Code</a>
      </div>
      <CodeBlock highlighter={depictHighlighter} code={MCP_COMMAND} language="bash" copyable />
    </section>

    <section aria-labelledby="landing-brand">
      <h2 id="landing-brand">Same button, your brand</h2>
      <p>
        Colors, corners and spacing are tokens. Start from a look in the theme builder and export it
        as CSS.
      </p>
      <ul class="lg-looks">
        {#each looks as look (look.id)}
          <li
            style={look.style}
            data-look={look.id}
            data-theme={look.id === 'lost-gradient' ? 'dark' : undefined}
          >
            <Button variant="primary" label="Save" aria-label="Save, in the {look.name} look" />
            <span>{look.name}</span>
          </li>
        {/each}
      </ul>
    </section>
  </div>

  <footer class="lg-footer" data-theme="dark">
    <a href="https://lostgradient.com"><LostGradientWordmark height={34} /></a>
    <a class="lg-link" href="https://github.com/stevekinney/cinder">GitHub</a>
  </footer>
</main>

<style>
  .lg-landing {
    --lg-gutter: clamp(1.25rem, 4vw, 3.5rem);
    container-type: inline-size;
    min-width: 0;
  }

  .lg-hero,
  .lg-footer {
    padding-inline: var(--lg-gutter);
    background: #070808;
    color: #fff;
  }

  .lg-hero {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-8) 3rem;
    padding-block: clamp(2.5rem, 5vw, 3.5rem);
    border-block-end: 1px solid light-dark(#070808, var(--cinder-border));
  }

  .lg-hero__copy {
    display: flex;
    flex: 1 1 min(100%, 23.75rem);
    flex-direction: column;
    align-items: flex-start;
    gap: var(--cinder-space-6);
    min-width: 0;
  }

  .lg-hero__picture {
    flex: 1.15 1 min(100%, 26.25rem);
    min-width: 0;
  }

  h1,
  h2 {
    margin: 0;
    font-family: var(--playground-font-brand);
    font-weight: 600;
    text-wrap: balance;
  }

  h1 {
    color: #fff;
    /* The container cap keeps the longest word inside the column at 200% text. */
    font-size: min(clamp(2.5rem, 4.4vw, 3.875rem), 12.5cqi);
    line-height: 1.02;
    letter-spacing: -0.035em;
  }

  h2 {
    font-size: 1.75rem;
    line-height: 1.15;
    letter-spacing: -0.02em;
  }

  p {
    margin: 0;
    max-width: 58ch;
    color: var(--cinder-text-muted);
    line-height: 1.6;
    text-wrap: pretty;
  }

  .lg-hero p {
    max-width: 38ch;
    font-size: 1.125rem;
    line-height: 1.5;
  }

  .lg-install {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    max-width: 100%;
    padding: var(--cinder-space-1-5, 0.375rem) var(--cinder-space-2)
      var(--cinder-space-1-5, 0.375rem) var(--cinder-space-4);
    border: 1px solid var(--cinder-border-control);
    border-radius: var(--cinder-radius-lg);
  }

  .lg-install code {
    min-width: 0;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }

  .lg-hero__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-3);
  }

  .lg-body {
    display: flex;
    flex-direction: column;
    gap: 4rem;
    max-width: 104rem;
    margin-inline: auto;
    padding: 3.5rem var(--lg-gutter);
  }

  .lg-heading-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--cinder-space-3);
  }

  ul {
    margin: var(--cinder-space-6) 0 0;
    padding: 0;
    list-style: none;
  }

  li {
    margin: 0;
  }

  /* Three across at most, so the six cards always fill their rows. */
  .lg-specimens {
    display: grid;
    grid-template-columns: repeat(
      auto-fit,
      minmax(min(100%, max(16.25rem, (100% - 2 * var(--cinder-space-4)) / 3)), 1fr)
    );
    gap: var(--cinder-space-4);
  }

  .lg-specimen {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface);
  }

  .lg-specimen__stage {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--cinder-space-3);
    min-height: 9.25rem;
    padding: var(--cinder-space-6);
  }

  .lg-stack {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    width: 100%;
  }

  .lg-specimen > a {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--cinder-space-3) var(--cinder-space-4);
    border-block-start: 1px solid var(--cinder-border-muted);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    text-decoration: none;
  }

  .lg-specimen strong {
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-semibold);
  }

  @media (hover: hover) {
    .lg-specimen > a:hover {
      background: var(--cinder-surface-hover);
    }
  }

  .lg-start {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 22.5rem), 1fr));
    align-items: center;
    gap: var(--cinder-space-8) 2.5rem;
  }

  .lg-start p {
    max-width: 46ch;
  }

  h2 + p {
    margin-block: var(--cinder-space-3) 0;
  }

  .lg-start .lg-link {
    display: inline-block;
    margin-block-start: var(--cinder-space-3);
  }

  .lg-link {
    color: var(--cinder-accent-text);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
  }

  .lg-looks {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8.75rem, 1fr));
    overflow: hidden;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
  }

  .lg-looks li {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--cinder-space-4);
    padding: 1.75rem var(--cinder-space-3) var(--cinder-space-4);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .lg-looks li[data-look='lost-gradient'] {
    background: #070808;
    color: #fff;
  }

  .lg-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-5);
    padding-block: var(--cinder-space-8);
  }

  .lg-footer a {
    color: #fff;
  }

  /* Focus-ring policy: a transparent outline plus a ring shadow, so forced colors still draw one. */
  a:focus-visible {
    border-radius: var(--cinder-radius-sm);
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  /* The card clips an outset ring, so its link draws one inside. */
  .lg-specimen > a:focus-visible {
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }

  @media (forced-colors: active) {
    a:focus-visible {
      outline-color: LinkText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }
</style>
