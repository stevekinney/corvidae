<!--
  One `timeColumn="widest"` list for every combination of leading, trailing and window, for
  `grouped-list-time-column-sweep.playwright.ts` (COR-3628). The spec sets the lists' width.
  `zoom` doubles the text size.
-->
<script lang="ts">
  import { Button, GroupedList, GroupedListItem, Skeleton } from '@lostgradient/cinder';

  const { zoom = false }: { zoom?: boolean } = $props();

  const LEADING = ['none', 'glyph', 'image'] as const;
  const TRAILING = [
    'none',
    'link',
    'photo',
    'action',
    'photo-action',
    'suggested-action',
    'actions',
  ] as const;
  const WINDOWS = ['short', 'long', 'minimum'] as const;
  // A long name that wraps, short ones with and without a stale age beside the value, one word
  // longer than a narrow row, and a long name made only of short words.
  const NAMES = [
    { suffix: '', text: 'Fern and Fig Neighborhood Kitchen', stale: true },
    { suffix: ' short-name', text: 'Elm Hall', stale: true },
    { suffix: ' short-name fresh', text: 'Elm Hall', stale: false },
    { suffix: ' one-word', text: 'Llanfairpwllgwyngyllgogerychwyrndrobwll', stale: true },
    { suffix: ' short-words', text: 'The Inn at the End of the Old Row', stale: true },
  ] as const;
  const CASES = LEADING.flatMap((leading) =>
    TRAILING.flatMap((trailing) =>
      WINDOWS.flatMap((window) =>
        NAMES.map(({ suffix, text, stale }) => ({
          leading,
          trailing,
          window,
          text,
          stale,
          name: `${leading} ${trailing} ${window}${suffix}`,
        })),
      ),
    ),
  );
</script>

{@html '<style>body { padding: 0; } .sweep { inline-size: 760px; }</style>'}
{#if zoom}{@html '<style>html { font-size: 200%; }</style>'}{/if}

{#snippet square()}<span
    style="display: block; inline-size: 100%; block-size: 100%; background: gray"
  ></span>{/snippet}
{#snippet glyph()}<span
    style="display: block; inline-size: 1.25rem; block-size: 1.25rem; background: gray"
  ></span>{/snippet}
{#snippet image()}<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />{/snippet}
{#snippet save()}<Button size="xs" variant="ghost" label="Save" />{/snippet}

{#each CASES as item (item.name)}
  <div class="sweep" data-testid={item.name}>
    <GroupedList
      aria-label={item.name}
      timeColumn="widest"
      style={item.window === 'minimum'
        ? '--cinder-grouped-list-item-time-column-min-width: 12rem'
        : undefined}
    >
      <GroupedListItem
        {...item.trailing === 'link' ? { href: '#row' } : {}}
        {...item.leading === 'glyph' ? { leading: glyph } : {}}
        {...item.leading === 'image' ? { leading: image, leadingKind: 'media' as const } : {}}
        timeWindow={item.window === 'long' ? '10:30 pm–12:30 am' : '3–6 pm'}
        {...item.window === 'long' ? { timeCaption: 'starts in 4 h 45 min' } : {}}
        {...item.stale ? { staleAge: '11 wk' } : {}}
        {...item.trailing.startsWith('photo') ? { photo: square } : {}}
        {...item.trailing.endsWith('action') ? { action: save } : {}}
        {...item.trailing === 'suggested-action' ? { suggested: true } : {}}
        {...item.trailing === 'actions'
          ? { actions: [{ label: 'Confirm' }, { label: 'Dismiss' }] }
          : {}}
      >
        {#snippet title()}{item.text}{/snippet}
        {#snippet subtitle()}Cans and a pairing all night long{/snippet}
        {#snippet trailing()}0.2 mi{/snippet}
      </GroupedListItem>
    </GroupedList>
  </div>
{/each}

<div class="sweep" data-testid="skeleton">
  <Skeleton variant="grouped" timed timeColumn="widest" rows={1} />
</div>

<div class="one-line" data-testid="one-line" style="inline-size: 240px">
  <GroupedList aria-label="One line" timeColumn="widest">
    <GroupedListItem href="#one" timeWindow="3–6 pm">
      {#snippet title()}Larimer Lantern{/snippet}
    </GroupedListItem>
  </GroupedList>
</div>

<div class="sweep" data-testid="skeleton-leading">
  <Skeleton variant="grouped" timed timeColumn="widest" leading rows={1} />
</div>
<div class="sweep" data-testid="skeleton-action">
  <Skeleton variant="grouped" timed timeColumn="widest" action rows={1} />
</div>
