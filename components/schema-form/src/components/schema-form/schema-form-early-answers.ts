/**
 * What a person answered in the server's HTML before the script arrived (COR-3672). It is read
 * before hydration writes the seed over the controls, and entered again once the fields are
 * listening, so each field takes it the way it takes a person's own.
 */

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Enters one answer again. */
type EarlyAnswer = () => void;

const CONTROLS =
  'input:not([type="hidden"], [type="submit"], [type="button"], [type="reset"], [type="file"]), textarea, select';

/** The option a `<select>` shows before anyone touches it. */
function servedIndex(select: HTMLSelectElement): number {
  const marked = Array.from(select.options).findIndex((option) => option.defaultSelected);
  return marked === -1 ? 0 : marked;
}

function announce(control: Control, type: 'input' | 'change'): void {
  control.dispatchEvent(new Event(type, { bubbles: true }));
}

function chosenAgain(select: HTMLSelectElement): EarlyAnswer {
  const chosen = Array.from(select.options, (option) => option.selected);
  return () => {
    chosen.forEach((selected, index) => {
      const option = select.options[index];
      if (option) option.selected = selected;
    });
    announce(select, 'input');
    announce(select, 'change');
  };
}

/** A click, from the other state, so every listener a click reaches hears it. */
function checkedAgain(box: HTMLInputElement): EarlyAnswer {
  const checked = box.checked;
  return () => {
    // An unchosen radio is left to the one that was chosen instead of it.
    if (box.type === 'radio' && !checked) return;
    box.checked = !checked;
    box.click();
    // A switch takes a served answer as its own as it hydrates, so the first press undoes it and
    // is refused; the second lands on the answer and reports it.
    if (box.checked !== checked) box.click();
    box.checked = checked;
  };
}

function typedAgain(control: HTMLInputElement | HTMLTextAreaElement): EarlyAnswer {
  const text = control.value;
  const type = (entry: string): void => {
    control.value = entry;
    announce(control, 'input');
  };
  return () => {
    if (control.getAttribute('role') !== 'spinbutton') {
      type(text);
      announce(control, 'change');
      return;
    }
    // A number field takes the served text as its own value without reporting it, and reports only a
    // change, on leaving. So it is emptied and left, then typed and left again.
    for (const entry of ['', text]) {
      type(entry);
      control.dispatchEvent(new FocusEvent('blur'));
    }
    if (document.activeElement === control) control.dispatchEvent(new FocusEvent('focus'));
  };
}

function isChoice(control: Control): control is HTMLInputElement {
  return control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type);
}

/** What the control holds now. */
function held(control: Control): string {
  if (control instanceof HTMLSelectElement) return String(control.selectedIndex);
  return isChoice(control) ? String(control.checked) : control.value;
}

/** What the server's HTML gave it. */
function served(control: Control): string {
  if (control instanceof HTMLSelectElement) return String(servedIndex(control));
  return isChoice(control) ? String(control.defaultChecked) : control.defaultValue;
}

function answerAgain(control: Control): EarlyAnswer {
  if (control instanceof HTMLSelectElement) return chosenAgain(control);
  return isChoice(control) ? checkedAgain(control) : typedAgain(control);
}

/**
 * Going back or reloading, a browser may write the old answers into the controls after the script
 * has started, and says nothing. Once the page is shown, whatever differs from what the form drew is
 * entered, so that what it shows is what it sends.
 */
function watchRestore(form: Element): void {
  const [navigation] = performance.getEntriesByType('navigation');
  // Narrowed by its property: not every DOM has the entry's class.
  if (navigation === undefined || !('type' in navigation)) return;
  if (navigation.type !== 'back_forward' && navigation.type !== 'reload') return;
  const controls = Array.from(form.querySelectorAll<Control>(CONTROLS));
  const drawn = controls.map(held);
  window.addEventListener(
    'pageshow',
    () => {
      controls.forEach((control, index) => {
        if (control.isConnected && held(control) !== drawn[index]) answerAgain(control)();
      });
    },
    { once: true },
  );
}

/** Puts the cursor back where it is in the field that has focus now. */
function cursorKeeper(form: Element): () => void {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)) {
    return () => {};
  }
  const { selectionStart, selectionEnd, selectionDirection } = focused;
  if (!form.contains(focused) || selectionStart === null || selectionEnd === null) return () => {};
  return () =>
    focused.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
}

export type EarlyAnswers = {
  /** Enters every answer again, for the fields to take. */
  enter(): void;
  /** Run once the fields have drawn what they took. */
  settle(): void;
};

/** Reads the answers in the server's form. A form that was never served has none. */
export function readEarlyAnswers(form: Element | null): EarlyAnswers {
  if (form === null) return { enter: () => {}, settle: () => {} };
  const answers = Array.from(form.querySelectorAll<Control>(CONTROLS))
    .filter((control) => held(control) !== served(control))
    .map(answerAgain);
  const restoreCursor = cursorKeeper(form);
  return {
    enter: () => {
      for (const answer of answers) answer();
    },
    settle: () => {
      restoreCursor();
      watchRestore(form);
    },
  };
}
