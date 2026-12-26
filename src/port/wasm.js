// Runtime of WebAssembly units and modules (tools/blender-port/wasm.py, wasm_module.py): Blender's own code, called
// with C-layout typed arrays. Each unit call copies its arguments into one grow-only scratch block of the module's
// memory and its outputs back out.

import { hardwareThreads, startThreads, threadsAvailable } from './wasm-threads.js';
import { filesBuffer, serveFiles, threadFiles } from './thread-files.js';
import { bootStep } from '../boot-progress.js';

// Files Blender's code writes and reads (a .blend Blender's writer saves), by absolute path: the module's file system,
// in memory. JS puts files in and takes them out. One written or deleted under /user, Blender's user directory, is told
// to onUserFile's function (wm-userdef.js keeps them).
let userFileChanged = () => {};
export const onUserFile = (fn) => { userFileChanged = fn; };
class Files extends Map {
  set(path, data) {
    super.set(path, data);
    if (path.startsWith('/user/')) userFileChanged();
    return this;
  }
  delete(path) {
    const had = super.delete(path);
    if (had && path.startsWith('/user/')) userFileChanged();
    return had;
  }
}
export const files = new Files();
// When each file was last written (ms since 1970), for its stat: the File Browser's Date Modified. Files put in
// without a time, and folders, date from the page's start, when this file system was made.
export const fileTimes = new Map();
const started = Date.now();
const written = (name, data) => (files.set(name, data), fileTimes.set(name, Date.now()));
// Directories made (path_create_directory) that may hold no file yet; any other directory is one that holds files.
const directories = new Set();
// Files read when the module first opens them (Open Image Denoise's weights, render/oidn.js), by their folder's path:
// url(name in it). One is fetched while the page goes on: opening it says EAGAIN until it is there, or fails where it
// could not be fetched, which the next open tries again. A page that waits, by a call of its own or for the thread that
// asks, would never have it: it is read at once then. One opened not to wait (O_NONBLOCK: by a 3D View, which asks all the
// time) never holds up the page, and is not fetched again for a while after it failed. `starting` hears the name of each
// file as it is read, `arrived` that of one opened not to wait.
const remote = new Map(), fetches = new Map();
export const remoteFolder = (folder, url, { starting, arrived } = {}) => remote.set(folder, { url, starting, arrived });
const WAITS_MS = 100, ASKS_MS = 1000, RESTS_MS = 10000, GIVEN_UP_MS = 120000;
// The wall clock: a live render puts the page's on its virtual one (render/clock.js).
const clock = performance.now.bind(performance);
// Whether a thread's call is made, and for how long the page has waited in the module when it makes it: its wait makes
// them again and again in one turn of the event loop (wasm/threads.cc).
let threadCall = false, waited = 0, since = 0, last = -Infinity;
function whileWaiting(serve) {
  const now = clock();
  if (last < 0) queueMicrotask(() => { last = -Infinity; });
  if (now - last > WAITS_MS) since = now;
  last = now;
  waited = now - since;
  try { serve(); } finally { waited = 0; }
}
function openRemote(path, waiting) {
  const at = path.lastIndexOf('/') + 1, folder = remote.get(path.slice(0, at)), name = path.slice(at), now = clock();
  if (!folder) return ENOENT;
  const url = folder.url(name), failed = (error) => console.warn(`${url} could not be read: ${error.message}`);
  let fetch = fetches.get(path);
  if (fetch?.failed) {
    if (now - fetch.failed < (!waiting ? RESTS_MS : fetch.waited ? ASKS_MS : 0)) {
      if (waiting) fetch.waited = false;
      return ENOENT;
    }
    fetch = undefined;
  }
  if (!fetch) folder.starting?.(name);
  if (waiting && (!threadCall || (fetch && Math.min(waited, now - fetch.at) > WAITS_MS))) {
    fetches.delete(path);
    try { files.set(path, readNow(url)); } catch (error) { failed(error); return ENOENT; }
    return ESUCCESS;
  }
  if (!fetch) {
    fetches.set(path, (fetch = { at: now }));
    read(url, AbortSignal.timeout(GIVEN_UP_MS)).then((bytes) => {
      if (fetches.get(path) !== fetch) return;
      fetches.delete(path);
      files.set(path, new Uint8Array(bytes));
      if (fetch.passed) folder.arrived?.(name);
    }).catch((error) => { fetch.failed = clock(); failed(error); });
  }
  fetch[waiting ? 'waited' : 'passed'] = true;
  return EAGAIN;
}
// While Blender's File Browser shows the project's place at the root (windowmanager/wm-place.js), the root lists the
// place's names only, not the module's own folders.
export const shownAtRoot = new Set();
const OWN_FOLDERS = new Set(['tmp', 'user']);

