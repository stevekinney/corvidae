# ListDetail

A list on one side, the open item on the other, with a draggable divider between them. Built from `ResizablePanels`, `DataList` and `SelectableRow`, it adds a list header, keyboard selection, the open item kept in the URL, a remembered divider width, and a layout that shows one pane at a time when the component is narrow.

Use it to browse a collection where choosing a record shows it beside the list: chats, runs, memories. Choose `ResizablePanels` alone when you need the layout without a list, and `StackedListItem` when every record has its own page and the list only navigates there.

## Usage

```svelte
<script lang="ts">
  import { Button, Dropdown, ListDetail, SearchField, SelectableRow } from '@lostgradient/cinder';

  type Chat = { id: string; title: string; summary: string };

  const chats: Chat[] = [
    {
      id: 'onboarding',
      title: 'Customer onboarding',
      summary: 'Walk through the first-run checklist.',
    },
    { id: 'billing', title: 'Billing question', summary: 'Why the March invoice doubled.' },
    { id: 'release', title: 'Release notes', summary: 'Draft the notes for the next release.' },
  ];

  let filter = $state('');
  const visible = $derived(
    chats.filter((chat) => chat.title.toLowerCase().includes(filter.trim().toLowerCase())),
  );
  let renamed = $state('');
</script>

<div class="chats">
  <ListDetail
    items={visible}
    key={(chat) => chat.id}
    label="Chats"
    selectionParameter="chat"
    storageKey="cinder-list-detail-example"
  >
    {#snippet header()}
      <div class="chats-title-row">
        <h2 class="chats-title">Chats <span class="chats-count">{visible.length}</span></h2>
        <Button size="sm" variant="primary">New chat</Button>
      </div>
      <SearchField aria-label="Filter chats" placeholder="Filter chats" bind:value={filter} />
    {/snippet}
    {#snippet list(chat, row)}
      <SelectableRow selected={row.selected} selectedState="current" onclick={row.open}>
        {#snippet title()}{chat.title}{/snippet}
        {#snippet description()}{chat.summary}{/snippet}
        {#snippet trailingActions()}
          <Dropdown id={`chat-actions-${chat.id}`}>
            <Dropdown.Trigger aria-label={`Actions for ${chat.title}`} caretVisible={false}>
              <span aria-hidden="true">⋯</span>
            </Dropdown.Trigger>
            <Dropdown.Menu>
              <Dropdown.Item onclick={() => (renamed = chat.title)}>Rename</Dropdown.Item>
              <Dropdown.Item variant="danger">Delete</Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown>
        {/snippet}
      </SelectableRow>
    {/snippet}
    {#snippet listEmpty()}No chats match the filter.{/snippet}
    {#snippet detail(chat)}
      <article class="chats-detail">
        <h3>{chat.title}</h3>
        <p>{chat.summary}</p>
        {#if renamed === chat.title}<p>Rename requested.</p>{/if}
      </article>
    {/snippet}
  </ListDetail>
</div>

<style>
  .chats {
    block-size: 24rem;
    border: 1px solid var(--cinder-border-muted);
    border-radius: var(--cinder-radius-md);
    overflow: hidden;
  }

  .chats-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-3);
  }

  .chats-title {
    margin: 0;
    font-size: var(--cinder-text-base);
  }

  .chats-count {
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-normal);
  }

  .chats-detail {
    padding: var(--cinder-space-4);
  }
</style>
```

`items`, `key`, `label`, `list` and `detail` are required. ListDetail owns the iteration, so it wraps each row in the `<li>` that `DataList` needs; your `list` snippet renders the row itself, usually a `SelectableRow` with `selected={row.selected}`, `selectedState="current"` and `onclick={row.open}`. Activating a `SelectableRow` primary action opens its item even without `onclick`, and `row.open` opens it from any other control.

## Header

The `header` snippet sits above the rows. Put the title and the create action on their own row and the filter below at full width, so the action never reads as the filter's submit button. The count, search and filter are whatever you render there.

## Keyboard

`J` moves the keyboard cursor to the next row and `K` to the previous one, moving focus with it. `Enter` opens the row the cursor is on. The cursor is separate from the open item: moving it never changes the detail. `J` and `K` are ignored while focus is in a text field, a menu, a listbox, a combobox or a dialog, and while Control, Meta or Alt is held.

