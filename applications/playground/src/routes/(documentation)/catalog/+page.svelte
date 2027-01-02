<script lang="ts">
  import { Link } from '@lostgradient/cinder';
  import type { SidebarDocumentData } from '../../../native-document-data.ts';
  import {
    catalogComponentHref,
    catalogComponentLabel,
    catalogGroups,
    catalogSections,
  } from '../../../shell-app/component-catalog.ts';
  import ShellDocument from '../../../shell-app/shell-document.svelte';
  import Shell from '../../../shell-app/shell.svelte';

  let { data }: { data: SidebarDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components} catalog>
    {#snippet landing()}
      <main class="catalog">
        <h1>Component catalog</h1>
        <p>Compare components by what you want to build.</p>
        <nav aria-label="Catalog categories">
          {#each catalogGroups as group (group.title)}
            <div class="catalog-category-group">
              <p>{group.title}</p>
              <ul class="catalog-categories" aria-label={group.title}>
                {#each group.categories as category (category.id)}
                  <li><a href={'#' + category.id}>{category.title}</a></li>
                {/each}
              </ul>
            </div>
          {/each}
        </nav>

        {#each catalogSections as category (category.id)}
          <section id={category.id} class="catalog-category">
            <h2>{category.title}</h2>
            {#each category.families as family (family.id)}
              <section id={family.id} class="catalog-family">
                <h3>{family.title}</h3>
                <dl>
                  {#each family.options.length > 0 ? family.options : family.components as component (component.id)}
                    <div>
                      <dt>
                        <Link href={catalogComponentHref(component.id)}>
                          {catalogComponentLabel(component)}
                        </Link>
                      </dt>
                      <dd>{component.description}</dd>
                    </div>
                  {/each}
                </dl>
              </section>
            {/each}
          </section>
        {/each}
      </main>
    {/snippet}
  </Shell>
</ShellDocument>

<style>
  .catalog {
    inline-size: min(100%, 86ch);
    margin-inline: auto;
    padding: var(--cinder-space-8) var(--cinder-space-6);
    overflow-wrap: anywhere;
  }

  .catalog-category-group {
    margin-block-start: var(--cinder-space-3);
  }

  .catalog-category-group > p {
    font-weight: var(--cinder-font-semibold);
  }

  .catalog-categories {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2) var(--cinder-space-4);
    padding: 0;
    margin-block: var(--cinder-space-1) 0;
    list-style: none;
  }

  .catalog-categories a {
    color: var(--cinder-accent-text);
    text-underline-offset: 0.15em;
  }

  .catalog-category {
    margin-block-start: var(--cinder-space-10);
  }

  .catalog-family {
    margin-block-start: var(--cinder-space-6);
  }

  .catalog-category,
  .catalog-family {
    scroll-margin-block-start: calc(var(--dx-nav-bar-height, 0px) + var(--cinder-space-3));
  }

  dl {
    display: grid;
    gap: var(--cinder-space-3);
  }

  dl > div {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 3fr);
    gap: var(--cinder-space-2) var(--cinder-space-4);
  }

  dd {
    margin: 0;
  }

  @media (max-width: 720px) {
    dl > div {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--cinder-space-1);
    }
  }
</style>
