<!--
  Every component whose root is an inline-size container, one per `Stack` (COR-3515). A size
  container takes no width from its contents, so a parent that shrinks its children to fit gives it
  none unless its own stylesheet sets one. `size-containers.playwright.ts` in chat's browser suite
  measures each row in a block parent and in a stretched, start, center and end `Stack`. The page
  lives here because Chat is the one package that depends on Cinder and the Editor.
-->
<script lang="ts">
  import { ChatInput, Chat, createConversation } from '@lostgradient/chat';
  import {
    Accordion,
    AccordionItem,
    ApprovalCard,
    ArticleCard,
    ArticleHeader,
    Banner,
    Breadcrumbs,
    CallToAction,
    Callout,
    Collapsible,
    ColorPicker,
    ContactMethods,
    DescriptionList,
    DockedActionBar,
    ErrorState,
    Faq,
    FeatureList,
    FileUpload,
    FilterBar,
    Footer,
    FormActions,
    FormSection,
    Grid,
    Hero,
    Inspector,
    JobListing,
    JsonDiffViewer,
    JsonViewer,
    KanbanBoard,
    LogoCloud,
    NavigationBar,
    NavigationItem,
    PageHeader,
    Pagination,
    PersonCard,
    PricingComparison,
    RingChart,
    SchemaView,
    Section,
    SettingRow,
    StackedListItem,
    Stack,
    Statistic,
    StatisticGroup,
    Steps,
    Tabs,
    Tab,
    TabList,
    TabPanel,
    TagInput,
    Testimonial,
    Timeline,
    TransferList,
    WeekSchedule,
  } from '@lostgradient/cinder';
  import {
    DiffReview,
    MarkdownEditor,
    ReviewEditor,
    createDiffReviewState,
  } from '@lostgradient/editor';
  import Mail from '@lucide/svelte/icons/mail';

  const review = createDiffReviewState([
    {
      targetId: 'readme',
      kind: 'markdown',
      label: 'README.md',
      original: 'Ship login.',
      current: 'Ship login and export.',
      normalizeInputs: true,
    },
  ]);
  if (!review.ok) throw new Error('Fixture setup failed: invalid target list.');
  const diffState = review.value;
  const targets = [
    {
      targetId: 'readme',
      kind: 'markdown' as const,
      label: 'README.md',
      original: 'Ship login.',
      current: 'Ship login and export.',
      normalizeInputs: true,
    },
  ];

  const chart = [{ id: 'done', label: 'Done', value: 4 }];
  let conversation = $state(createConversation({ id: 'sizes', title: 'Sizes' }));
  let columns = $state([{ id: 'todo', title: 'To do', cards: [{ id: 'a', title: 'Write' }] }]);
</script>