`LIST_DETAIL_SHORTCUTS` describes these keys, each with its `keys` and a `label`, so an application can list them in its own shortcut map without handling them. The list region's `aria-keyshortcuts` is built from the same list.

```ts
import { LIST_DETAIL_SHORTCUTS } from '@lostgradient/cinder';

const labels: string[] = LIST_DETAIL_SHORTCUTS.map((shortcut) => shortcut.label);
```

## Selection in the URL

The open item's key is kept in the `selected` search parameter (`selectionParameter`; pass `null` to keep it out of the URL). On mount, an empty `selectedKey` is filled from the URL, so a reload or a shared link lands on the same item. The URL is updated with `history.replaceState`, so selecting does not add history entries, and other search parameters are kept. Pass `selectionLocation` with `read` and `write` to route differently or to test. An explicit `selectedKey` wins over the URL and is written to it. A key that names no row shows the empty detail when the layout is split, and the list when it is stacked.

`selectedKey` is bindable, and `onSelectedKeyChange` reports each change.

## Divider width

Pass `storageKey` and the divider width is remembered under that key in `localStorage` (or in `storage`, any object with `getItem` and `setItem`). The key is yours, so two lists on a page do not share a width. A storage that is missing or throws is ignored, and the list pane starts at `defaultListWidth`. Resizing the container does not rewrite the stored width, only moving the divider does. The list pane stops growing at 560 pixels; a list that is a table, which needs wider columns, raises that with `maximumListWidth`.

## Hiding the list