// WASI errno values and file types (wasi_snapshot_preview1).
const ESUCCESS = 0, EAGAIN = 6, EBADF = 8, EEXIST = 20, EINVAL = 28, ENOENT = 44, ENOSYS = 52, ENOTDIR = 54, ENOTEMPTY = 55;
const FILETYPE_DIRECTORY = 3, FILETYPE_REGULAR = 4;
const O_CREAT = 1, O_DIRECTORY = 2, O_EXCL = 4, O_TRUNC = 8, O_NONBLOCK = 4; // The last one a flag of the file's (fdflags).
// The one preopened directory, the root, as fd 3 (after stdin, stdout and stderr).
const ROOT = 3;

// WASI calls the module may import. Output on stdout and stderr (Blender's messages and logs) goes to stderr or the
// console; paths are files in `files` under the root directory, and a directory is one that holds files or was made.
function wasiFor(memory) {
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  const write = (text) => (globalThis.process?.stderr ? process.stderr.write(text) : console.warn(text));
  const view = () => new DataView(memory().buffer);
  const string = (pointer, length) => decoder.decode(new Uint8Array(memory().buffer, pointer, length).slice());
  // A path as WASI gives one, relative to a directory fd (the root's, or one opened), as the file system's absolute path.
  const path = (pointer, length, dir = ROOT) => {
    const name = string(pointer, length);
    const base = dir === ROOT || name.startsWith('/') ? '/' : open.get(dir)?.directory?.replace(/\/?$/, '/') ?? '/';
    // Without `.` segments: libc opens "/" as "." of the root.
    return '/' + (base + name).split('/').filter((part) => part && part !== '.').join('/');
  };
  const paths = function* () { yield* files.keys(); yield* directories; };
  const holds = (name) => paths().some((file) => file.startsWith(name.replace(/\/?$/, '/')));
  const isDirectory = (name) => name === '/' || directories.has(name.replace(/\/$/, '')) || holds(name);
  // Open files and directories by fd: { path, position } or { directory }.
  const open = new Map([[ROOT, { directory: '/' }]]);
  let next = ROOT + 1;
  const iovecs = (iovs, count) => Array.from({ length: count }, (_, i) => [view().getUint32(iovs + i * 8, true), view().getUint32(iovs + i * 8 + 4, true)]);
  // A file's bytes from a position into the iovecs, or from them into the file (which grows), as fd_read and fd_write
  // do at the file's position and fd_pread and fd_pwrite at an offset; writes the count and returns it.
  function readAt(file, iovs, count, position, out) {
    const data = files.get(file.path);
    let total = 0;
    for (const [pointer, length] of iovecs(iovs, count)) {
      const part = data.subarray(position + total, position + total + length);
      new Uint8Array(memory().buffer, pointer, part.length).set(part);
      total += part.length;
    }
    view().setUint32(out, total, true);
    return total;
  }
  const grown = new WeakSet(); // The buffers made here, with room after their file's end.
  function writeAt(file, iovs, count, position, out) {
    const chunks = iovecs(iovs, count).map(([pointer, length]) => new Uint8Array(memory().buffer, pointer, length).slice());
    const total = chunks.reduce((n, c) => n + c.length, 0), end = position + total;
    let data = files.get(file.path);
    if (end > data.length) {
      const roomy = grown.has(data.buffer) && data.buffer.byteLength >= end;
      const whole = new Uint8Array(roomy ? data.buffer : new ArrayBuffer(Math.max(end, data.length * 2)));
      if (!roomy) whole.set(data);
      grown.add(whole.buffer);
      data = whole.subarray(0, end);
    }
    let at = position;
    for (const c of chunks) { data.set(c, at); at += c.length; }
    written(file.path, data);
    view().setUint32(out, total, true);
    return total;
  }
  // A file's or directory's inode, distinct per path, so a path compares with another as the same file only when it is
  // (os.path.samefile).
  const inodes = new Map();
  const inode = (name) => inodes.get(name) ?? inodes.set(name, BigInt(inodes.size + 1)).get(name);
  function filestat(at, name) {
    const v = view(), file = files.get(name);
    for (let i = 0; i < 64; i += 8) v.setBigUint64(at + i, 0n, true);
    v.setBigUint64(at + 8, inode(name.replace(/\/$/, '') || '/'), true);
    v.setUint8(at + 16, file ? FILETYPE_REGULAR : FILETYPE_DIRECTORY);
    v.setBigUint64(at + 24, 1n, true);
    v.setBigUint64(at + 32, BigInt(file?.length ?? 0), true);
    const time = BigInt((file && fileTimes.get(name)) || started) * 1000000n;
    for (const offset of [40, 48, 56]) v.setBigUint64(at + offset, time, true);
  }
  return new Proxy({
    proc_exit: (code) => { throw new Error(`WebAssembly exit ${code}`); },
    fd_prestat_get(fd, at) {
      if (fd !== ROOT) return EBADF;
      view().setUint32(at, 0, true);
      view().setUint32(at + 4, 1, true);
      return ESUCCESS;
    },
    fd_prestat_dir_name(fd, at, length) {
      new Uint8Array(memory().buffer, at, length).set(encoder.encode('/').subarray(0, length));
      return fd === ROOT ? ESUCCESS : EBADF;
    },
    path_open(dir, _lookup, at, length, oflags, _rights, _inheriting, fdflags, fdOut) {
      const name = path(at, length, dir);
      if (oflags & O_DIRECTORY || (!files.has(name) && !(oflags & O_CREAT) && isDirectory(name))) {
        if (!isDirectory(name) && !(oflags & O_CREAT)) return ENOENT;
        open.set(next, { directory: name });
      } else {
        if (files.has(name) && oflags & O_EXCL) return EEXIST;
        const missed = !files.has(name) && !(oflags & O_CREAT) && openRemote(name, !(fdflags & O_NONBLOCK));
        if (missed) return missed;
        if (!files.has(name) || oflags & O_TRUNC) written(name, new Uint8Array(0));
        open.set(next, { path: name, position: 0 });
      }
      view().setUint32(fdOut, next++, true);
      return ESUCCESS;
    },
    fd_close: (fd) => (open.delete(fd) ? ESUCCESS : EBADF),
    // A directory's entries from the cookie on, as dirents (next cookie, inode, name length, type, then the name), the
    // last one cut off where the buffer ends, as WASI's readdir fills it.
    fd_readdir(fd, buf, length, cookie, bufused) {
      const directory = open.get(fd)?.directory;
      if (directory === undefined) return EBADF;
      const prefix = directory.replace(/\/?$/, '/');
      const entries = [...new Map(paths().filter((file) => file.startsWith(prefix)).map((file) => {
        const [name, ...rest] = file.slice(prefix.length).split('/');
        return [name, rest.length || directories.has(file) ? FILETYPE_DIRECTORY : FILETYPE_REGULAR];
      }))].filter(([name]) => prefix !== '/' || !shownAtRoot.size || shownAtRoot.has(name));
      let used = 0;
      for (let i = Number(cookie); i < entries.length && used < length; i++) {
        const [name, type] = entries[i], encoded = encoder.encode(name), record = new Uint8Array(24 + encoded.length), v = new DataView(record.buffer);
        v.setBigUint64(0, BigInt(i + 1), true);
        v.setBigUint64(8, BigInt(i + 1), true);
        v.setUint32(16, encoded.length, true);
        v.setUint8(20, type);
        record.set(encoded, 24);
        const part = record.subarray(0, Math.min(record.length, length - used));
        new Uint8Array(memory().buffer, buf + used, part.length).set(part);
        used += part.length;
      }
      view().setUint32(bufused, used, true);
      return ESUCCESS;
    },
    // Nanoseconds: the realtime clock (0) from the epoch, the others from the page's start (BLI_time_now_seconds).
    clock_time_get(id, _precision, out) {
      const ms = id === 0 ? Date.now() : performance.timeOrigin + performance.now();
      view().setBigUint64(out, BigInt(Math.round(ms * 1e6)), true);
      return ESUCCESS;
    },
    fd_write(fd, iovs, count, nwritten) {
      if (fd === 1 || fd === 2) {
        const chunks = iovecs(iovs, count).map(([pointer, length]) => new Uint8Array(memory().buffer, pointer, length));
        chunks.forEach((c) => write(decoder.decode(c.slice())));
        view().setUint32(nwritten, chunks.reduce((n, c) => n + c.length, 0), true);
        return ESUCCESS;
      }
      const file = open.get(fd);
      if (!file?.path) return EBADF;
      file.position += writeAt(file, iovs, count, file.position, nwritten);
      return ESUCCESS;
    },
    fd_pwrite(fd, iovs, count, offset, nwritten) {
      const file = open.get(fd);
      if (!file?.path) return EBADF;
      writeAt(file, iovs, count, Number(offset), nwritten);
      return ESUCCESS;
    },
    fd_read(fd, iovs, count, nread) {
      const file = open.get(fd);
      if (!file?.path) return fd === 0 ? (view().setUint32(nread, 0, true), ESUCCESS) : EBADF;
      file.position += readAt(file, iovs, count, file.position, nread);
      return ESUCCESS;
    },
    fd_pread(fd, iovs, count, offset, nread) {
      const file = open.get(fd);
      if (!file?.path) return EBADF;
      readAt(file, iovs, count, Number(offset), nread);
      return ESUCCESS;
    },
    fd_seek(fd, offset, whence, at) {
      const file = open.get(fd);
      if (!file?.path) return fd < ROOT ? ESUCCESS : EBADF;
      const base = [0, file.position, files.get(file.path).length][whence];
      if (base === undefined) return EINVAL;
      file.position = Number(BigInt(base) + BigInt(offset));
      view().setBigUint64(at, BigInt(file.position), true);
      return ESUCCESS;
    },
    fd_tell(fd, at) { view().setBigUint64(at, BigInt(open.get(fd)?.position ?? 0), true); return ESUCCESS; },
    fd_fdstat_get(fd, at) {
      const v = view(), file = open.get(fd);
      for (let i = 0; i < 24; i += 8) v.setBigUint64(at + i, 0n, true);
      v.setUint8(at, file?.path ? FILETYPE_REGULAR : file ? FILETYPE_DIRECTORY : 2);
      v.setBigUint64(at + 8, ~0n & 0xffffffffffffffffn, true);
      v.setBigUint64(at + 16, ~0n & 0xffffffffffffffffn, true);
      return ESUCCESS;
    },
    fd_filestat_get(fd, at) {
      const file = open.get(fd);
      if (!file) return EBADF;
      filestat(at, file.path ?? file.directory);
      return ESUCCESS;
    },
    path_filestat_get(dir, _flags, at, length, out) {
      const name = path(at, length, dir);
      if (!files.has(name) && !isDirectory(name)) return ENOENT;
      filestat(out, name);
      return ESUCCESS;
    },
    // utime: the modification time, given (flag 4) or now.
    path_filestat_set_times(dir, _flags, at, length, _accessed, modified, given) {
      const name = path(at, length, dir);
      if (!files.has(name)) return ENOENT;
      if (given & 12) fileTimes.set(name, given & 4 ? Number(modified / 1000000n) : Date.now());
      return ESUCCESS;
    },
    path_rename(dir, from, fromLength, toDir, to, toLength) {
      const source = path(from, fromLength, dir).replace(/\/$/, ''), target = path(to, toLength, toDir).replace(/\/$/, '');
      if (files.has(source)) return files.set(target, files.get(source)), fileTimes.set(target, fileTimes.get(source)), files.delete(source), ESUCCESS;
      if (!isDirectory(source)) return ENOENT;
      // A directory: everything under it moves.
      const moved = (name) => target + name.slice(source.length);
      for (const name of [...files.keys()].filter((name) => name.startsWith(source + '/'))) files.set(moved(name), files.get(name)), files.delete(name);
      for (const name of [...directories].filter((name) => name === source || name.startsWith(source + '/'))) directories.add(moved(name)), directories.delete(name);
      return ESUCCESS;
    },
    path_unlink_file: (dir, at, length) => (files.delete(path(at, length, dir)) ? ESUCCESS : ENOENT),
    path_create_directory(dir, at, length) {
      const name = path(at, length, dir).replace(/\/$/, '');
      if (files.has(name) || isDirectory(name)) return EEXIST;
      directories.add(name);
      if (shownAtRoot.size && name.lastIndexOf('/') === 0 && !OWN_FOLDERS.has(name.slice(1))) shownAtRoot.add(name.slice(1));
      return ESUCCESS;
    },
    path_remove_directory(dir, at, length) {
      const name = path(at, length, dir).replace(/\/$/, '');
      if (!isDirectory(name)) return files.has(name) ? ENOTDIR : ENOENT;
      if (holds(name)) return ENOTEMPTY;
      directories.delete(name);
      return ESUCCESS;
    },
    // No file is a link.
    path_readlink: () => EINVAL,
    fd_filestat_set_size(fd, size) {
      const file = open.get(fd);
      if (!file?.path) return EBADF;
      const sized = new Uint8Array(Number(size));
      sized.set(files.get(file.path).subarray(0, sized.length));
      written(file.path, sized);
      return ESUCCESS;
    },
    clock_res_get: (_id, out) => { view().setBigUint64(out, 1000n, true); return ESUCCESS; },
    // No arguments and no environment variables.
    args_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return ESUCCESS; },
    args_get: () => ESUCCESS,
    environ_sizes_get(count, size) { view().setUint32(count, 0, true); view().setUint32(size, 0, true); return ESUCCESS; },
    environ_get: () => ESUCCESS,
    fd_fdstat_set_flags: (fd) => (open.has(fd) || fd < ROOT ? ESUCCESS : EBADF),
    sched_yield: () => ESUCCESS,
    random_get(at, length) {
      // Through a copy: a shared memory's views are not filled.
      for (let i = 0; i < length; i += 65536) new Uint8Array(memory().buffer, at + i).set(crypto.getRandomValues(new Uint8Array(Math.min(65536, length - i))));
      return ESUCCESS;
    },
    // One thread cannot wait for another: each subscription (a sleep's clock) is answered at once, as elapsed.
    poll_oneoff(subscriptions, events, count, nevents) {
      const v = view();
      for (let i = 0; i < count; i++) {
        const event = events + i * 32;
        for (let b = 0; b < 32; b += 8) v.setBigUint64(event + b, 0n, true);
        v.setBigUint64(event, v.getBigUint64(subscriptions + i * 48, true), true);
        v.setUint8(event + 10, v.getUint8(subscriptions + i * 48 + 8));
      }
      v.setUint32(nevents, count, true);
      return ESUCCESS;
    },
  }, { get: (calls, name) => (calls[name] ? unsigned(calls[name]) : (...args) => { console.error(`WASI ${name} is not implemented`, args); return ENOSYS; }) });
}
// WASI's 32-bit arguments are unsigned, while WebAssembly passes them to JS signed: an address above 2 GiB is negative.
const unsigned = (call) => (...args) => call(...args.map((a) => (typeof a === 'number' ? a >>> 0 : a)));

