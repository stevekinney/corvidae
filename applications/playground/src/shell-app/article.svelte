<script lang="ts">
  /*
   * The article page (`/article`): a long article written as plain HTML and styled by one class,
   * `.cinder-article`, with every element that class covers. The page adds only its column.
   */
  import { CodeBlock } from '@lostgradient/cinder';

  import { depictHighlighter } from '../depict-highlighter.ts';

  const FEED = `export async function readFeed(url: string): Promise<Entry[]> {
  const response = await fetch(url, { headers: { accept: 'application/feed+json' } });
  if (!response.ok) throw new Error(\`The feed answered \${response.status}.\`);
  const feed: { items: Entry[] } = await response.json();
  return feed.items.toSorted((first, second) => second.published.localeCompare(first.published));
}`;

  const COLUMNS = ['Page', 'Words', 'Images', 'Requests', 'Weight', 'First paint', 'Last checked'];
  const ROWS = [
    ['Front page', '420', '3', '18', '212 kB', '0.6 s', '2 December'],
    ['Longest essay', '6,180', '14', '31', '1.1 MB', '1.4 s', '9 December'],
    ['Photo journal', '910', '42', '57', '4.8 MB', '2.2 s', '16 December'],
  ];
</script>

<main class="article-page">
  <article class="cinder-article">
    <h1>Keeping a slow website: notes on writing for the long read</h1>
    <p>
      A page somebody reads for ten minutes asks for different things from a page they operate. The
      type is larger, the line is shorter and nothing moves. These notes collect what has held up
      after a year of publishing essays on <a href="/guide">a site built with Cinder</a>, from the
      first paragraph to the last footnote.<sup
        ><a href="#note-1" id="ref-1" data-footnote-ref>1</a></sup
      >
    </p>
    <p>
      The short version is that <strong>the words come first</strong>. Everything else, including
      the
      <code>stylesheet</code>, exists to get out of their way. Press
      <kbd>Ctrl</kbd> and <kbd>+</kbd> and the page should still read well.
    </p>

    <h2>Start with the line</h2>
    <p>
      A line of about sixty-eight letters lets the eye find the start of the next one without
      searching. Longer lines feel like work; shorter ones break a sentence into fragments.
    </p>
    <blockquote>
      <p>
        If a reader has to hunt for the next line, the page has already lost part of their
        attention, and no amount of decoration buys it back.
      </p>
    </blockquote>
    <p>Three habits follow from that:</p>
    <ul>
      <li>Keep headings close to the text they introduce.</li>
      <li>
        Give code and tables the whole column, because a wrapped line of code is harder to read than
        a scrolled one.
        <ul>
          <li>A table scrolls on its own.</li>
          <li>So does a long command.</li>
        </ul>
      </li>
      <li>Write captions as sentences.</li>
    </ul>

    <h3>A checklist before publishing</h3>
    <ol>
      <li>Read the article aloud once.</li>
      <li>Follow every link.</li>
      <li>Open it on a phone.</li>
    </ol>
    <ul class="contains-task-list">
      <li class="task-list-item">
        <input type="checkbox" checked disabled aria-label="Done" /> Give every image a
        <code>width</code> and a <code>height</code>.
      </li>
      <li class="task-list-item">
        <input type="checkbox" disabled aria-label="Not done" /> Replace the last screenshot with a drawing.
      </li>
    </ul>

    <hr />

    <h2>Code in the middle of prose</h2>
    <p>
      A sample should be short enough to take in at once. When it is not, let it scroll rather than
      shrinking the type. The feed reader below is highlighted on the server, so it arrives colored:
    </p>
    <CodeBlock code={FEED} language="typescript" highlighter={depictHighlighter} copyable />
    <p>
      A plain block works too, with nothing but markup. The address in this command is longer than
      any phone is wide:
    </p>
    <pre><code
        >curl --fail --silent --show-error https://example.com/feeds/essays.json --output essays.json --retry 3</code
      ></pre>

    <h3>What a page weighs</h3>
    <p>Numbers keep the argument honest. These are three pages from the same site.</p>
    <table>
      <thead>
        <tr>
          {#each COLUMNS as column, index (column)}
            <th align={index === 0 ? undefined : 'right'}>{column}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each ROWS as row (row[0])}
          <tr>
            {#each row as cell, index (index)}
              <td align={index === 0 ? undefined : 'right'}>{cell}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
    <p>
      A fast laptop hides the cost of every image, so measure on the slowest phone you own. The
      figures above come from a five-year-old phone on a train.
    </p>

    <h2>Pictures and their captions</h2>
    <p>
      A picture earns its place when the text cannot say the same thing. A single photograph beside
      the paragraph that needs it does more than a gallery at the end.
    </p>
    <figure>
      <img
        src="/media/intro-wide.jpg"
        width="1920"
        height="1080"
        alt="A gradient from blue at the top left to near black at the bottom right"
      />
      <figcaption>
        A picture wider than the text shrinks to fit. A caption says what to look for, not what the
        reader can already see.
      </figcaption>
    </figure>

    <h3>A little arithmetic</h3>
    <p>
      The time it takes to read an article is its word count over a reading speed, usually about 240
      words a minute:
    </p>
    <math display="block">
      <mrow>
        <mi>t</mi>
        <mo>=</mo>
        <mfrac>
          <mi>words</mi>
          <mn>240</mn>
        </mfrac>
      </mrow>
    </math>

    <h3>Terms used here</h3>
    <dl>
      <dt>Measure</dt>
      <dd>The length of a line of text.</dd>
      <dt>Leading</dt>
      <dd>The space from one baseline to the next.</dd>
    </dl>

    <details open>
      <summary>Why not justify the text?</summary>
      <p>
        Justified text without good hyphenation opens rivers of white space between words,
        especially in a narrow column.
      </p>
    </details>
    <details>
      <summary>Does any of this need JavaScript?</summary>
      <p>No. The article is HTML and one stylesheet.</p>
    </details>

    <h4>Where to go next</h4>
    <p>
      The <a href="/typography">typography page</a> shows each reading role on its own.<sup
        ><a href="#note-2" id="ref-2" data-footnote-ref>2</a></sup
      >
    </p>

    <section data-footnotes aria-labelledby="footnote-label">
      <h2 id="footnote-label" class="cinder-sr-only">Footnotes</h2>
      <ol>
        <li id="note-1">
          <p>
            The essays are plain files, so a change to the style reaches all of them.
            <a href="#ref-1" aria-label="Back to reference 1">↩</a>
          </p>
        </li>
        <li id="note-2">
          <p>
            The roles are tokens, and a theme can retune them.
            <a href="#ref-2" aria-label="Back to reference 2">↩</a>
          </p>
        </li>
      </ol>
    </section>
  </article>
</main>

<style>
  .article-page {
    display: grid;
    grid-template-columns: minmax(0, 52rem);
    justify-content: center;
    padding: var(--cinder-space-8) var(--cinder-pad-page) var(--cinder-space-16);
  }
</style>
