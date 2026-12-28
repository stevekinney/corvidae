import { expect, test, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

/** Lets the frames a closed dialog waits before looking for a place go by. */
async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let count = 0; count < 4; count += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

test('focus goes to what survives when a delete removes the button that opened the dialog', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByTestId('rows')).toBeFocused();
  // A click asks for no ring.
  await expect(page.getByTestId('rows')).toHaveCSS('outline-style', 'none');
});

test('a delete made from the keyboard rings the list it leaves focus on, inside its edge', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).focus();
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirm delete' });
  await expect(confirm).toBeVisible();
  for (let presses = 0; presses < 4; presses += 1) {
    if (await confirm.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');

  const rows = page.getByTestId('rows');
  await expect(rows).toBeFocused();
  await expect(rows).toHaveCSS('outline-style', 'solid');
  await expect(rows).toHaveCSS('outline-width', '2px');
  await expect(rows).toHaveCSS('outline-offset', '-2px');
});

for (const dialog of ['modal', 'drawer']) {
  // The click focuses the dialog itself, which must not read as focus gone elsewhere. A race in
  // the browser decided it, so one pass says little: repeat this file to probe it.
  test(`a backdrop click leaves focus on the list when the row went while the ${dialog} was open`, async ({
    page,
  }) => {
    await page.goto(`${fixtureRoute('drawer')}&layers=1&dialog=${dialog}`);
    await page.getByRole('button', { name: 'Delete Beta' }).click();
    const asked = page.getByRole('dialog', { name: 'Delete row' });
    await page.getByRole('button', { name: 'Remove row' }).click();
    await expect(page.getByRole('button', { name: 'Delete Beta' })).toHaveCount(0);
    await page.mouse.click(10, 10);
    await expect(asked).toBeHidden();

    await expect(page.getByTestId('rows')).toBeFocused();
  });
}

// Safari focuses no button on a press. Refusing the press's focus stands in for it elsewhere.
for (const dialog of ['modal', 'drawer']) {
  test(`a ${dialog} opened by a button that takes no focus still finds the list`, async ({
    page,
  }) => {
    await page.goto(`${fixtureRoute('drawer')}&layers=1&dialog=${dialog}`);
    const opener = page.getByRole('button', { name: 'Delete Beta' });
    await opener.evaluate((button) =>
      button.addEventListener('mousedown', (event) => event.preventDefault()),
    );
    await opener.click();
    await page.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

    await expect(page.getByTestId('rows')).toBeFocused();
  });
}

test('a row removed by the same press that opens the dialog leaves focus on the list', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Archive Beta' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByTestId('rows')).toBeFocused();
});

test('an opener disabled while the dialog was open hands focus to what is around it', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Disable row' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByRole('listitem').filter({ hasText: 'Beta' })).toBeFocused();
});

test('nested dialogs closing together hand focus to the outer opener’s list', async ({ page }) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Ask again' }).click();
  await page.getByRole('button', { name: 'Remove and close both' }).click();
  await expect(page.getByRole('dialog', { name: 'Sure' })).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByTestId('rows')).toBeFocused();
});