// What a module's own API files import from JS (IMPORT in region-draw.cc), by name. Any other import is a Blender
// symbol the module still lacks (tools/blender-port/wasm_module.py lists them): reaching one is a gap to port. With
// BLENDER_WASM_MISSING=log (Node), each gap is logged once and returns 0 instead, to list a path's gaps in one run.
// While Blender's window handles an event (lenient), a gap is told and returns 0 too, so the event ends as Blender ends it.
// A realm without RNA's structs in JS (bpy_rna.js) keeps nothing of a type that goes.
export const provided = { bpy_struct_free() {} };
const logMissing = globalThis.process?.env?.BLENDER_WASM_MISSING === 'log', logged = new Set();
let reached = null;
const gap = (name) => {
  if (reached) {
    reached(name);
    return 0;
  }
  if (!logMissing) throw new Error(`Blender's ${name} is not in this WebAssembly module`);
  if (!logged.has(name)) process.stderr.write(`missing: ${name}\n`);
  logged.add(name);
  return 0;
};
// Runs fn with gaps returning 0; onGap(name) gets each as it is reached.
export function lenient(fn, onGap) {
  const outer = reached;
  reached = onGap;
  try {
    return fn();
  } finally {
    reached = outer;
  }
}
export const missing = new Proxy({}, { get: (_, name) => (...args) => (provided[name] ? provided[name](...args) : gap(name)) });

