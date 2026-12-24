<script lang="ts">
  /*
   * The typography page (`/typography`): the application type roles, then a long article set in
   * the reading roles. Every size, line height, weight and letter spacing on the page is a role
   * token, so the theme builder's values are the only source of them.
   */
  import { CodeBlock } from '@lostgradient/cinder';

  import { depictHighlighter } from '../depict-highlighter.ts';

  const APPLICATION_ROLES = [
    { id: 'display', label: 'Display', token: '--cinder-text-display', sample: 'One focal figure' },
    {
      id: 'page-title-large',
      label: 'Large page title',
      token: '--cinder-text-page-title-large',
      sample: 'A roomy page',
    },
    {
      id: 'page-title',
      label: 'Page title',
      token: '--cinder-text-page-title',
      sample: 'Deployments',
    },
    { id: 'heading', label: 'Heading', token: '--cinder-text-heading', sample: 'Recent activity' },
    {
      id: 'section-title',
      label: 'Section title',
      token: '--cinder-text-section-title',
      sample: 'Notifications',
    },
    {
      id: 'body',
      label: 'Body',
      token: '--cinder-text-body',
      sample: 'Three deployments are waiting for review.',
    },
    {
      id: 'secondary',
      label: 'Secondary',
      token: '--cinder-text-secondary',
      sample: 'Updated a few seconds ago by the release workflow.',
    },
    { id: 'code', label: 'Code', token: '--cinder-text-code', sample: 'bun run deploy --preview' },
  ] as const;

  const READING_STYLES = `.article {
  max-inline-size: var(--cinder-reading-measure);
  font-size: var(--cinder-reading-body-font-size);
  line-height: var(--cinder-reading-body-line-height);
  font-weight: var(--cinder-reading-body-font-weight);
  letter-spacing: var(--cinder-reading-body-letter-spacing);
}`;
</script>

