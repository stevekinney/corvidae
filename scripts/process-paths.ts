/**
 * Which processes are using a directory, read from the kernel without an external binary.
 *
 * Chef and the agent tooling refuse to delete a worktree or scratch directory while a process
 * works in it or holds a file inside it. They used to ask `lsof`, which some hosts (a minimal
 * Ubuntu image) do not install. This module answers the same two questions with platform
 * primitives:
 *
 * - Linux: `/proc/<pid>/cwd`, and with `heldPaths` also `/proc/<pid>/root`, `exe`, every
 *   `fd/*` link and the file-backed lines of `maps`.
 * - macOS: `libproc` through `bun:ffi`: `proc_listallpids`, `proc_pidinfo` with
 *   `PROC_PIDVNODEPATHINFO` for the working and root directories, and with `heldPaths` also
 *   `proc_pidpath`, `PROC_PIDLISTFDS` with `proc_pidfdinfo(PROC_PIDFDVNODEPATHINFO)` for open
 *   vnodes and a `PROC_PIDREGIONPATHINFO` walk for mapped files.
 *
 * Those are the entries `lsof +D` reported (`cwd`, `rtd`, `txt`, open descriptors and mapped
 * files), so a check built on this sees what it saw before. A process that cannot be read (it
 * exited mid-listing, or it belongs to another user) is skipped, as `lsof` skipped it. When the
 * listing as a whole cannot be trusted (an unsupported platform, no `/proc`, `libproc` will not
 * load, or the listing does not show this very process working where it works) it throws
 * `ProcessPathsUnavailable`, and every caller treats that as "cannot tell", never as "nothing".
 *
 * Every path is as the kernel resolves it (`/private/tmp` on macOS, never `/tmp`), so compare it
 * against a `realpathSync` of the directory.
 */

import { dlopen, FFIType } from 'bun:ffi';
import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

/** One process and the paths it uses. */
export interface ProcessPaths {
  readonly pid: number;
  /** Its parent's pid; 0 when unknown. */
  readonly parent: number;
  /** The kernel's short command name (at most 15 or 16 characters), as `lsof`'s `c` field. */
  readonly command: string;
  /** `undefined` when it could not be read. */
  readonly workingDirectory: string | undefined;
  /**
   * Every other path it holds: root directory, executable, open files and mapped files. Empty
   * unless the listing was read with `heldPaths`.
   */
  readonly heldPaths: readonly string[];
}

export interface ReadProcessPathsOptions {
  /** Read open, mapped and executable paths too, not only working directories. Slower. */
  readonly heldPaths?: boolean;
}

/** A reader the callers take as a dependency, so their unit tests never scan the real host. */
export type ProcessPathsReader = (options?: ReadProcessPathsOptions) => ProcessPaths[];

/** The listing could not be read or trusted, so an empty answer would be a guess. */
export class ProcessPathsUnavailable extends Error {
  override readonly name = 'ProcessPathsUnavailable';
}