// A module's imported memory (a wasm32-wasi-threads build's, shared): { initial, maximum, shared } from its import
// section, and where it is shared but threads are not available, the bytes made to import it unshared (the module then
// runs on one thread: its atomics work on unshared memory, and the page's thread never waits, wasm/threads.cc).
export function importedMemory(bytes) {
  const data = ArrayBuffer.isView(bytes) ? bytes : new Uint8Array(bytes);
  let at = 8;
  const uleb = () => { let value = 0, shift = 0, byte; do { byte = data[at++]; value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80); return value; };
  const skipName = () => { const length = uleb(); at += length; };
  while (at < data.length) {
    const id = data[at++], size = uleb(), end = at + size;
    if (id !== 2) { at = end; continue; }
    for (let count = uleb(); count--;) {
      skipName(); skipName();
      const kind = data[at++];
      if (kind === 2) {
        const flagsAt = at++, flags = data[flagsAt];
        const limits = { initial: uleb(), maximum: flags & 1 ? uleb() : undefined, shared: !!(flags & 2) && threadsAvailable() };
        data[flagsAt] = limits.shared ? flags : flags & ~2;
        return limits;
      }
      if (kind === 0) uleb();
      else if (kind === 1) { at++; if (data[at++] & 1) uleb(); uleb(); }
      else if (kind === 3) at += 2;
      else { at++; uleb(); }
    }
    return null;
  }
  return null;
}