{#snippet row(name: string, content: import('svelte').Snippet)}
  <div data-row={name}>
    <Stack align="start">{@render content()}</Stack>
  </div>
{/snippet}

{#snippet accordion()}
  <Accordion><AccordionItem id="one" title="One">Body</AccordionItem></Accordion>
{/snippet}
{#snippet approvalCard()}
  <ApprovalCard
    tool={{ name: 'shell', risk: 'low' }}
    operation={{ kind: 'command', command: 'ls' }}
    policyVersion="1"
    idempotencyKey="sizes"
    state="pending"
  />
{/snippet}
{#snippet articleCard()}<ArticleCard title="A card" />{/snippet}
{#snippet articleHeader()}<ArticleHeader title="A header" />{/snippet}
{#snippet banner()}<Banner>Saved.</Banner>{/snippet}
{#snippet breadcrumbs()}
  <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Here' }]} />
{/snippet}
{#snippet callToAction()}<CallToAction title="Start" />{/snippet}
{#snippet callout()}<Callout>Read this.</Callout>{/snippet}
{#snippet chatInput()}<ChatInput />{/snippet}
{#snippet chat()}
  <Chat bind:conversation />
{/snippet}
{#snippet collapsibleFlat()}
  <Collapsible trigger="Details" variant="flat">Body</Collapsible>
{/snippet}
{#snippet colorPicker()}<ColorPicker label="Accent" />{/snippet}
{#snippet contactMethods()}
  <ContactMethods
    items={[{ id: 'mail', icon: Mail, title: 'Email', value: 'hello@example.com' }]}
  />
{/snippet}
{#snippet descriptionColumns()}
  <DescriptionList variant="two-column" items={[{ term: 'Name', definition: 'Ada' }]} />
{/snippet}
{#snippet descriptionFields()}
  <DescriptionList variant="fields" items={[{ term: 'Name', definition: 'Ada' }]} />
{/snippet}
{#snippet diffReview()}<DiffReview {targets} state={diffState} />{/snippet}
{#snippet dockedActionBar()}
  <DockedActionBar>
    {#snippet actions()}<button type="button">Save</button>{/snippet}
  </DockedActionBar>
{/snippet}
{#snippet errorStateRow()}
  <ErrorState variant="row" title="Failed" description="Try again." />
{/snippet}
{#snippet faq()}<Faq items={[{ id: 'q', question: 'Why?', answer: 'Because.' }]} />{/snippet}
{#snippet featureList()}
  <FeatureList items={[{ id: 'f', title: 'Fast', description: 'Quick.' }]} />
{/snippet}
{#snippet fileUpload()}<FileUpload label="Files" />{/snippet}
{#snippet filterBar()}<FilterBar searchQuery="" />{/snippet}
{#snippet footer()}<Footer brand="Example" copyright="2026" />{/snippet}
{#snippet formActions()}
  <FormActions>
    {#snippet end()}<button type="button">Save</button>{/snippet}
  </FormActions>
{/snippet}
{#snippet formSection()}<FormSection legend="Profile">Fields</FormSection>{/snippet}
{#snippet grid()}<Grid><span>One</span><span>Two</span></Grid>{/snippet}
{#snippet hero()}<Hero title="Welcome" />{/snippet}
{#snippet inspector()}<Inspector>Properties</Inspector>{/snippet}
{#snippet jobListing()}<JobListing items={[{ id: 'j', title: 'Writer', href: '#' }]} />{/snippet}
{#snippet jsonDiffViewer()}<JsonDiffViewer before={{ a: 1 }} after={{ a: 2 }} />{/snippet}
{#snippet jsonViewer()}<JsonViewer value={{ a: 1 }} />{/snippet}
{#snippet kanbanBoard()}
  <KanbanBoard
    {columns}
    getCardKey={(card) => card.id}
    getCardLabel={(card) => card.title}
    onColumnsChange={(next) => (columns = next)}
  />
{/snippet}
{#snippet logoCloud()}
  <LogoCloud
    logos={[
      {
        id: 'l',
        src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='20'/%3E",
        alt: 'Example',
      },
    ]}
  />
{/snippet}
{#snippet markdownEditor()}<MarkdownEditor id="sizes-markdown" value="Words" />{/snippet}
{#snippet navigationBar()}
  <NavigationBar>
    {#snippet items()}<NavigationItem href="#">Home</NavigationItem>{/snippet}
  </NavigationBar>
{/snippet}
{#snippet pageHeader()}<PageHeader title="Barnegat" description="A short line." />{/snippet}
{#snippet pagination()}<Pagination page={1} totalPages={3} />{/snippet}
{#snippet personCard()}<PersonCard name="Ada Quill" />{/snippet}
{#snippet pricingComparison()}
  <PricingComparison
    caption="Plans"
    tiers={[{ id: 't', name: 'Free', price: '$0' }]}
    groups={[
      { id: 'g', label: 'Core', features: [{ id: 'f', label: 'Sync', values: { t: true } }] },
    ]}
  />
{/snippet}
{#snippet reviewEditor()}<ReviewEditor id="sizes-review" value="Words" />{/snippet}
{#snippet ringChart()}<RingChart label="Progress" series={chart} />{/snippet}
{#snippet schemaView()}<SchemaView schema={{ type: 'string' }} />{/snippet}
{#snippet sectionDisplay()}<Section title="Title" size="display">Body</Section>{/snippet}
{#snippet settingRow()}
  <SettingRow id="sizes-setting" label="Sync">
    {#snippet control()}<input type="checkbox" aria-label="Sync" />{/snippet}
  </SettingRow>
{/snippet}
{#snippet stackedListItem()}
  <ul style="display: contents">
    <StackedListItem label="Item">
      {#snippet title()}Item{/snippet}
    </StackedListItem>
  </ul>
{/snippet}
{#snippet statisticTrend()}
  <Statistic label="Orders" value="12" trend={[1, 3, 2]} />
{/snippet}
{#snippet statisticGroup()}
  <StatisticGroup><Statistic label="Orders" value="12" /></StatisticGroup>
{/snippet}
{#snippet steps()}
  <Steps label="Progress" steps={[{ id: 's', label: 'One', status: 'current' }]} />
{/snippet}
{#snippet tabs()}
  <Tabs value="one">
    <TabList label="Views"><Tab value="one">One</Tab></TabList>
    <TabPanel value="one">Panel</TabPanel>
  </Tabs>
{/snippet}
{#snippet tagInputFlat()}<TagInput label="Tags" flat />{/snippet}
{#snippet testimonial()}
  <Testimonial quote="Good." author={{ name: 'Ada' }} />
{/snippet}
{#snippet timelineList()}
  <Timeline
    variant="list"
    entries={[{ id: 'e', datetime: '2026-01-01', timestamp: 'Jan 1', title: 'Shipped' }]}
  />
{/snippet}
{#snippet transferList()}<TransferList items={[{ id: 'i', label: 'Item' }]} />{/snippet}
{#snippet weekSchedule()}<WeekSchedule days={[{ day: 'Monday', closed: true }]} />{/snippet}

<main>
  <h1>Size containers in a Stack</h1>
  {@render row('accordion', accordion)}
  {@render row('approval-card', approvalCard)}
  {@render row('article-card', articleCard)}
  {@render row('article-header', articleHeader)}
  {@render row('banner', banner)}
  {@render row('breadcrumbs', breadcrumbs)}
  {@render row('call-to-action', callToAction)}
  {@render row('callout', callout)}
  {@render row('chat', chat)}
  {@render row('chat-input', chatInput)}
  {@render row('collapsible-flat', collapsibleFlat)}
  {@render row('color-picker', colorPicker)}
  {@render row('contact-methods', contactMethods)}
  {@render row('description-list-two-column', descriptionColumns)}
  {@render row('description-list-fields', descriptionFields)}
  {@render row('diff-review', diffReview)}
  {@render row('docked-action-bar', dockedActionBar)}
  {@render row('error-state-row', errorStateRow)}
  {@render row('faq', faq)}
  {@render row('feature-list', featureList)}
  {@render row('file-upload', fileUpload)}
  {@render row('filter-bar', filterBar)}
  {@render row('footer', footer)}
  {@render row('form-actions', formActions)}
  {@render row('form-section', formSection)}
  {@render row('grid', grid)}
  {@render row('hero', hero)}
  {@render row('inspector', inspector)}
  {@render row('job-listing', jobListing)}
  {@render row('json-diff-viewer', jsonDiffViewer)}
  {@render row('json-viewer', jsonViewer)}
  {@render row('kanban-board', kanbanBoard)}
  {@render row('logo-cloud', logoCloud)}
  {@render row('markdown-editor', markdownEditor)}
  {@render row('navigation-bar', navigationBar)}
  {@render row('page-header', pageHeader)}
  {@render row('pagination', pagination)}
  {@render row('person-card', personCard)}
  {@render row('pricing-comparison', pricingComparison)}
  {@render row('review-editor', reviewEditor)}
  {@render row('ring-chart', ringChart)}
  {@render row('schema-view', schemaView)}
  {@render row('section-display', sectionDisplay)}
  {@render row('setting-row', settingRow)}
  {@render row('stacked-list-item', stackedListItem)}
  {@render row('statistic-trend', statisticTrend)}
  {@render row('statistic-group', statisticGroup)}
  {@render row('steps', steps)}
  {@render row('tabs', tabs)}
  {@render row('tag-input-flat', tagInputFlat)}
  {@render row('testimonial', testimonial)}
  {@render row('timeline-list', timelineList)}
  {@render row('transfer-list', transferList)}
  {@render row('week-schedule', weekSchedule)}
</main>