/** Whether `path` is `root` or inside it; a sibling sharing the prefix (`/w/a-10`) is not. */
export function isInsideDirectory(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The processes whose working directory is `root` or inside it. `root` must be resolved. */
export function workingInside(root: string, listing: readonly ProcessPaths[]): ProcessPaths[] {
  return listing.filter(
    (item) => item.workingDirectory !== undefined && isInsideDirectory(item.workingDirectory, root),
  );
}

/**
 * The processes whose working directory or any held path is `root` or inside it. `root` must be
 * resolved, and the listing read with `heldPaths`.
 */
export function usingInside(root: string, listing: readonly ProcessPaths[]): ProcessPaths[] {
  return listing.filter(
    (item) =>
      (item.workingDirectory !== undefined && isInsideDirectory(item.workingDirectory, root)) ||
      item.heldPaths.some((path) => isInsideDirectory(path, root)),
  );
}

export interface ProcessPathsHost {
  readonly platform: NodeJS.Platform;
  /** The `/proc` mount on Linux. */
  readonly procRoot: string;
  /** The process that must appear in the listing, working in `ownWorkingDirectory`. */
  readonly ownPid: number;
  readonly ownWorkingDirectory: string;
}

function currentHost(): ProcessPathsHost {
  return {
    platform: process.platform,
    procRoot: '/proc',
    ownPid: process.pid,
    ownWorkingDirectory: realpathSync(process.cwd()),
  };
}

/**
 * Every readable process with its working directory, and with `heldPaths` every other path it
 * holds. Throws `ProcessPathsUnavailable` when the answer cannot be trusted.
 */
export function readProcessPaths(
  options: ReadProcessPathsOptions = {},
  host: ProcessPathsHost = currentHost(),
): ProcessPaths[] {
  const heldPaths = options.heldPaths === true;
  let listing: ProcessPaths[];
  if (host.platform === 'linux') listing = readLinux(host.procRoot, heldPaths);
  else if (host.platform === 'darwin') listing = readDarwin(heldPaths);
  else
    throw new ProcessPathsUnavailable(
      `cannot list process paths on ${host.platform}: only Linux and macOS are supported`,
    );
  // The listing must see this process where it works: a wrong structure layout, an unreadable
  // `/proc` or a sandbox that hides processes shows up here instead of as "nothing is there".
  const own = listing.find((item) => item.pid === host.ownPid);
  if (own?.workingDirectory !== host.ownWorkingDirectory)
    throw new ProcessPathsUnavailable(
      `the process listing does not show this process (${host.ownPid}) working in ${host.ownWorkingDirectory}${own === undefined ? '' : ` (it shows ${own.workingDirectory ?? 'no working directory'})`}`,
    );
  return listing;
}

function readLink(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The file paths in a `/proc/<pid>/maps` listing, without the ` (deleted)` mark. */
export function parseMappedPaths(maps: string): string[] {
  const paths = new Set<string>();
  for (const line of maps.split('\n')) {
    const match = /^\S+\s+\S+\s+\S+\s+\S+\s+\d+\s+(\/.*)$/u.exec(line);
    if (match?.[1] !== undefined) paths.add(match[1].replace(/ \(deleted\)$/u, ''));
  }
  return [...paths];
}

/** The parent pid in a `/proc/<pid>/stat` line, whose command may hold spaces and parentheses. */
export function parseStatParent(stat: string): number {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const parent = Number(fields[1]);
  return Number.isInteger(parent) ? parent : 0;
}

function readLinux(procRoot: string, heldPaths: boolean): ProcessPaths[] {
  let names: string[];
  try {
    names = readdirSync(procRoot);
  } catch (error) {
    throw new ProcessPathsUnavailable(
      `cannot read ${procRoot}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const listing: ProcessPaths[] = [];
  for (const name of names) {
    if (!/^\d+$/u.test(name)) continue;
    const directory = join(procRoot, name);
    const workingDirectory = readLink(join(directory, 'cwd'));
    const held: string[] = [];
    if (heldPaths) {
      for (const link of ['root', 'exe']) {
        const target = readLink(join(directory, link));
        if (target !== undefined) held.push(target);
      }
      let descriptors: string[] = [];
      try {
        descriptors = readdirSync(join(directory, 'fd'));
      } catch {
        // Another user's process, or one that has exited.
      }
      for (const descriptor of descriptors) {
        const target = readLink(join(directory, 'fd', descriptor));
        // Sockets, pipes and anonymous inodes read as `socket:[…]`; only paths matter here.
        if (target?.startsWith('/') === true) held.push(target.replace(/ \(deleted\)$/u, ''));
      }
      held.push(...parseMappedPaths(readText(join(directory, 'maps')) ?? ''));
    }
    // A process with nothing readable is another user's, or gone: skipped, as `lsof` skipped it.
    if (workingDirectory === undefined && held.length === 0) continue;
    listing.push({
      pid: Number(name),
      parent: parseStatParent(readText(join(directory, 'stat')) ?? ''),
      command: (readText(join(directory, 'comm')) ?? '').trim(),
      workingDirectory,
      heldPaths: [...new Set(held)],
    });
  }
  return listing;
}

// The macOS layouts below were checked against `sys/proc_info.h` and `libproc.h` in the macOS SDK
// (`offsetof` and `sizeof` printed by a C program compiled against it) on arm64; x86_64 has the
// same layout because none of these structures holds a pointer or a `long`.
const PROC_PIDLISTFDS = 1;
const PROC_PIDREGIONPATHINFO = 8;
const PROC_PIDVNODEPATHINFO = 9;
const PROC_PIDT_SHORTBSDINFO = 13;
const PROC_PIDFDVNODEPATHINFO = 2;
const PROX_FDTYPE_VNODE = 1;
/** `struct proc_bsdshortinfo`: `pbsi_ppid` at 4, `pbsi_comm[MAXCOMLEN]` at 16. */
const SHORT_BSD_INFO_SIZE = 64;
const SHORT_BSD_PARENT_OFFSET = 4;
const SHORT_BSD_COMMAND_OFFSET = 16;
const MAXCOMLEN = 16;
/** `struct vnode_info_path` is 1176 bytes, its `vip_path[MAXPATHLEN]` at 152. */
const VNODE_INFO_PATH_SIZE = 1176;
const VNODE_PATH_OFFSET = 152;
const MAXPATHLEN = 1024;
/** `struct proc_vnodepathinfo`: `pvi_cdir` then `pvi_rdir`, each a `vnode_info_path`. */
const VNODE_PATH_INFO_SIZE = 2 * VNODE_INFO_PATH_SIZE;
/** `struct proc_fdinfo`: `int32_t proc_fd`, `uint32_t proc_fdtype`. */
const FD_INFO_SIZE = 8;
/** `struct vnode_fdinfowithpath` is 1200 bytes, its path at 24 + 152. */
const FD_VNODE_PATH_INFO_SIZE = 1200;
const FD_VNODE_PATH_OFFSET = 24 + VNODE_PATH_OFFSET;
/**
 * `struct proc_regionwithpathinfo` is 1272 bytes: `pri_address` at 80, `pri_size` at 88, and the
 * `vnode_info_path` at 96, so its path at 248.
 */
const REGION_PATH_INFO_SIZE = 1272;
const REGION_ADDRESS_OFFSET = 80;
const REGION_SIZE_OFFSET = 88;
const REGION_PATH_OFFSET = 96 + VNODE_PATH_OFFSET;
const PROC_PIDPATHINFO_MAXSIZE = 4 * MAXPATHLEN;

interface LibProc {
  proc_listallpids(buffer: Int32Array, bytes: number): number;
  proc_pidinfo(
    pid: number,
    flavor: number,
    argument: bigint,
    buffer: Uint8Array | null,
    bytes: number,
  ): number;
  proc_pidfdinfo(
    pid: number,
    fd: number,
    flavor: number,
    buffer: Uint8Array,
    bytes: number,
  ): number;
  proc_pidpath(pid: number, buffer: Uint8Array, bytes: number): number;
}

let libProc: LibProc | undefined;

/** `libproc`, opened on first use so the module imports on Linux. */
function loadLibProc(): LibProc {
  if (libProc !== undefined) return libProc;
  try {
    const { symbols } = dlopen('/usr/lib/libproc.dylib', {
      proc_listallpids: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      proc_pidinfo: {
        args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
      proc_pidfdinfo: {
        args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.i32],
        returns: FFIType.i32,
      },
      proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    });
    libProc = symbols;
    return libProc;
  } catch (error) {
    throw new ProcessPathsUnavailable(
      `cannot load libproc: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const decoder = new TextDecoder();

/** The NUL-terminated string of at most `length` bytes at `offset`. */
function cString(buffer: Uint8Array, offset: number, length: number): string {
  const bytes = buffer.subarray(offset, offset + length);
  const end = bytes.indexOf(0);
  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
}

function listAllPids(library: LibProc): Int32Array {
  // `proc_listallpids` returns how many pids it wrote; a full buffer may have been cut short.
  for (let capacity = 4096; capacity <= 1 << 22; capacity *= 4) {
    const pids = new Int32Array(capacity);
    const count = library.proc_listallpids(pids, pids.byteLength);
    if (count <= 0) throw new ProcessPathsUnavailable('proc_listallpids listed no processes');
    if (count < capacity) return pids.subarray(0, count);
  }
  throw new ProcessPathsUnavailable('proc_listallpids listed more processes than it can hold');
}

function darwinDescriptors(library: LibProc, pid: number): Int32Array | undefined {
  // Asked without a buffer, `PROC_PIDLISTFDS` returns a padded size; with one, the bytes written.
  let bytes = library.proc_pidinfo(pid, PROC_PIDLISTFDS, 0n, null, 0);
  for (let attempt = 0; attempt < 4 && bytes > 0; attempt += 1) {
    const buffer = new Uint8Array(bytes + 32 * FD_INFO_SIZE);
    const written = library.proc_pidinfo(pid, PROC_PIDLISTFDS, 0n, buffer, buffer.byteLength);
    if (written <= 0) return undefined;
    if (written < buffer.byteLength) {
      const view = new DataView(buffer.buffer, 0, written);
      const vnodes: number[] = [];
      for (let offset = 0; offset + FD_INFO_SIZE <= written; offset += FD_INFO_SIZE)
        if (view.getUint32(offset + 4, true) === PROX_FDTYPE_VNODE)
          vnodes.push(view.getInt32(offset, true));
      return Int32Array.from(vnodes);
    }
    bytes = buffer.byteLength * 2;
  }
  return undefined;
}

function darwinHeldPaths(library: LibProc, pid: number, rootDirectory: string): string[] {
  const held = new Set<string>();
  if (rootDirectory !== '') held.add(rootDirectory);
  const executable = new Uint8Array(PROC_PIDPATHINFO_MAXSIZE);
  if (library.proc_pidpath(pid, executable, executable.byteLength) > 0)
    held.add(cString(executable, 0, executable.byteLength));
  const fdInfo = new Uint8Array(FD_VNODE_PATH_INFO_SIZE);
  for (const fd of darwinDescriptors(library, pid) ?? []) {
    if (library.proc_pidfdinfo(pid, fd, PROC_PIDFDVNODEPATHINFO, fdInfo, fdInfo.byteLength) <= 0)
      continue;
    const path = cString(fdInfo, FD_VNODE_PATH_OFFSET, MAXPATHLEN);
    if (path !== '') held.add(path);
  }
  // Each call returns the region at or after `address`; a region without a vnode has no path.
  const region = new Uint8Array(REGION_PATH_INFO_SIZE);
  const regionView = new DataView(region.buffer);
  let address = 0n;
  for (let count = 0; count < 1_000_000; count += 1) {
    if (library.proc_pidinfo(pid, PROC_PIDREGIONPATHINFO, address, region, region.byteLength) <= 0)
      break;
    const path = cString(region, REGION_PATH_OFFSET, MAXPATHLEN);
    if (path !== '') held.add(path);
    const start = regionView.getBigUint64(REGION_ADDRESS_OFFSET, true);
    const size = regionView.getBigUint64(REGION_SIZE_OFFSET, true);
    const next = start + size;
    if (size === 0n || next <= address) break;
    address = next;
  }
  return [...held];
}

function readDarwin(heldPaths: boolean): ProcessPaths[] {
  const library = loadLibProc();
  const bsd = new Uint8Array(SHORT_BSD_INFO_SIZE);
  const bsdView = new DataView(bsd.buffer);
  const vnodes = new Uint8Array(VNODE_PATH_INFO_SIZE);
  const listing: ProcessPaths[] = [];
  for (const pid of listAllPids(library)) {
    if (pid <= 0) continue;
    if (library.proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0n, bsd, bsd.byteLength) <= 0) continue;
    // Another user's process answers `PROC_PIDVNODEPATHINFO` with 0: skipped, as `lsof` skipped it.
    if (library.proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0n, vnodes, vnodes.byteLength) <= 0)
      continue;
    const workingDirectory = cString(vnodes, VNODE_PATH_OFFSET, MAXPATHLEN);
    const rootDirectory = cString(vnodes, VNODE_INFO_PATH_SIZE + VNODE_PATH_OFFSET, MAXPATHLEN);
    listing.push({
      pid,
      parent: bsdView.getUint32(SHORT_BSD_PARENT_OFFSET, true),
      command: cString(bsd, SHORT_BSD_COMMAND_OFFSET, MAXCOMLEN),
      workingDirectory: workingDirectory === '' ? undefined : workingDirectory,
      heldPaths: heldPaths ? darwinHeldPaths(library, pid, rootDirectory) : [],
    });
  }
  return listing;
}
