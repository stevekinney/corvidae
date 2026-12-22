import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { createCredentialInput, InputFailure, startDeadline } from './credential-input.ts';

/** A terminal that records each change of raw mode and everything written to it. */
function fakeTerminal(isTTY = true) {
  const events = new EventEmitter();
  const signalSource = new EventEmitter();
  const modes: boolean[] = [];
  let screen = '';
  const terminal = Object.assign(events, {
    isTTY,
    setRawMode: (raw: boolean) => modes.push(raw),
    resume: () => undefined,
    pause: () => undefined,
  });
  const source = (text: string) => new Blob([text]).stream();
  const input = createCredentialInput({
    terminal,
    signalSource,
    write: (text) => {
      // Raw mode must already be on when anything, the prompt included, appears.
      if (screen === '') expect(modes).toEqual([true]);
      screen += text;
    },
    open: () => source(''),
    isTerminalDescriptor: () => false,
  });
  return {
    input,
    events,
    signalSource,
    modes,
    screen: () => screen,
    type: (text: string) => events.emit('data', Buffer.from(text)),
    listeners: () =>
      events.listenerCount('data') + events.listenerCount('end') + signalSource.eventNames().length,
  };
}

const idle = () => new AbortController().signal;

async function reasonOf(promise: Promise<string>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof InputFailure ? error.reason : 'another error';
  }
}

describe('a terminal read', () => {
  test('returns the line without showing it, and restores the terminal', async () => {
    const terminal = fakeTerminal();
    const reading = terminal.input.readTerminal('Code: ', false, idle());
    terminal.type('secretx\u007f\r');
    expect(await reading).toBe('secret');
    expect(terminal.screen()).toBe('Code: \n');
    expect(terminal.modes).toEqual([true, false]);
    expect(terminal.listeners()).toBe(0);
  });

  test('echoes when asked to, and ignores control characters', async () => {
    const terminal = fakeTerminal();
    const reading = terminal.input.readTerminal('Yes? ', true, idle());
    terminal.type('ye\u001bs\n');
    expect(await reading).toBe('yes');
    expect(terminal.screen()).toBe('Yes? yes\n');
  });

  test.each([
    ['Ctrl-C', (terminal: ReturnType<typeof fakeTerminal>) => terminal.type('se\u0003cret\r')],
    ['Ctrl-D', (terminal) => terminal.type('\u0004')],
    ['the end of input', (terminal) => terminal.events.emit('end')],
    ['SIGINT', (terminal) => terminal.signalSource.emit('SIGINT')],
    ['SIGTERM', (terminal) => terminal.signalSource.emit('SIGTERM')],
    ['SIGHUP', (terminal) => terminal.signalSource.emit('SIGHUP')],
  ])('restores the terminal after %s', async (_name, interrupt) => {
    const terminal = fakeTerminal();
    const reading = terminal.input.readTerminal('Code: ', false, idle());
    interrupt(terminal);
    // Restored at once, so an unhandled signal fails here rather than at the hang guard.
    expect(terminal.modes).toEqual([true, false]);
    expect(await reasonOf(reading)).toBe('interrupted');
    expect(terminal.listeners()).toBe(0);
  });

  test('restores the terminal at the deadline, even one already passed', async () => {
    const passed = fakeTerminal();
    const abort = new AbortController();
    const reading = passed.input.readTerminal('Code: ', false, abort.signal);
    abort.abort();
    expect(await reasonOf(reading)).toBe('timed_out');
    expect(passed.modes).toEqual([true, false]);

    const already = fakeTerminal();
    const late = already.input.readTerminal('Code: ', false, AbortSignal.abort());
    expect(already.modes).toEqual([true, false]);
    expect(await reasonOf(late)).toBe('timed_out');
  });

  test('stops at an absurdly long line', async () => {
    const terminal = fakeTerminal();
    const reading = terminal.input.readTerminal('Code: ', false, idle());
    terminal.type('x'.repeat(5000));
    expect(terminal.modes).toEqual([true, false]);
    expect(await reasonOf(reading)).toBe('too_long');
  });
});

describe('a protected read', () => {
  const reading = (text: string, isTerminalDescriptor = () => false) =>
    createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      open: () => new Blob([text]).stream(),
      isTerminalDescriptor,
    });

  test('takes the first line', async () => {
    expect(await reading('code\nrest\n').readProtected('stdin', idle())).toBe('code');
    expect(await reading('code').readProtected(3, idle())).toBe('code');
  });

  test('refuses a terminal, which would show what is typed', async () => {
    const asked: number[] = [];
    const input = reading('code', ((descriptor: number) => {
      asked.push(descriptor);
      return true;
    }) as () => boolean);
    expect(await reasonOf(input.readProtected('stdin', idle()))).toBe('unreadable');
    expect(await reasonOf(input.readProtected(4, idle()))).toBe('unreadable');
    expect(asked).toEqual([0, 4]);
  });

  test('stops at the deadline and at an absurdly long line', async () => {
    const never = createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      open: () => new ReadableStream<Uint8Array>(),
      isTerminalDescriptor: () => false,
    });
    const abort = new AbortController();
    const waiting = never.readProtected('stdin', abort.signal);
    abort.abort();
    expect(await reasonOf(waiting)).toBe('timed_out');
    expect(await reasonOf(never.readProtected('stdin', AbortSignal.abort()))).toBe('timed_out');
    const long = reading('x'.repeat(5000));
    expect(await reasonOf(long.readProtected('stdin', idle()))).toBe('too_long');
  });

  test('says only that an unreadable descriptor could not be read', async () => {
    const broken = createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      open: () => {
        throw new Error('EBADF /private/path');
      },
      isTerminalDescriptor: () => false,
    });
    expect(await reasonOf(broken.readProtected(9, idle()))).toBe('unreadable');
  });
});

describe('a deadline', () => {
  test('cancelled, never aborts', () => {
    const deadline = startDeadline(60_000);
    deadline.cancel();
    expect(deadline.signal.aborted).toBe(false);
  });
});