// Compiled modules by URL with their imported memory (importedMemory), compiled once per realm; a worker is given its
// creator's (provideModule) instead of compiling the bytes again.
const compiled = new Map();
// The module's name on the loading screen.
const moduleName = (url) => (url.pathname.endsWith('/bmesh.wasm') ? 'Blender' : url.pathname.split('/').pop());
const megabytes = (bytes) => (bytes / 1048576).toFixed(0);
// The bytes at `url`, their download shown on the loading screen: of the whole where the response says its size. `signal`
// gives it up.
export async function read(url, signal) {
  if (url.protocol === 'file:') return process.getBuiltinModule('fs/promises').readFile(url);
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(`${url}: ${response.status} ${response.statusText}`);
  const name = moduleName(url), total = response.headers.get('content-encoding') ? 0 : +response.headers.get('content-length');
  const chunks = [], reader = response.body.getReader();
  let received = 0;
  for (let part; !(part = await reader.read()).done;) {
    chunks.push(part.value);
    received += part.value.length;
    if (received >= 1048576) bootStep(`Downloading ${name}, ${megabytes(received)}${total ? ` of ${megabytes(total)}` : ''} MB`, 0.2 + 0.2 * (total ? received / total : 0.5));
  }
  const bytes = new Uint8Array(received);
  chunks.reduce((at, chunk) => (bytes.set(chunk, at), at + chunk.length), 0);
  return bytes.buffer;
}
// The bytes at `url` while the page waits: as text, the one form a page's own request that it waits for may have.
export function readNow(url) {
  if (url.protocol === 'file:') return process.getBuiltinModule('fs').readFileSync(url);
  const request = new XMLHttpRequest();
  request.open('GET', url, false);
  request.overrideMimeType('text/plain; charset=x-user-defined');
  request.send();
  if (request.status !== 200) throw Error(`${url}: ${request.status} ${request.statusText}`);
  return Uint8Array.from(request.responseText, (character) => character.charCodeAt(0));
}
// The app's window compiles and keeps them for every scene window, so a scene run again (a GPU Backend switch) does not
// compile them again.
const app = (() => { try { return top.document && top; } catch { return null; } })();
const kept = app ? (app.bylonderCompiled ??= new Map()) : new Map();
const compileBytes = async (bytes) => { const memory = importedMemory(bytes); return { module: await (app ?? globalThis).WebAssembly.compile(bytes), memory }; };
const compileKept = async (url) => {
  if (kept.has(url.href)) return kept.get(url.href);
  const bytes = await read(url);
  bootStep(`Compiling ${moduleName(url)}`, 0.42);
  return kept.set(url.href, await compileBytes(bytes)).get(url.href);
};
export const compile = (url) => compiled.get(url.href) ?? compiled.set(url.href, compileKept(url)).get(url.href);
export const provideModule = (url, module) => compiled.set(url.href, Promise.resolve(module));

