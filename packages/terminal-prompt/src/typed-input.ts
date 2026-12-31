/** What has been typed at a terminal and not read, which only the system library can throw away. */
import { dlopen, FFIType } from 'bun:ffi';

/**
 * `TCIFLUSH`, the input that was received and not read, has a number of its own on each system.
 * macOS also looks for a library without a path in the current directory, so its path is given.
 */
const system =
  process.platform === 'darwin'
    ? { library: '/usr/lib/libSystem.B.dylib', unreadInput: 1 }
    : { library: 'libc.so.6', unreadInput: 0 };

/**
 * Loads what throws away the unread input of the terminal open on `descriptor`, including text the
 * kernel has accepted and not yet delivered. Throws where the system library cannot be loaded.
 */
export function openTypedInput(descriptor: number): () => void {
  const { symbols } = dlopen(system.library, {
    tcflush: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  });
  // It fails only for a terminal that has gone, which has nothing left to show.
  return () => void symbols.tcflush(descriptor, system.unreadInput);
}
