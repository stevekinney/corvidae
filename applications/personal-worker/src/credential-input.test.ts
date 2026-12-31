import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { InputFailure } from '@lostgradient/terminal-prompt';

import { createCredentialInput, startDeadline } from './credential-input.ts';

const idle = () => new AbortController().signal;

async function reasonOf(promise: Promise<string>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof InputFailure ? error.reason : 'another error';
  }
}

/** The terminal parts a protected read never uses. */
const terminalParts = {
  terminal: Object.assign(new EventEmitter(), {
    isTTY: false,
    setRawMode: () => undefined,
    resume: () => undefined,
    pause: () => undefined,
  }),
  signalSource: new EventEmitter(),
  write: () => undefined,
  openTyped: () => () => undefined,
};

describe('a terminal read', () => {
  test('refuses a line longer than any code or answer', async () => {
    const terminal = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: () => undefined,
      resume: () => undefined,
      pause: () => undefined,
    });
    const input = createCredentialInput({
      ...terminalParts,
      terminal,
      write: (text) => {
        if (text === 'Code: ')
          queueMicrotask(() => terminal.emit('data', Buffer.from(`${'x'.repeat(4097)}\r`)));
      },
      open: () => new Blob([]).stream(),
    });
    expect(input.isTerminal).toBe(true);
    expect(await reasonOf(input.readTerminal('Code: ', false, idle()))).toBe('too_long');
  });
});

describe('a protected read', () => {
  const reading = (text: string, isTerminalDescriptor: (descriptor: number) => boolean) =>
    createCredentialInput({
      ...terminalParts,
      open: () => new Blob([text]).stream(),
      isTerminalDescriptor,
    });
  const noTerminal = () => false;

  test('takes the first line', async () => {
    expect(await reading('code\nrest\n', noTerminal).readProtected('stdin', idle())).toBe('code');
    expect(await reading('code', noTerminal).readProtected(3, idle())).toBe('code');
  });

  test('refuses a terminal, which would show what is typed', async () => {
    const asked: number[] = [];
    const input = reading('code', (descriptor) => {
      asked.push(descriptor);
      return true;
    });
    expect(await reasonOf(input.readProtected('stdin', idle()))).toBe('unreadable');
    expect(await reasonOf(input.readProtected(4, idle()))).toBe('unreadable');
    expect(asked).toEqual([0, 4]);
  });

  test('stops at the deadline and at an absurdly long line', async () => {
    const never = createCredentialInput({
      ...terminalParts,
      open: () => new ReadableStream<Uint8Array>(),
      isTerminalDescriptor: noTerminal,
    });
    const abort = new AbortController();
    const waiting = never.readProtected('stdin', abort.signal);
    abort.abort();
    expect(await reasonOf(waiting)).toBe('timed_out');
    expect(await reasonOf(never.readProtected('stdin', AbortSignal.abort()))).toBe('timed_out');
    const long = reading('x'.repeat(5000), noTerminal);
    expect(await reasonOf(long.readProtected('stdin', idle()))).toBe('too_long');
  });

  test('says only that an unreadable descriptor could not be read', async () => {
    const broken = createCredentialInput({
      ...terminalParts,
      open: () => {
        throw new Error('EBADF /private/path');
      },
      isTerminalDescriptor: noTerminal,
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