// The imports from JS other than WASI's (env), with what a threaded module imports: its memory and the number of
// threads it runs on (wasm/threads.cc's processor count).
const env = (memory, threads, own = {}) => (memory ? new Proxy({}, { get: (_, name) => ({ memory, hardware_threads: () => threads(), ...own })[name] ?? missing[name] }) : missing);
// A thread's imports (wasm-threads.js): WASI's calls, those on files made by the page's thread (thread-files.js: `files`
// and the thread's slot in it, `notify` to tell the page), thread-spawn, and the thread's own (`own`: loading side modules).
export const threadImports = (memory, threads, spawn, own, { buffer, slot, notify }) => ({ wasi_snapshot_preview1: threadFiles(buffer, slot, wasiFor(() => memory), notify),
  env: env(memory, () => threads, own), wasi: { 'thread-spawn': spawn } });

// A message of the module's, of at most a KB, at `pointer`.
export function messageAt(memory, pointer) {
  const bytes = new Uint8Array(memory.buffer, pointer >>> 0, 1020).slice(), end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
}
function stopped(memory, message) {
  throw Object.assign(new WebAssembly.RuntimeError(`A thread of Blender's stopped: ${messageAt(memory, message)}`), { thread: true });
}
// Throws what stopped a thread of Blender's that trapped, for a loop that polls a job's thread without waiting on it.
export function checkThreads(exports) {
  const at = exports.threads_died_word?.();
  if (at && Atomics.load(new Int32Array(exports.memory.buffer, at >>> 0, 1), 0)) stopped(exports.memory, at + 4);
}

