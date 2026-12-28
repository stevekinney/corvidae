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

function earlyAnswer(control: Control): EarlyAnswer | undefined {
  if (control instanceof HTMLSelectElement) {
    return control.selectedIndex === servedIndex(control) ? undefined : chosenAgain(control);
  }
  if (control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)) {
    return control.checked === control.defaultChecked ? undefined : checkedAgain(control);
  }
  return control.value === control.defaultValue ? undefined : typedAgain(control);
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
  restoreCursor(): void;
};

/** Reads the answers in the server's form. A form that was never served has none. */
export function readEarlyAnswers(form: Element | null): EarlyAnswers {
  if (form === null) return { enter: () => {}, restoreCursor: () => {} };
  const answers = Array.from(form.querySelectorAll<Control>(CONTROLS), earlyAnswer).filter(
    (answer) => answer !== undefined,
  );
  return {
    enter: () => {
      for (const answer of answers) answer();
    },
    restoreCursor: cursorKeeper(form),
  };
}