Set `listCollapsible` and, while the panes sit side by side, the toggle is a handle on the divider: inside the list pane, against the divider and centred on its length, with its own icon (a double chevron, never an application sidebar's panel icon). The pane itself is never padded for it, so its header, search and heading bands keep their whole width. Instead, while the handle is drawn beside the list (at any list width), the root carries `data-cinder-handle-inset` and the rows' region names a private property, `--_cinder-list-detail-handle-inset`,, how far a row's text keeps from its end; `StackedListItem`, `SelectableRow` and `GroupedListItem` rows and `DataList` group headings read it, so the time or chevron at the end of a row is never under the handle and the headings' trailing labels end on the same edge. It is set only while the handle is drawn: with a mouse, while the list, the divider or the handle is hovered or the handle has focus, and with a finger always; otherwise the rows keep their whole width. With the panes stacked, nothing is set. It shows while the list, the divider or the handle is hovered and whenever it has focus, so it is always reachable by keyboard; a touch screen, which cannot hover, always shows it. It is never in the header, so the header keeps its full width for its title, actions, search and filter, and the title starts on the search field's edge. The toggle is drawn with or without an open item. The tooltip opens at the toggle's inline end. Pressing it hides the list pane: the detail takes the whole width, and a narrow rail at the start edge holds the toggle, so the way back is always on screen. No rail is drawn while the list shows. The hidden list is not drawn, so nothing in it takes focus, and focus stays on the toggle as it flips. Hiding the list with nothing open shows the detail's empty state, with the way back on the rail. `listCollapsed` is bindable, and with `storageKey` the choice is remembered under `<storageKey>:list-collapsed`, beside the divider width; a remembered choice wins on mount. `collapseListLabel` and `expandListLabel` name the toggle in each state ("Hide chats", "Show chats"). Below `pushBelow`, where one pane shows at a time, there is nothing to hide and no toggle.

```svelte
<script lang="ts">
  import { ListDetail, SelectableRow } from '@lostgradient/cinder';

  const items = [
    { id: 'onboarding', title: 'Customer onboarding' },
    { id: 'billing', title: 'Billing question' },
  ];
</script>

<ListDetail
  {items}
  key={(chat) => chat.id}
  label="Chats"
  storageKey="chats"
  listCollapsible
  collapseListLabel="Hide chats"
  expandListLabel="Show chats"
>
  {#snippet header()}
    <div class="title-row">
      <h2>Chats</h2>
    </div>
  {/snippet}
  {#snippet list(chat, row)}
    <SelectableRow selected={row.selected} selectedState="current" onclick={row.open}>
      {#snippet title()}{chat.title}{/snippet}
    </SelectableRow>
  {/snippet}
  {#snippet detail(chat)}
    <h2>{chat.title}</h2>
  {/snippet}
</ListDetail>
```

## Narrow layout

When the component is narrower than `pushBelow` (600 pixels by default, so a tablet shows both panes and a phone shows one), it shows one pane at a time: the list, then the detail with a Back button. The pane then follows the page instead of scrolling inside a box of its own. The width is the component's own, not the viewport's, so a ListDetail in a narrow column stacks inside a wide window. Back clears the selection and returns focus to the row that was open. A width that has not been measured yet counts as wide.

A list that is a table can need more than the room beside a detail pane. Set `stackBelow` (0 by default, which never stacks) and between `pushBelow` and that width both panes still show, one above the other, the detail under the list with a rule between them, and the layout flows with the page.

## Grouped lists

Pass `groupBy` to put consecutive rows under a header band, such as a source or a day. Each group is a nested list named by its header, and the filter and its count stay in the `header` above, so the list scrolls in its own column under them.

## A table in the list slot

Pass `listBody` instead of `list` when the list is a table. It receives the items, the open key and an `open` function, and replaces the rows; `groupBy` and `listEmpty` are then yours to draw. A `DataTable` fits it directly: give it `getRowId` equal to the list's `key`, `openRowId={body.selectedKey}` and `onRowOpen` calling `body.open`, and the open row stays highlighted beside the detail while the table scrolls. Rows carry `data-cinder-row-id`, so `J`, `K` and `Enter` work on them as they do on list rows.

## A link after the list

Pass `listFooter` for a link to a related list that has no place among the rows, such as the archived chats. It is drawn at the end of the list pane, after the rows or after `listEmpty`, and outside `items`: it is not a row, so an empty list still draws its empty state above it, it is not selectable, and J and K never land on it. Tab reaches it and Enter activates it like any link. It is not drawn while `loading`.

```svelte
{#snippet listFooter()}<a href="/chats?view=archived">Archived chats</a>{/snippet}
```

## Loading

Set `loading` while the records load. Nothing shows for the first 300 milliseconds, so a fast load never flickers; after that the list pane shows five placeholder rows, the detail pane shows a placeholder block (both with no border of their own, since the panes are the frame), and `loadingLabel` ("Loading memories") is announced politely. The header stays live. After ten seconds the placeholder adds its own "still loading" line; pass `onLoadingCancel` to give that line a Cancel button for a read the person can give up on (without it the line has no button). A page that loads a list it will then show passes `items={[]}` with `loading`, so the placeholder sits in the same panes, at the same list width, as the loaded page.

## The detail pane

The detail pane has its own inset (`--cinder-space-4`). A detail view that bleeds to the edge sets `--cinder-list-detail-detail-padding: 0` on the root or an ancestor. The divider between the panes is a quiet 1px rule that shows its grip only on hover or focus.

## Row actions

Row actions stay visible. A `SelectableRow` never hides its trailing actions until hover, so give each row a `⋯` menu trigger, as the example does, when there are more actions than fit.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `backLabel` | `string` | no | `"Back"` | Label of the Back button shown above the detail below `pushBelow`. |
| `backVisible` | `boolean` | no | `true` | Whether the Back button shows above the detail below `pushBelow`. A host whose own chrome already carries the way back to the list (a top bar's back link) turns it off, so the screen has one Back and not two. Back is also how a person returns to the list by keyboard, so the host's way back must be a link or a button, and opening an item focuses the detail region when there is no Back button to focus. |
| `class` | `string` | no | — | Additional class merged onto the `.cinder-list-detail` root element. |
| `collapseListLabel` | `string` | no | `"Hide list"` | Accessible name and tooltip of the toggle while the list shows: what pressing it does. |
| `compactActions` | `boolean` | no | `true` | Draws the header's buttons at the compact size, so an action never makes its title's row taller. Set it to false when the header's buttons share a row with a search field instead of a title, so each keeps its own size and `touchFace`, as `PageHeader`'s option of the same name does. |
| `defaultListWidth` | `number` | no | `280` | Width in pixels of the list pane before the divider is moved. |
| `detailLabel` | `string` | no | `"Details"` | Accessible name of the detail region. |
| `emptyDescription` | `string` | no | `"Choose an item from the list to see it here."` | Description of the default empty detail, used when `empty` is omitted. |
| `emptyTitle` | `string` | no | `"Nothing selected"` | Title of the default empty detail, used when `empty` is omitted. |
| `expandListLabel` | `string` | no | `"Show list"` | Accessible name and tooltip of the toggle while the list is hidden. |
| `flushDetail` | `boolean` | no | `false` | Removes the detail pane's inner padding, for a detail view that lays out its own header, body and footer edge to edge (an open chat, a table, a code frame). In the stacked layout the open detail also fills the height the component is given, so what it docks at its bottom edge, such as a composer, sits at the bottom of the screen instead of after its content. |
| `flushList` | `boolean` | no | `false` | Removes the list pane's inline padding, for a list that sits flush with its containing page. The header also takes a tighter block step, the panels draw no side hairline, and below the push breakpoint the Back button's arrow starts on the pane's edge. |
| `label` | `string` | yes | — | Accessible name of the list region, for example "Chats". |
| `listCollapsed` | `boolean` | no | `false` | Whether the list pane is hidden, with `listCollapsible`. Bindable. With `storageKey`, the choice is remembered beside the divider width, and a remembered choice wins on mount. |
| `listCollapsible` | `boolean` | no | `false` | Offers a toggle that hides the list pane while the panes sit side by side or one above the other, so the detail takes the whole width. The toggle is one control: while the list shows, a handle on the divider inside the list pane, shown on hover and focus (always on a touch screen) and always reachable by keyboard, never in the header beside its title or its actions; once the list is hidden, the top of a narrow rail that holds its place, so the way back is always on screen. It stays mounted, so it keeps focus as it flips. It is drawn with or without an open item; hidden with nothing open, the detail shows its empty state. Below `pushBelow`, where one pane shows at a time, there is nothing to hide. |
| `loading` | `boolean` | no | `false` | Shows a placeholder in place of the rows and the open item while the records load: five list rows in the list pane and a block in the detail pane. Nothing shows for the first 300 milliseconds, so a fast load never flickers, and a slow one adds a "still loading" line after ten seconds. |
| `loadingLabel` | `string` | no | `"Loading"` | What the loading region announces, politely, once the placeholder appears: "Loading memories". |
| `loadingRows` | `number` | no | `5` | How many placeholder rows the list pane shows while `loading`, for a list whose design draws fewer or more than five: a short inbox draws three. |
| `maximumListWidth` | `number` | no | `560` | Widest width in pixels the divider can give the list pane, and the most a remembered or default width can be. Raise it for a list that is a table, whose columns need more than a list of rows. |
| `notFoundDescription` | `string` | no | `"This item is not in the list. It may have been removed."` | Description of the default not-found detail, used when `notFound` is omitted. |
| `notFoundTitle` | `string` | no | `"Not found"` | Title of the default not-found detail, used when `notFound` is omitted. |
| `openFirst` | `boolean` | no | `false` | Opens the first item drawn when none is open and the panes sit side by side, so the detail beside the list is never empty: the first row on screen, after the host's filter, search and sort, which for a table that sorts its own rows is not always `items[0]`. An item named by the URL, or by `selectedKey`, wins, and one that names nothing in the list shows `notFound` rather than the first item. When the open item leaves the list (a filter hides it), the new first item opens (see `reopenFirst`), and when the list empties the selection is cleared. Nothing opens while the component shows one pane at a time or one above the other (below `pushBelow` or `stackBelow`): there the list is where it starts. An item it opens is reported to `onSelectedKeyChange` as `automatic`, and focus stays where it was. |
| `pushBelow` | `number` | no | `600` | Width in pixels of the component below which it shows one pane at a time: the list, then the detail with a Back button. It is measured on the component, not the viewport. |
| `reopenFirst` | `boolean` | no | `true` | With `openFirst`, whether the new first item opens when the open one, which the list showed, leaves it. Turn it off for a host that says in the open item's place that it left (a review the agent moved on from) and offers the way on itself; `notFound` is drawn there instead. |
| `selectedKey` | `string` \| `null` | no | `null` | Key of the open item, or `null` when none is open. Bindable. When it is `null` on mount, the item named by the URL's search parameter opens. |
| `selectionParameter` | `string` \| `null` | no | `"selected"` | Name of the search parameter that holds the open item's key. Pass `null` to keep the selection out of the URL. |
| `squareFrame` | `boolean` | no | `false` | Squares the frame's corners and changes nothing else: the padding, the header and the hairlines stay as they are. For a list-with-detail that fills its page edge to edge but keeps the default list inset (a flush list also drops that inset). |
| `stackBelow` | `number` | no | `0` | Width in pixels of the component below which, down to `pushBelow`, the two panes are shown one above the other, the detail under the list, instead of side by side. The default `0` never stacks them: the panes sit side by side until `pushBelow` and show one at a time under it. |
| `storageKey` | `string` | no | — | Storage key under which the divider width is remembered. Omit to not remember it. The key is the caller's, so two ListDetails on one page do not share a width. |
| `detail` | `(opaque)` | yes | — | Detail renderer for the open item. Not expressible in JSON Schema; see the component types for the signature. |
| `empty` | `(opaque)` | no | — | Rendered in the detail pane while no item is open, whether or not rows are listed. When omitted, a default message asks for a choice while rows are listed, and the detail stays blank while `items` is empty: there is nothing to choose. A snippet that asks for a choice should check its own list the same way. Not expressible in JSON Schema; see the component types for the signature. |
| `groupBy` | `(opaque)` | no | — | Groups consecutive items under a header band, such as a source or a day. Passed to the list's `DataList`, so a group is a nested list named by its header. Not expressible in JSON Schema; see the component types for the signature. |
| `header` | `(opaque)` | no | — | List header, above the rows: the title, the count, the create action, the search and the filter. Put the title and the create action on their own row and the filter below at full width, so the action never reads as the filter's submit button. The toggle that hides the list (`listCollapsible`) is not part of it: ListDetail draws it as a handle on the divider, so the header keeps its whole width. Not expressible in JSON Schema; see the component types for the signature. |
| `items` | `(opaque)` | yes | — | The records to list. Each is passed to `list` and, when selected, to `detail`. Not expressible in JSON Schema; see the component types for the signature. |
| `key` | `(opaque)` | yes | — | Key extractor. The key identifies an item in the keyboard cursor, the selection, and the URL. Not expressible in JSON Schema; see the component types for the signature. |
| `list` | `(opaque)` | no | — | Row renderer, called once per item inside an `<li>` that ListDetail provides. Render a `SelectableRow` with `selected={row.selected}` and `selectedState="current"`; activating its primary action opens the item. Omit it when `listBody` draws the rows. Not expressible in JSON Schema; see the component types for the signature. |
| `listBody` | `(opaque)` | no | — | Draws the whole list pane body itself, in place of the `<li>` rows, for a list that is a table. Give each row a `data-cinder-row-id` equal to its `key` (a `DataTable` does) so the J and K cursor finds it, and call `open` when a row is chosen. `list`, `groupBy` and `listEmpty` are ignored while it is set. Not expressible in JSON Schema; see the component types for the signature. |
| `listEmpty` | `(opaque)` | no | — | Rendered in the list when `items` is empty. Not expressible in JSON Schema; see the component types for the signature. |
| `listFooter` | `(opaque)` | no | — | Drawn at the end of the list pane, after the rows or after `listEmpty`, and outside `items`: it is not a row, so it never stops `listEmpty` from drawing, is not selectable, and J and K never land on it. Use it for a link to a related list that has no place among the rows, such as the archived or quarantined ones. It is not drawn while the list is loading. Not expressible in JSON Schema; see the component types for the signature. |
| `notFound` | `(opaque)` | no | — | With `openFirst`, drawn in the detail pane when the open key names nothing in the list: a link to an item that was removed, or one the list never had. It receives the key. A default message (`notFoundTitle`, `notFoundDescription`) is shown when omitted. Not expressible in JSON Schema; see the component types for the signature. |
| `onLoadingCancel` | `(opaque)` | no | — | Adds a Cancel button to the loading placeholder's "still loading" line, for a read the person can give up on. It is called when the button is pressed; the host decides what giving up means (stop the read, show a "canceled" state). Without it the line has no button. Not expressible in JSON Schema; see the component types for the signature. |
| `onSelectedKeyChange` | `(opaque)` | no | — | Called with the new key when an item opens, and with `null` when the selection is cleared. The second argument says whether ListDetail chose it (`openFirst`) rather than the person, so a host that navigates on a change replaces the history entry for it instead of adding one. Not expressible in JSON Schema; see the component types for the signature. |
| `selectionLocation` | `(opaque)` | no | — | Where the selection is read and written. Defaults to the address bar. Not expressible in JSON Schema; see the component types for the signature. |
| `storage` | `(opaque)` | no | — | Where the divider width is remembered. Defaults to `localStorage`. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