// The module's first thread is the page's: its instance is made first, as the first to instantiate a shared memory's
// module copies its data in and takes the first thread's thread-locals; the other threads' instances follow. When they
// fail to start, the module runs on the page's thread alone, as where threads are not available, and `threadsError` says
// why. `options`: startThreads'.
export async function instantiate(url, threads = hardwareThreads(), options) {
  const { module, memory: limits } = await compile(url);
  let memory = limits && new WebAssembly.Memory(limits), spawn = () => -6, threadsError, workers = 0;
  if (!limits?.shared) threads = 1;
  // A worker per processor for oneTBB, and spares for threads of Blender's own (window-manager jobs, Cycles' session).
  const pool = threads + 4, files = threads > 1 && filesBuffer(pool), wasi = wasiFor(() => memory);
  const serve = () => {
    if (!files) return;
    threadCall = true;
    try { serveFiles(files, wasi); } finally { threadCall = false; }
  };
  // A thread stopped on a trap while the page waited for it (wasm/threads.cc): the page's call into the module throws.
  const died = (message) => stopped(memory, message);
  const imports = { wasi_snapshot_preview1: wasi, env: env(memory, () => threads, { serve_files: () => whileWaiting(serve), threads_died: died }), wasi: { 'thread-spawn': (arg) => spawn(arg) } };
  const instance = await WebAssembly.instantiate(module, imports);
  memory = instance.exports.memory;
  if (threads > 1) {
    try {
      workers = pool;
      bootStep(`Starting ${moduleName(url)} on ${threads} threads`, 0.48);
      spawn = await startThreads(module, memory, workers, { ...options, threads, files, serve, call: (name, text) => provided[name]?.(text) });
    } catch (error) {
      threadsError = `Blender runs on one thread: ${error.message}`;
      console.warn(threadsError);
      threads = 1;
      workers = 0;
    }
  }
  instance.exports._initialize?.();
  instance.exports.blender_init?.();
  // `workers`: the pool's instances of the module, each of which loads a side module too (side-modules.js).
  return Object.assign(new Heap(instance.exports, threads), { threadsError, workers });
}

