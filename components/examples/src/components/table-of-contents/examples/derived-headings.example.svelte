<script lang="ts" module>
  export const title = 'Derived from heading region';
  export const description =
    'Automatically derives nested entries from headings in a target content region.';
</script>

<script lang="ts">
  import { TableOfContents } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let articleId = $derived(`${mountIdPrefix ?? uid}-toc-example-article`);
  let overviewId = $derived(`${mountIdPrefix ?? uid}-overview`);
  let setupId = $derived(`${mountIdPrefix ?? uid}-setup`);
  let setupInstallId = $derived(`${mountIdPrefix ?? uid}-setup-install`);
  let setupConfigureId = $derived(`${mountIdPrefix ?? uid}-setup-configure`);
  let deploymentId = $derived(`${mountIdPrefix ?? uid}-deployment`);
</script>

<div class="toc-layout">
  <aside class="toc-aside">
    <TableOfContents target={`#${articleId}`} />
  </aside>

  <article id={articleId} class="toc-article">
    <section>
      <h2 id={overviewId}>Overview</h2>
      <p style="margin: 0.5rem 0 0;">A quick summary of what this page covers.</p>
    </section>
    <section>
      <h2 id={setupId}>Setup</h2>
      <p style="margin: 0.5rem 0 0;">Install dependencies and configure your environment.</p>
      <h3 id={setupInstallId} style="margin-block-start: var(--cinder-space-4);">
        Install packages
      </h3>
      <p style="margin: 0.5rem 0 0;">Install the dependencies needed for your project.</p>
      <h3 id={setupConfigureId} style="margin-block-start: var(--cinder-space-4);">
        Configure project
      </h3>
      <p style="margin: 0.5rem 0 0;">Add and tune configuration values.</p>
    </section>
    <section>
      <h2 id={deploymentId}>Deployment</h2>
      <p style="margin: 0.5rem 0 0;">Push your build to production.</p>
    </section>
  </article>
</div>

<style>
  /* Two columns where the container is wide enough for both, one stacked column where it is not.
     The outline sticks beside the article only in two columns: stacked, a pinned outline would
     float over the text it sits above. Stacked, it spans the width and a rule separates it. */
  .toc-layout {
    container-type: inline-size;
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-6);
    align-items: flex-start;
  }

  .toc-aside {
    flex: 1 1 100%;
    padding-block-end: var(--cinder-space-4);
    border-block-end: var(--cinder-border-width) solid var(--cinder-border-muted);
  }

  .toc-article {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-8);
    flex: 1 1 18rem;
    min-inline-size: 0;
  }

  @container (min-width: 36rem) {
    .toc-aside {
      position: sticky;
      inset-block-start: var(--cinder-space-4);
      flex: 0 0 16rem;
      padding-block-end: 0;
      border-block-end: none;
    }
  }
</style>
