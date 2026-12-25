<script lang="ts">
  import { default as GroupedListItem } from '@lostgradient/grouped-list/components/grouped-list-item/index.ts';
  import { default as GroupedList } from '@lostgradient/grouped-list/components/grouped-list/index.ts';
</script>

<!-- COR-3557: time-led rows in a 280px, a 350px and a 720px container. A narrow name is never
     broken inside a word. COR-3557 AC4: the same rows in a list with `divided={false}`. -->
<div class="example-frame">
  <div data-testid="timed-280" class="width-280">
    <GroupedList aria-label="Open now 280">
      <GroupedListItem
        href="/place/sunken-ship"
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="stale-280"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/fern"
        timeWindow="11 pm–2 am"
        timeCaption="1 h 30 min left"
        staleAge="11 wk"
        data-testid="long-280"
      >
        {#snippet title()}Fern and Fig Neighborhood Kitchen and Bar{/snippet}
        {#snippet subtitle()}$1 off everything at the bar{/snippet}
        {#snippet trailing()}3.4 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/lantern"
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        data-testid="photo-280"
      >
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet subtitle()}$8 classics and $6 house wine{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
        {#snippet photo()}<span
            role="img"
            aria-label="Photo of Larimer Lantern"
            class="sample-photo"
          ></span>{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/sunken-ship"
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="open-280"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-280"
      >
        {#snippet title()}Corner Pocket{/snippet}
        {#snippet subtitle()}$4 drafts and $8 wings{/snippet}
        {#snippet trailing()}1.6 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-bare-280"
      >
        {#snippet title()}Corner Pocket{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/owl" timeWindow="4–7 pm" data-testid="action-280">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/luz" timeWindow="4–7 pm" suggested data-testid="suggested-280">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/pier" timeWindow="All day" data-testid="bare-280">
        {#snippet title()}The Pier{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="timed-350" class="width-350">
    <GroupedList aria-label="Open now 350">
      <GroupedListItem
        href="/place/sunken-ship"
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="stale-350"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/fern"
        timeWindow="11 pm–2 am"
        timeCaption="1 h 30 min left"
        staleAge="11 wk"
        data-testid="long-350"
      >
        {#snippet title()}Fern and Fig Neighborhood Kitchen and Bar{/snippet}
        {#snippet subtitle()}$1 off everything at the bar{/snippet}
        {#snippet trailing()}3.4 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/lantern"
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        data-testid="photo-350"
      >
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet subtitle()}$8 classics and $6 house wine{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
        {#snippet photo()}<span
            role="img"
            aria-label="Photo of Larimer Lantern"
            class="sample-photo"
          ></span>{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/sunken-ship"
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="open-350"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-350"
      >
        {#snippet title()}Corner Pocket{/snippet}
        {#snippet subtitle()}$4 drafts and $8 wings{/snippet}
        {#snippet trailing()}1.6 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-bare-350"
      >
        {#snippet title()}Corner Pocket{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/owl" timeWindow="4–7 pm" data-testid="action-350">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/luz" timeWindow="4–7 pm" suggested data-testid="suggested-350">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem timeWindow="4–7 pm" data-testid="action-bare-350">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/pier" timeWindow="All day" data-testid="bare-350">
        {#snippet title()}The Pier{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="timed-720" class="width-720">
    <GroupedList aria-label="Open now 720">
      <GroupedListItem
        href="/place/sunken-ship"
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="stale-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/fern"
        timeWindow="11 pm–2 am"
        timeCaption="1 h 30 min left"
        staleAge="11 wk"
        data-testid="long-720"
      >
        {#snippet title()}Fern and Fig Neighborhood Kitchen and Bar{/snippet}
        {#snippet subtitle()}$1 off everything at the bar{/snippet}
        {#snippet trailing()}3.4 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/lantern"
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        data-testid="photo-720"
      >
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet subtitle()}$8 classics and $6 house wine{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
        {#snippet photo()}<span
            role="img"
            aria-label="Photo of Larimer Lantern"
            class="sample-photo"
          ></span>{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/sunken-ship"
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        staleAge="11 wk"
        data-testid="open-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        timeCaption="45 min left"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-720"
      >
        {#snippet title()}Corner Pocket{/snippet}
        {#snippet subtitle()}$4 drafts and $8 wings{/snippet}
        {#snippet trailing()}1.6 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="3–6 pm"
        actions={[{ label: 'Review', href: '/review' }]}
        data-testid="actions-bare-720"
      >
        {#snippet title()}Corner Pocket{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/owl" timeWindow="4–7 pm" data-testid="action-720">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/luz" timeWindow="4–7 pm" suggested data-testid="suggested-720">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/pier" timeWindow="All day" data-testid="bare-720">
        {#snippet title()}The Pier{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <!-- COR-3595: where a row's text ends, in a 358px group (a phone's page) and a wide one. -->
  <div data-testid="edges-358" class="width-358">
    <GroupedList aria-label="Edges, phone">
      <GroupedListItem
        href="/place/open"
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-open-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-open-bare-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/chevron"
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-chevron-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        chevronColumn
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-column-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-action-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem
        actions={[{ label: 'Review', href: '/review' }]}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-actions-358"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem data-testid="edge-plain-358">
        {#snippet title()}Workflow started{/snippet}
        {#snippet subtitle()}09:30:12{/snippet}
        {#snippet trailing()}10:42 AM{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div data-testid="edges-720" class="width-720">
    <GroupedList aria-label="Edges, wide">
      <GroupedListItem
        href="/place/open"
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-open-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        chevron={false}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-open-bare-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
      </GroupedListItem>
      <GroupedListItem
        href="/place/chevron"
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-chevron-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        chevronColumn
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-column-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-action-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
        {#snippet action()}<span class="sample-action">…</span>{/snippet}
      </GroupedListItem>
      <GroupedListItem
        actions={[{ label: 'Review', href: '/review' }]}
        timeWindow="2–8 pm"
        timeCaption="2 h 45 min left"
        data-testid="edge-actions-720"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer until the game ends{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem data-testid="edge-plain-720">
        {#snippet title()}Workflow started{/snippet}
        {#snippet subtitle()}09:30:12{/snippet}
        {#snippet trailing()}10:42 AM{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="lead-list" class="width-350">
    <GroupedList aria-label="Runs">
      <GroupedListItem href="/runs/1" data-testid="lead-first">
        {#snippet lead()}45 min left{/snippet}
        {#snippet title()}Nightly backup{/snippet}
        {#snippet subtitle()}Running{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/runs/2">
        {#snippet lead()}9:30{/snippet}
        {#snippet title()}Index rebuild{/snippet}
        {#snippet subtitle()}Scheduled{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/runs/3" data-testid="lead-trailing">
        {#snippet lead()}9:30{/snippet}
        {#snippet title()}Weekly digest of everything that happened{/snippet}
        {#snippet subtitle()}Scheduled for every Friday morning at nine thirty{/snippet}
        {#snippet trailing()}A longer trailing value{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="undivided-timed" class="width-350">
    <GroupedList aria-label="Open now, no lines" divided={false}>
      <GroupedListItem href="/place/0" timeWindow="2–8 pm" timeCaption="2 h 45 min left">
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet subtitle()}$3 PBR and $5 shot-and-a-beer{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/1" timeWindow="3–6 pm" timeCaption="45 min left">
        {#snippet title()}Larimer Lantern{/snippet}
        {#snippet subtitle()}$8 classics and $6 house wine<br />Half-price snacks until 6{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/2" timeWindow="3–6 pm" timeCaption="45 min left">
        {#snippet title()}Corner Pocket{/snippet}
        {#snippet subtitle()}$4 drafts and $8 wings{/snippet}
        {#snippet trailing()}1.6 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/3" timeWindow="4–7 pm" timeCaption="1 h 45 min left">
        {#snippet title()}Two Dogs Taproom{/snippet}
        {#snippet subtitle()}$2 off all drafts{/snippet}
        {#snippet trailing()}0.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/4" timeWindow="4–7 pm" timeCaption="1 h 45 min left">
        {#snippet title()}Brass Owl{/snippet}
        {#snippet subtitle()}$9 wine flights<br />$6 spritzes on the patio{/snippet}
        {#snippet trailing()}1.8 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/place/5" timeWindow="4–6 pm" timeCaption="45 min left">
        {#snippet title()}The Rooftop{/snippet}
        {#snippet subtitle()}$6 frozen drinks{/snippet}
        {#snippet trailing()}0.1 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div data-testid="undivided-kinds" class="width-350">
    <GroupedList aria-label="Every kind of row, no lines" divided={false} onItemAdd={() => {}}>
      <GroupedListItem href="/runs/1">
        {#snippet lead()}45 min left{/snippet}
        {#snippet title()}Nightly backup{/snippet}
        {#snippet subtitle()}Running{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/runs/2">
        {#snippet leading()}<span aria-hidden="true">#</span>{/snippet}
        {#snippet title()}Index rebuild{/snippet}
      </GroupedListItem>
      <GroupedListItem actions={[{ label: 'Review', href: '/review' }]} suggested>
        {#snippet title()}Corner Pocket{/snippet}
        {#snippet trailing()}1.6 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem>
        {#snippet title()}Ada changed the due date{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
  <div data-testid="rtl-list" class="width-350" dir="rtl">
    <GroupedList aria-label="Runs, right to left">
      <GroupedListItem href="/runs/1" data-testid="rtl-first" timeWindow="3–6 pm">
        {#snippet title()}Nightly backup{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/runs/2">
        {#snippet title()}Index rebuild{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="label-list" class="width-350">
    <GroupedList aria-label="Checked long ago">
      <GroupedListItem
        href="/place/sunken-ship"
        timeWindow="2–8 pm"
        staleAge="11 wk"
        staleLabel="Last checked 11 weeks ago. Hours may have changed."
        data-testid="labelled"
      >
        {#snippet title()}Sunken Ship{/snippet}
        {#snippet trailing()}1.3 mi{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/runs/4" staleAge="3 d" data-testid="labelled-untimed">
        {#snippet title()}Index rebuild{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>

  <div data-testid="plain-list" class="width-350">
    <GroupedList aria-label="Recent events">
      <GroupedListItem href="/events/1" data-testid="plain-first">
        {#snippet title()}Workflow started{/snippet}
        {#snippet subtitle()}09:30:12{/snippet}
        {#snippet trailing()}10:42 AM{/snippet}
      </GroupedListItem>
      <GroupedListItem href="/events/2">
        {#snippet title()}Activity scheduled{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
</div>

<style>
  .example-frame {
    display: grid;
    gap: var(--cinder-space-6);
  }

  .width-280 {
    inline-size: calc(var(--cinder-space-4) * 17.5);
  }

  .width-350 {
    inline-size: calc(var(--cinder-space-4) * 21.875);
  }

  .width-358 {
    inline-size: calc(var(--cinder-space-4) * 22.375);
  }

  .width-720 {
    inline-size: calc(var(--cinder-space-4) * 45);
  }

  .sample-photo {
    display: block;
    inline-size: 100%;
    block-size: 100%;
    background: var(--cinder-accent-solid);
  }
</style>