// Bytes an argument takes in scratch, 8-aligned so every typed array view lines up.
export const size = (array) => (array.byteLength + 7) & ~7;

class Heap {
  constructor(exports, threads = 1) {
    this.exports = exports;
    // The threads the module runs on: the page's and its pool's (wasm-threads.js).
    this.threads = threads;
    this.scratch = 0;
    this.capacity = 0;
    this.top = 0;
    this.buffer = null;
    this.views = new Map();
  }

  // Starts a call needing `bytes` of scratch.
  reserve(bytes) {
    if (bytes > this.capacity) {
      if (this.scratch) this.exports.free(this.scratch);
      this.capacity = Math.max(bytes, this.capacity * 2);
      this.scratch = this.exports.malloc(this.capacity) >>> 0;
    }
    this.top = this.scratch;
  }

  // An input argument: copied in, its pointer returned.
  in(array) {
    const ptr = this.top;
    this.view(array.constructor).set(array, ptr / array.BYTES_PER_ELEMENT);
    this.top += size(array);
    return ptr;
  }

  // An output argument: space only.
  out(array) {
    const ptr = this.top;
    this.top += size(array);
    return ptr;
  }

  copyOut(array, ptr) {
    const start = ptr / array.BYTES_PER_ELEMENT;
    array.set(this.view(array.constructor).subarray(start, start + array.length));
  }

  // Views over the module's memory, made again only when the memory grew (its buffer is then a new one).
  view(Type) {
    const buffer = this.exports.memory.buffer;
    if (buffer !== this.buffer) {
      this.buffer = buffer;
      this.views.clear();
    }
    let view = this.views.get(Type);
    if (!view) this.views.set(Type, (view = new Type(buffer)));
    return view;
  }
}
