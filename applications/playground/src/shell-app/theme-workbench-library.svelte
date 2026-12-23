<script lang="ts">
  /*
   * The theme menu: its trigger names the open theme, and the menu holds everything done to a
   * whole theme. It lists the themes saved in this browser (choosing one opens it), the ready-made
   * ones (choosing one makes it a theme of yours and opens it, so nothing you made changes), New,
   * Rename and Duplicate (UX audit C7: New theme and Duplicate share one dialog that names the
   * theme and says what it starts from: Cinder's default, a copy of this theme, or a starting
   * look; the list of themes shows even when there is one), then the two whole-theme resets (one color mode, or every change; both
   * can be undone), then Trash and Move to Trash. Rename keeps its dialog open with the error on
   * the field when the name is taken; Move to Trash names the theme; Trash restores a theme or
   * deletes it permanently behind a confirmation that names what is lost.
   */
  import { Button, ConfirmDialog, Dropdown, Input, Modal, RadioGroup } from '@lostgradient/cinder';

  import CopyPlus from '@lucide/svelte/icons/copy-plus';
  import Moon from '@lucide/svelte/icons/moon';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Sun from '@lucide/svelte/icons/sun';
  // Not a second bin beside Move to Trash's: this one is where themes are restored from.
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import Trash2 from '@lucide/svelte/icons/trash-2';

  import { deleteIcon, restoreIcon } from './theme-action-icons.svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { authoredText, readDtcgColor } from './theme-color-model.ts';
  import type { ThemeEnvelope } from './theme-draft-types.ts';
  import { trashedThemes } from './theme-library.ts';
  import { literalValueOf } from './theme-token-edit.ts';
  import { uniqueThemeName } from './theme-names.ts';
  import {
    STARTING_LOOKS,
    startingLookById,
    startingLookState,
    type StartingLook,
  } from './theme-starting-looks.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { controller: ThemeBuilderController; workbench: ThemeWorkbenchState };
  let { controller, workbench }: Props = $props();

  type NameDialog = { mode: 'create' | 'rename'; id: string | null } | null;
  let nameDialog = $state<NameDialog>(null);
  let nameText = $state('');
  let nameError = $state<string | undefined>(undefined);
  /** What a new theme starts from: Cinder's default, a copy of the open theme, or a look id. */
  let start = $state('default');
  let deleting = $state<string | null>(null);
  let trashOpen = $state(false);
  let permanent = $state<string | null>(null);
  /** The whole-theme reset waiting for its confirmation: one color mode, or every change. */
  let resetting = $state<
    { kind: 'theme' } | { kind: 'color-mode'; colorMode: 'light' | 'dark' } | null
  >(null);
  let notice = $state('');

  const activeId = $derived(controller.library.activeId);
  const name = $derived(controller.draft?.envelope.name ?? workbench.themeName);
  /** A theme's own brand and page colors, for the same swatch the ready-made ones carry. */
  function swatchColor(envelope: ThemeEnvelope, path: string): string {
    const color = readDtcgColor(
      literalValueOf(envelope, { colorMode: 'light', motion: 'default' }, path),
    );
    return color === null ? 'transparent' : authoredText(color);
  }
  const themes = $derived(
    controller.activeThemes.map((entry) => ({
      id: entry.draft.envelope.id,
      name: entry.draft.envelope.name,
      color: swatchColor(entry.draft.envelope, 'accent.solid'),
      page: swatchColor(entry.draft.envelope, 'surface.canvas'),
    })),
  );
  /** The ready-made themes not already among yours: one you opened is listed there instead. */
  const readyMade = $derived(
    STARTING_LOOKS.filter((look) => !themes.some((theme) => theme.name === look.name)),
  );
  const trash = $derived(trashedThemes(controller.library));
  const mode = $derived(workbench.context.colorMode);
  const nameOf = (id: string | null): string =>
    id === null ? '' : (controller.library.entries[id]?.draft.envelope.name ?? '');

  function openName(next: 'create' | 'rename', from = 'default'): void {
    nameDialog = { mode: next, id: activeId };
    nameText = next === 'rename' ? name : from === 'copy' ? `${name} copy` : '';
    nameError = undefined;
    start = from;
  }

  /**
   * Commit a starting look as the first edit of the theme made for it; a problem comes back as
   * text. The menu stays usable while that theme is made, so by now another one may be open: the
   * look is dropped then, never applied over it.
   */
  async function applyLook(lookId: string, id: string): Promise<string | null> {
    const look = startingLookById(lookId);
    const draft = controller.draft;
    if (look === undefined || draft === null) return null;
    const dropped = `${look.name} was not applied, because you moved on before it was ready.`;
    if (draft.envelope.id !== id) return dropped;
    const { revision } = draft;
    const isCurrent = (): boolean =>
      controller.draft?.envelope.id === id && controller.draft.revision === revision;
    const result = await startingLookState({
      look,
      envelope: draft.envelope,
      evaluator: controller.themeEvaluator,
      revision,
      isCurrent,
    }).catch((thrown: unknown) => ({
      ok: false as const,
      message: thrown instanceof Error ? thrown.message : String(thrown),
    }));
    // Another edit or theme switch while the colors were fitted wins; the look is dropped.
    if (!isCurrent()) return dropped;
    if (!result.ok) return result.message;
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Start from ${look.name}`,
      edit: { kind: 'replace', state: result.state },
      isCurrent,
    });
    if (!outcome.ok) return outcome.message;
    controller.noteAction(`Started from ${look.name}.`);
    return null;
  }

  /** A ready-made theme opens as a new theme of the person's own. */
  async function openLook(look: StartingLook): Promise<void> {
    notice = '';
    const names = Object.values(controller.library.entries).map(
      (entry) => entry.draft.envelope.name,
    );
    const created = await controller.createTheme(uniqueThemeName(look.name, names));
    notice = created.ok ? ((await applyLook(look.id, created.id)) ?? '') : created.message;
  }

  async function createFrom(): Promise<void> {
    if (start === 'copy') {
      if (activeId === null) return;
      const copied = await controller.duplicateTheme(activeId);
      if (!copied.ok) {
        nameError = copied.message;
        return;
      }
      const renamed = controller.renameTheme(copied.id, nameText);
      // The copy exists; a name problem is fixed by renaming it, never by copying again.
      if (renamed.ok) nameDialog = null;
      else {
        nameDialog = { mode: 'rename', id: copied.id };
        nameError = renamed.message;
      }
      return;
    }
    const created = await controller.createTheme(nameText);
    if (!created.ok) {
      nameError = created.message;
      return;
    }
    nameDialog = null;
    if (start !== 'default') notice = (await applyLook(start, created.id)) ?? '';
  }

  async function submitName(): Promise<void> {
    if (nameDialog === null) return;
    if (nameDialog.mode === 'create') {
      await createFrom();
      return;
    }
    const result =
      nameDialog.id === null
        ? { ok: false as const, message: 'That theme no longer exists.' }
        : controller.renameTheme(nameDialog.id, nameText);
    if (result.ok) nameDialog = null;
    else nameError = result.message;
  }

  async function confirmDelete(): Promise<void> {
    const id = deleting;
    deleting = null;
    if (id !== null) await controller.deleteTheme(id);
  }

  async function confirmPermanent(): Promise<void> {
    const id = permanent;
    permanent = null;
    if (id !== null) {
      const result = await controller.permanentlyDeleteTheme(id);
      notice = result.ok ? '' : result.message;
    }
  }
</script>

<div class="library" data-testid="theme-library">
  <Dropdown id="theme-builder-theme-menu">
    <Dropdown.Trigger variant="secondary" size="sm" aria-label={`Theme: ${name}`}>
      <span class="theme-name" data-testid="theme-name">{name}</span>
    </Dropdown.Trigger>
    <Dropdown.Menu>
      {#if themes.length > 0}
        <Dropdown.Label>Your themes</Dropdown.Label>
        {#each themes as theme (theme.id)}
          <Dropdown.Item
            itemRole="menuitemradio"
            checked={theme.id === activeId}
            onclick={() => void controller.switchTheme(theme.id)}
          >
            <span
              class="look-swatch"
              style:--_look-color={theme.color}
              style:--_look-page={theme.page}
              aria-hidden="true"
            ></span>
            {theme.name}
          </Dropdown.Item>
        {/each}
        <Dropdown.Separator />
      {/if}
      {#if readyMade.length > 0}
        <Dropdown.Label>Ready-made themes</Dropdown.Label>
        {#each readyMade as look (look.id)}
          <Dropdown.Item inset onclick={() => void openLook(look)} data-look={look.id}>
            <span
              class="look-swatch"
              style:--_look-color={look.color}
              style:--_look-page={look.surfaces?.light.canvas ?? 'white'}
              aria-hidden="true"
            ></span>
            {look.name}
          </Dropdown.Item>
        {/each}
        <Dropdown.Separator />
      {/if}
      <Dropdown.Item inset onclick={() => openName('create')}>
        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        New theme…
      </Dropdown.Item>
      <Dropdown.Item inset onclick={() => openName('rename')}>
        <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
        Rename…
      </Dropdown.Item>
      <Dropdown.Item inset onclick={() => openName('create', 'copy')}>
        <CopyPlus size={16} strokeWidth={1.75} aria-hidden="true" />
        Duplicate…
      </Dropdown.Item>
      <Dropdown.Separator />
      <Dropdown.Item inset onclick={() => (resetting = { kind: 'color-mode', colorMode: mode })}>
        {#if mode === 'light'}
          <Sun size={16} strokeWidth={1.75} aria-hidden="true" />
        {:else}
          <Moon size={16} strokeWidth={1.75} aria-hidden="true" />
        {/if}
        Reset {mode} mode…
      </Dropdown.Item>
      <Dropdown.Item inset onclick={() => (resetting = { kind: 'theme' })}>
        <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
        Reset theme…
      </Dropdown.Item>
      <Dropdown.Separator />
      {#if trash.length > 0}
        <Dropdown.Item inset onclick={() => (trashOpen = true)}>
          <ArchiveRestore size={16} strokeWidth={1.75} aria-hidden="true" />
          Trash ({trash.length})
        </Dropdown.Item>
      {/if}
      <Dropdown.Item inset variant="danger" onclick={() => (deleting = activeId)}>
        <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
        Move to Trash…
      </Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>
  {#if notice !== ''}
    <p class="library__error" role="alert">{notice}</p>
  {/if}
</div>

<Modal
  open={nameDialog !== null}
  title={nameDialog?.mode === 'rename' ? 'Rename theme' : 'New theme'}
  onDismiss={() => (nameDialog = null)}
>
  <form
    id="theme-name-form"
    class="name-form"
    onsubmit={(event) => {
      event.preventDefault();
      void submitName();
    }}
  >
    <Input
      id="theme-name-input"
      label="Theme name"
      description="Up to 80 characters, and different from your other themes."
      autofocus
      autocomplete="off"
      value={nameText}
      {...nameError === undefined ? {} : { error: nameError }}
      onValueChange={(next) => {
        nameText = next;
        nameError = undefined;
      }}
    />
    {#if nameDialog?.mode === 'create'}
      <RadioGroup name="theme-start" label="Start from" bind:value={start}>
        <RadioGroup.Option
          id="theme-start-default"
          value="default"
          label="Cinder’s default"
          description="Every value as Cinder ships it."
        />
        {#if activeId !== null}
          <RadioGroup.Option
            id="theme-start-copy"
            value="copy"
            label={`A copy of “${name}”`}
            description="Every change you made, in a theme of its own."
          />
        {/if}
        {#each STARTING_LOOKS as look (look.id)}
          <RadioGroup.Option
            id={`theme-start-${look.id}`}
            value={look.id}
            label={look.name}
            description={look.description}
          />
        {/each}
      </RadioGroup>
    {/if}
  </form>
  {#snippet footer()}
    <Button label="Cancel" variant="secondary" onclick={() => (nameDialog = null)} />
    <Button
      label={nameDialog?.mode === 'rename' ? 'Rename' : 'Create'}
      variant="primary"
      type="submit"
      form="theme-name-form"
    />
  {/snippet}
</Modal>

<ConfirmDialog
  open={deleting !== null}
  title={`Move “${nameOf(deleting)}” to Trash?`}
  description="You can restore it from Trash until you delete it permanently."
  confirmLabel="Move to Trash"
  destructive
  onConfirm={() => void confirmDelete()}
  onCancel={() => (deleting = null)}
/>

<Modal open={trashOpen} title="Trash" onDismiss={() => (trashOpen = false)}>
  {#if trash.length === 0}
    <p>Trash is empty.</p>
  {:else}
    <ul class="trash" aria-label="Themes in Trash">
      {#each trash as entry (entry.draft.envelope.id)}
        <li>
          <span class="trash__name">{entry.draft.envelope.name}</span>
          <Button
            label="Restore"
            leadingIcon={restoreIcon}
            variant="primary"
            size="sm"
            aria-label={`Restore ${entry.draft.envelope.name}`}
            onclick={async () => {
              await controller.restoreTheme(entry.draft.envelope.id);
              trashOpen = false;
            }}
          />
          <Button
            label="Delete permanently"
            leadingIcon={deleteIcon}
            variant="ghost-danger"
            size="sm"
            aria-label={`Delete ${entry.draft.envelope.name} permanently`}
            onclick={() => (permanent = entry.draft.envelope.id)}
          />
        </li>
      {/each}
    </ul>
  {/if}
</Modal>

<!-- A whole-theme reset undoes many edits at once from one menu item, beside items that change
     nothing, so it asks first. Undo still brings the values back, and the dialog says so. -->
<ConfirmDialog
  open={resetting !== null}
  title={resetting?.kind === 'color-mode'
    ? `Reset ${resetting.colorMode} mode?`
    : `Reset “${name}”?`}
  description={resetting?.kind === 'color-mode'
    ? `Every value you set for ${resetting.colorMode} mode goes back to Cinder’s. Values shared by both modes stay. Undo brings them back.`
    : `Every value you changed, in light and dark mode, goes back to Cinder’s. Undo brings them back.`}
  confirmLabel={resetting?.kind === 'color-mode'
    ? `Reset ${resetting.colorMode} mode`
    : 'Reset theme'}
  destructive
  onConfirm={() => {
    const scope = resetting;
    resetting = null;
    if (scope !== null)
      void controller.reset(
        scope,
        scope.kind === 'color-mode' ? `Reset ${scope.colorMode} mode` : 'Reset theme',
      );
  }}
  onCancel={() => (resetting = null)}
/>

<ConfirmDialog
  open={permanent !== null}
  title={`Permanently delete “${nameOf(permanent)}”?`}
  description={permanent === null ? '' : controller.permanentDeleteCopy(permanent)}
  confirmLabel="Delete permanently"
  destructive
  onConfirm={() => void confirmPermanent()}
  onCancel={() => (permanent = null)}
/>

<style>
  .library {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  /* The look's brand color on its page color, the size of the icons in the rows below. */
  .look-swatch {
    flex: none;
    inline-size: 1rem;
    block-size: 1rem;
    border: 3px solid var(--_look-page);
    border-radius: var(--cinder-radius-full);
    background: var(--_look-color);
    box-shadow: 0 0 0 1px var(--cinder-border);
  }
  .name-form {
    display: grid;
    gap: 16px;
  }
  .library__error {
    margin: 0;
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
    font-size: var(--cinder-text-sm);
  }
  .trash {
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* One row on a phone: the name gives way, the buttons keep their words. */
  .trash li {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
  }
  .trash__name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trash span {
    flex: 1 1 8rem;
    overflow-wrap: anywhere;
  }
</style>
