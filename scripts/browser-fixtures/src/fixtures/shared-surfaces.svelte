<script lang="ts">
  import {
    Badge,
    Banner,
    Breadcrumbs,
    Button,
    DockedActionBar,
    FormField,
    FormSection,
    GroupedList,
    GroupedListItem,
    Meter,
    Input,
    PageHeader,
    Section,
    Statistic,
    StatisticGroup,
    StatusDot,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
  } from '@lostgradient/cinder';
</script>

<!-- 2026-11-28 design review of the Sorter boards: Cinder parts that sit together share one
     surface, one text edge and one centre line, and phone controls are drawn compact. -->
<div class="example-frame">
  <!-- The docked bar's text shares the 16px text edge of the list above it; its buttons are drawn
       at their compact size on every pointer and in a narrow bar. -->
  <div data-testid="docked-bar" class="docked-column">
    <GroupedList>
      <GroupedListItem>
        {#snippet title()}Daily budget{/snippet}
      </GroupedListItem>
    </GroupedList>
    <DockedActionBar label="Budget actions">
      <span data-testid="docked-bar-text">Two rules changed</span>
      {#snippet actions()}
        <Button variant="secondary">Discard</Button>
        <Button variant="primary">Save rules</Button>
      {/snippet}
    </DockedActionBar>
  </div>

  <!-- A description and a subtitle keep a readable measure at 1920. -->
  <div data-testid="measure">
    <PageHeader
      title="Budget and usage"
      headingLevel={2}
      description="Sorter runs your rules against every new message. Each run spends from the daily budget, and a rule that would go over it waits until the next day starts instead of running late."
    />
    <GroupedList>
      <GroupedListItem>
        {#snippet title()}Newsletters to Reading{/snippet}
        {#snippet subtitle()}Moves every message from a sender you have marked as a newsletter into
          the Reading label, skips the inbox, and marks it read after seven days.{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <!-- A two-line row centres its trailing cluster (value, chevron, actions) on the row as one
       unit, so a status and a button beside it share a centre line. -->
  <div data-testid="trailing">
    <GroupedList>
      <GroupedListItem href="/rules/newsletters">
        {#snippet title()}Newsletters to Reading{/snippet}
        {#snippet subtitle()}Ran 4 minutes ago{/snippet}
        {#snippet trailing()}<StatusDot word="Running" />{/snippet}
      </GroupedListItem>
      <GroupedListItem actions={[{ label: 'Pause', onclick: () => {} }]}>
        {#snippet title()}Receipts to Finance{/snippet}
        {#snippet subtitle()}Ran an hour ago{/snippet}
        {#snippet trailing()}<StatusDot word="Running" />{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <!-- A stat whose label wraps keeps its value on its neighbours' line, and the group is the
       GroupedList's surface. -->
  <div data-testid="statistics" class="statistic-column">
    <StatisticGroup label="Today" columns={3}>
      <Statistic label="Messages sorted" value="1,284" />
      <Statistic label="Rules that ran against the daily budget" value="42" />
      <Statistic label="Spent" value="$3.10" caption="of $5.00" />
    </StatisticGroup>
    <div data-testid="statistics-plain">
      <StatisticGroup label="Failures" variant="plain" columns={2}>
        <Statistic label="Failed in 24 hours" value="3" />
        <Statistic label="Retried" value="1" />
      </StatisticGroup>
    </div>
    <GroupedList>
      <GroupedListItem>
        {#snippet title()}Budget{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <!-- A table too wide for a phone scrolls inside its frame with a cue at the inline end, and
       never widens the page. -->
  <div data-testid="table">
    <Table caption="Rule runs">
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Rule">Rule</TableHeaderCell>
          <TableHeaderCell label="Runs today">Runs today</TableHeaderCell>
          <TableHeaderCell label="Messages moved">Messages moved</TableHeaderCell>
          <TableHeaderCell label="Spent">Spent</TableHeaderCell>
          <TableHeaderCell label="Last run">Last run</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Newsletters to Reading</TableCell>
          <TableCell>288</TableCell>
          <TableCell>1,204</TableCell>
          <TableCell>$1.20</TableCell>
          <TableCell>4 minutes ago</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>Receipts to Finance</TableCell>
          <TableCell>96</TableCell>
          <TableCell>80</TableCell>
          <TableCell>$0.40</TableCell>
          <TableCell>An hour ago</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>

  <!-- A wide table with a sticky header in a bounded box: the header stays over the body when the
       body scrolls up beneath it. -->
  <div data-testid="table-sticky">
    <Table caption="Rule runs by hour" stickyHeader scrollContainerProps={{ class: 'sticky-box' }}>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Rule">Rule</TableHeaderCell>
          <TableHeaderCell label="Runs today">Runs today</TableHeaderCell>
          <TableHeaderCell label="Messages moved">Messages moved</TableHeaderCell>
          <TableHeaderCell label="Spent">Spent</TableHeaderCell>
          <TableHeaderCell label="Last run">Last run</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each ['Newsletters', 'Receipts', 'Travel', 'Social', 'Promotions', 'Updates'] as rule (rule)}
          <TableRow>
            <TableCell>{rule}</TableCell>
            <TableCell>96</TableCell>
            <TableCell>80</TableCell>
            <TableCell>$0.40</TableCell>
            <TableCell>An hour ago</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>

  <!-- A grouped FormSection, a Table and a GroupedList under Section headings are one surface,
       with one text inset, and a heading at a level is one size. -->
  <div data-testid="surfaces" class="statistic-column">
    <Section title="Budget" level={2}>
      <GroupedList>
        <GroupedListItem>
          {#snippet title()}Daily budget{/snippet}
        </GroupedListItem>
      </GroupedList>
    </Section>
    <FormSection heading="Limits" headingLevel={2} grouped>
      <FormField id="shared-surfaces-daily-limit" label="Daily limit">
        <Input id="shared-surfaces-daily-limit" value="5.00" />
      </FormField>
    </FormSection>
    <Table caption="Spend">
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Rule">Rule</TableHeaderCell>
          <TableHeaderCell label="Spent">Spent</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Newsletters</TableCell>
          <TableCell>$1.20</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>

  <!-- On a phone the trail is a back link, a separator and the current page, and the back
       chevron's ink starts on the page title's edge. -->
  <div data-testid="breadcrumbs">
    <Breadcrumbs
      items={[
        { label: 'Settings', href: '/settings' },
        { label: 'Mail', href: '/settings/mail' },
        { label: 'Budget' },
      ]}
    />
    <PageHeader title="Budget" headingLevel={2} />
  </div>

  <!-- Every banner tone has one edge treatment, and the neutral fill stands off the page. -->
  <div data-testid="banners" class="banner-stack">
    <Banner variant="neutral" dismissible={false} title="Heads up"
      >Rules run every five minutes.</Banner
    >
    <Banner variant="info" dismissible={false} title="Note">Digests send at 8 am.</Banner>
    <Banner variant="warning" dismissible={false} title="Almost out"
      >Today's budget is 90% spent.</Banner
    >
  </div>

  <!-- Every badge tone is one pill shape in both themes: its fill stands off the surface. -->
  {#snippet badges()}
    <Badge variant="neutral">Neutral</Badge>
    <Badge variant="info">Info</Badge>
    <Badge variant="accent">Accent</Badge>
    <Badge variant="success">Success</Badge>
    <Badge variant="warning">Warning</Badge>
    <Badge variant="danger">Danger</Badge>
  {/snippet}
  <div data-testid="badges" class="badge-row">{@render badges()}</div>
  <div data-testid="badges-raised" class="badge-row raised">{@render badges()}</div>

  <!-- Each meter segment tone stands off the track in both themes. -->
  <div data-testid="meter">
    <Meter
      ariaLabel="Today's budget"
      value={70}
      max={100}
      segments={[
        { label: 'Rules', value: 30 },
        { label: 'Digests', value: 25 },
        { label: 'Replies', value: 15 },
      ]}
    />
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  :global(.sticky-box) {
    max-block-size: var(--cinder-space-32);
    overflow-y: auto;
  }

  .statistic-column {
    display: grid;
    gap: var(--cinder-space-4);
  }

  .banner-stack {
    display: grid;
    gap: var(--cinder-space-3);
  }

  .badge-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-4);
  }

  .raised {
    border-radius: var(--cinder-radius-surface);
    background: var(--cinder-surface-raised);
  }

  .docked-column {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }
</style>