<main class="typography">
  <header class="intro">
    <h1>Typography</h1>
    <p>
      One scale, with names for two kinds of page. Application roles keep a working screen compact.
      Reading roles give a long article room.
    </p>
  </header>

  <section class="section" aria-labelledby="application-roles">
    <h2 id="application-roles" class="section-heading">Application roles</h2>
    <ul class="roles">
      {#each APPLICATION_ROLES as role (role.id)}
        <li class="role">
          <p class={['sample', `sample--${role.id}`]}>{role.sample}</p>
          <p class="caption">{role.label} <code>{role.token}</code></p>
        </li>
      {/each}
    </ul>
  </section>

  <article class="article" aria-labelledby="article-title">
    <h2 id="article-title" class="reading-heading-1">Setting type for a long read</h2>
    <p class="reading-small">
      This article is set in the reading roles, from its title to its captions.
    </p>

    <p>
      A dashboard and an essay ask different things of the same letters. On a dashboard the eye
      jumps between short labels, so small text and tight lines let more of the work fit on one
      screen. In an essay the eye travels along one line after another for many minutes, and what
      helped it jump now slows it down.
    </p>
    <p>
      The reading roles answer that without starting a second scale. They name steps for a page that
      is meant to be read from the top to the bottom, and they leave every application screen
      exactly as it was.
    </p>

    <h3 class="reading-heading-2">Size comes first</h3>
    <p>
      Reading text is 18 pixels at the default browser setting. Every size is written in rem, so a
      person who asks their browser for larger text gets larger text, headings included. None of the
      roles goes below 15 pixels, which keeps captions comfortable rather than merely legible.
    </p>

    <h4 class="reading-heading-3">Headings step, they do not shout</h4>
    <p>
      Four heading roles descend from 36 pixels to the size of the body itself. The larger a heading
      is, the tighter it sits, because big type carries extra space around it that a reader does not
      need.
    </p>
    <ul>
      <li>Heading 1 names the article.</li>
      <li>Heading 2 opens a part of it.</li>
      <li>Heading 3 and heading 4 organize what is inside a part.</li>
    </ul>

    <h3 class="reading-heading-2">Then the line</h3>
    <p>
      A line that runs too long loses the reader on the way back to the left edge, and one that is
      too short breaks sentences into fragments. The reading measure holds a line to about 68
      letters, a few more or fewer depending on your system font. It is written in ch, a unit that
      follows the font, so set it on the element that carries the body size.
    </p>

    <h4 class="reading-heading-3">Room between lines</h4>
    <p>
      Body text takes a line height of 1.65. Captions need a little less, and code, whose lines are
      scanned more than they are read, sits at 1.6.
    </p>

    <h5 class="reading-heading-4">Using the roles</h5>
    <p>
      Put the measure and the body role on the article, then give headings, captions and code their
      own roles inside it. Inline code such as <code>--cinder-reading-measure</code> uses the code size,
      and a block of it looks like this:
    </p>
    <div class="reading-code">
      <CodeBlock highlighter={depictHighlighter} code={READING_STYLES} language="css" copyable />
    </div>
    <p class="reading-small">
      The application roles above keep their values. A settings screen that reads
      <code>--cinder-text-body</code> still gets 14 pixel text.
    </p>
  </article>
</main>

<style>
  .typography {
    display: grid;
    gap: var(--cinder-space-12);
    justify-content: center;
    grid-template-columns: minmax(0, var(--cinder-reading-measure));
    padding: var(--cinder-space-8) var(--cinder-pad-page) var(--cinder-space-16);
    /* The column is measured in this size's ch, the article's own. */
    font-size: var(--cinder-reading-body-font-size);
    line-height: var(--cinder-reading-body-line-height);
    overflow-wrap: anywhere;
  }

  .intro,
  .section,
  .roles,
  .role {
    display: grid;
    gap: var(--cinder-space-3);
  }

  /* The first sample is display type, larger than the heading above it. */
  .section-heading {
    margin-block-end: var(--cinder-space-4);
  }

  .roles {
    list-style: none;
    padding-inline-start: 0;
    gap: var(--cinder-space-6);
  }

  .role {
    gap: var(--cinder-space-1);
  }

  h1,
  .reading-heading-1 {
    font-size: var(--cinder-reading-heading-1-font-size);
    line-height: var(--cinder-reading-heading-1-line-height);
    font-weight: var(--cinder-reading-heading-1-font-weight);
    letter-spacing: var(--cinder-reading-heading-1-letter-spacing);
    text-wrap: balance;
  }

  .section-heading,
  .reading-heading-2 {
    font-size: var(--cinder-reading-heading-2-font-size);
    line-height: var(--cinder-reading-heading-2-line-height);
    font-weight: var(--cinder-reading-heading-2-font-weight);
    letter-spacing: var(--cinder-reading-heading-2-letter-spacing);
  }

  .reading-heading-3 {
    font-size: var(--cinder-reading-heading-3-font-size);
    line-height: var(--cinder-reading-heading-3-line-height);
    font-weight: var(--cinder-reading-heading-3-font-weight);
    letter-spacing: var(--cinder-reading-heading-3-letter-spacing);
  }

  .reading-heading-4 {
    font-size: var(--cinder-reading-heading-4-font-size);
    line-height: var(--cinder-reading-heading-4-line-height);
    font-weight: var(--cinder-reading-heading-4-font-weight);
    letter-spacing: var(--cinder-reading-heading-4-letter-spacing);
  }

  .reading-small,
  .caption {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-reading-small-font-size);
    line-height: var(--cinder-reading-small-line-height);
    font-weight: var(--cinder-reading-small-font-weight);
    letter-spacing: var(--cinder-reading-small-letter-spacing);
  }

  code {
    white-space: nowrap;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-reading-code-font-size);
  }

  .caption code {
    font-size: inherit;
  }

  .sample--display {
    font-size: var(--cinder-text-display);
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-tight);
    letter-spacing: var(--cinder-tracking-display);
  }

  .sample--page-title-large,
  .sample--page-title {
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-heading);
    letter-spacing: var(--cinder-tracking-display);
  }

  .sample--page-title-large {
    font-size: var(--cinder-text-page-title-large);
  }

  .sample--page-title {
    font-size: var(--cinder-text-page-title);
  }

  .sample--heading {
    font-size: var(--cinder-text-heading);
    font-weight: var(--cinder-font-heading);
    line-height: var(--cinder-leading-heading);
    letter-spacing: var(--cinder-tracking-tight);
  }

  .sample--section-title {
    font-size: var(--cinder-text-section-title);
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-snug);
  }

  .sample--body {
    font-size: var(--cinder-text-body);
    line-height: var(--cinder-leading-normal);
  }

  .sample--secondary {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-secondary);
    line-height: var(--cinder-leading-normal);
  }

  .sample--code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
    line-height: var(--cinder-leading-normal);
  }

  /* One space under each block, and more above a heading than below it. */
  .article > * {
    margin-block-end: var(--cinder-space-5);
  }

  .article > h2 {
    margin-block-end: var(--cinder-space-2);
  }

  .article > :is(h3, h4, h5) {
    margin-block: var(--cinder-space-8) var(--cinder-space-3);
  }

  .article > :last-child {
    margin-block-end: 0;
  }

  .article ul {
    display: grid;
    gap: var(--cinder-space-2);
    padding-inline-start: var(--cinder-space-6);
  }

  .reading-code {
    min-width: 0;
    --cinder-code-block-font-size: var(--cinder-reading-code-font-size);
    --cinder-code-block-line-height: var(--cinder-reading-code-line-height);
  }
</style>