// The list holds the first delete's focus through a temporary tabindex, so it must not be taken
// for the next dialog's opener. Keep in a mounted dialog passes without that too: its `triggerRef`
// survives, and it guards that focus still goes back there.
for (const query of [
  'dialog=modal',
  'dialog=confirm',
  'dialog=drawer',
  'dialog=drawer-nonmodal',
  'dialog=modal&mounted',
  'dialog=confirm&mounted',
  'dialog=drawer&mounted',
]) {
  for (const answer of ['Confirm delete', 'Keep']) {
    test(`a second delete ending in ${answer} keeps focus in the list (${query})`, async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('drawer')}&layers=1&${query}`);
      // As in Safari, where no Delete button takes focus when it is pressed.
      await page.evaluate(() => {
        document.addEventListener('mousedown', (event) => {
          const button = (event.target as Element).closest('button');
          if (button?.textContent?.trim().startsWith('Delete ')) event.preventDefault();
        });
      });
      // A non-modal drawer is a complementary region, not a dialog.
      const role = query === 'dialog=drawer-nonmodal' ? 'complementary' : 'dialog';
      const asked = page.getByRole(role, { name: 'Delete row' });
      const rows = page.getByTestId('rows');
      await page.getByRole('button', { name: 'Delete Beta' }).click();
      await page.getByRole('button', { name: 'Confirm delete' }).click();
      await expect(asked).toBeHidden();
      await expect(rows).toBeFocused();

      const second = page.getByRole('button', { name: 'Delete Gamma' });
      await second.click();
      await asked.getByRole('button', { name: answer }).click();
      await expect(asked).toBeHidden();

      // A kept row hands focus back to its button.
      await expect(answer === 'Keep' ? second : rows).toBeFocused();
    });
  }
}

// A page can name a better place than what was around the opener, once the dialog has closed, and
// only if focus was dropped. Looking for what survives has to come after that.
for (const query of [
  'dialog=modal',
  'dialog=confirm',
  'dialog=drawer',
  'dialog=drawer-nonmodal',
  'dialog=modal&mounted',
  'dialog=confirm&mounted',
  'dialog=drawer&mounted',
]) {
  for (const when of ['tick', 'frame']) {
    test(`a page that names its heading after a ${when} gets focus there (${query})`, async ({
      page,
    }) => {
      await page.goto(`${fixtureRoute('drawer')}&layers=1&${query}&page-focus=${when}`);
      await page.getByRole('button', { name: 'Delete Beta' }).click();
      await page.getByRole('button', { name: 'Confirm delete' }).click();
      await expect(page.getByRole('button', { name: 'Delete Beta' })).toHaveCount(0);

      await expect(page.getByRole('heading', { name: 'Rows' })).toBeFocused();
    });
  }
}

// A router puts focus on the body of a new page on purpose, which is not focus that was lost.
for (const query of [
  'dialog=modal',
  'dialog=confirm',
  'dialog=drawer',
  'dialog=drawer-nonmodal',
  'dialog=modal&mounted',
  'dialog=confirm&mounted',
  'dialog=drawer&mounted',
]) {
  test(`a page that focuses the body as a dialog closes keeps it there (${query})`, async ({
    page,
  }) => {
    await page.goto(`${fixtureRoute('drawer')}&layers=1&${query}&page-focus=body`);
    await page.getByRole('button', { name: 'Delete Beta' }).click();
    await page.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(page.getByRole('button', { name: 'Delete Beta' })).toHaveCount(0);
    const role = query === 'dialog=drawer-nonmodal' ? 'complementary' : 'dialog';
    await expect(page.getByRole(role, { name: 'Delete row' })).toBeHidden();
    await settleFrames(page);

    await expect(page.locator('body')).toBeFocused();
  });
}

test('a later close leaves the body alone once the page has placed focus itself', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1&page-focus=tick`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Confirm delete' }).click();
  const heading = page.getByRole('heading', { name: 'Rows' });
  await expect(heading).toBeFocused();
  // Cinder's own look for a place runs after two frames, and must find the heading there.
  await settleFrames(page);
  await heading.evaluate((element) => element.blur());
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Commands' });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await settleFrames(page);

  await expect(page.locator('body')).toBeFocused();
});

test('a palette opened by its shortcut after a delete hands focus back to the list', async ({
  page,
}) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Delete Beta' }).click();
  await page.getByRole('button', { name: 'Confirm delete' }).click();
  const rows = page.getByTestId('rows');
  await expect(rows).toBeFocused();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Commands' });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  await expect(rows).toBeFocused();
});

// Passes without the fix too: it guards that looking for what survives never takes focus from a
// menu button, which is still in the page.
test('a dialog opened from a menu item hands focus back to the menu button', async ({ page }) => {
  await page.goto(`${fixtureRoute('drawer')}&layers=1`);
  await page.getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: 'Review rows' }).click();
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Delete row' })).toBeHidden();

  await expect(page.getByRole('button', { name: 'Row actions' })).toBeFocused();
});
