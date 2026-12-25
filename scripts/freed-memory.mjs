// Finds uses of freed memory in Blender's module, which pass unseen while what was there still is: preloaded
// (`node --import ./scripts/freed-memory.mjs tests/<name>.test.js`, or `npm test -- --freed` for every test), it has the
// module's free() overwrite what it frees with 0xDD, so what reads it reads that (a pointer of it traps), and keep the
// block instead of giving it out again, so what writes into it is found as the process ends, which then fails.
const FILL = 0xdd;
// Blocks up to 64 KB are kept, up to 512 MB of them; others are overwritten and freed.
const LARGEST = 1 << 16, KEPT = 1 << 29;

const uleb = (n) => { const out = []; do { const more = n > 127; out.push((n & 127) | (more ? 128 : 0)); n >>>= 7; } while (n); return out; };
const sleb = (n) => { const out = []; for (;;) { const byte = n & 127; n >>= 7; if ((n === 0 && !(byte & 64)) || (n === -1 && byte & 64)) return [...out, byte]; out.push(byte | 128); } };
const name = (text) => [...uleb(text.length), ...Buffer.from(text)];

// The WebAssembly binary with free() so changed, its original kept as a function of its own, and the last block kept
// exported as `freed_blocks`, each one's first word the block before; null for a module that exports no malloc and free.
export function patched(bytes) {
  let at = 8;
  const read = () => { let value = 0, shift = 0, byte; do { byte = bytes[at++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128); return value; };
  const skipName = () => { const length = read(); at += length; };
  const sections = [];
  while (at < bytes.length) { const id = bytes[at++], size = read(); sections.push({ id, start: at, end: at + size }); at += size; }
  const section = (id) => sections.find((s) => s.id === id);
  // To a section's items: their count, 0 without the section.
  const into = (id) => { if (!section(id)) return 0; at = section(id).start; return read(); };
  // Functions and globals imported come first in their index spaces.
  const imported = [0, 0, 0, 0];
  for (let n = into(2); n--;) {
    skipName(); skipName();
    const kind = bytes[at++];
    imported[kind]++;
    if (kind === 0) read();
    else if (kind === 3) at += 2;
    else { if (kind === 1) at++; const flags = read(); read(); if (flags & 1) read(); }
  }
  const functions = new Map();
  for (let n = into(7); n--;) { const length = read(), text = Buffer.from(bytes.buffer, bytes.byteOffset + at, length).toString(); at += length; const kind = bytes[at++], index = read(); if (kind === 0) functions.set(text, index); }
  const free = functions.get('free');
  if (free === undefined || !functions.has('malloc')) return null;

  const types = Array.from({ length: into(3) }, read), original = imported[0] + types.length;
  const globals = into(6), last = imported[3] + globals, held = last + 1, end = section(10).end;
  let count = into(10);
  const bodies = at;
  for (let i = imported[0]; i < free; i++) { const size = read(); at += size; }
  const before = at, size = read(), body = at, after = at + size;
  // With one local, the block's size: dlmalloc's word before it, less its flags and that word.
  const p = [0x20, 0], length = [0x20, 1];
  const code = [1, 1, 0x7f, ...p, 0x45, 0x04, 0x40, 0x0f, 0x0b,
    ...p, 0x41, 4, 0x6b, 0x28, 2, 0, 0x41, 0x78, 0x71, 0x41, 4, 0x6b, 0x21, 1, // length = (load(p - 4) & -8) - 4
    ...p, 0x41, ...sleb(FILL), ...length, 0xfc, 0x0b, 0, // fill(p, FILL, length)
    ...length, 0x41, ...sleb(LARGEST), 0x4b, 0x23, ...uleb(held), 0x41, ...sleb(KEPT), 0x4b, 0x72, // length > LARGEST || held > KEPT
    0x04, 0x40, ...p, 0x10, ...uleb(original), 0x0f, 0x0b, // original(p)
    0x23, ...uleb(held), ...length, 0x6a, 0x24, ...uleb(held), // held += length
    ...p, 0x23, ...uleb(last), 0x36, 2, 0, ...p, 0x24, ...uleb(last), 0x0b]; // store(p, last), last = p
  const rest = (id) => { count = into(id); return [count, bytes.subarray(at, section(id).end)]; };
  const more = (id, added, n = 1) => { const [had, body] = rest(id); return [uleb(had + n), body, added]; };
  const zero = [0x7f, 1, 0x41, 0, 0x0b]; // a mutable i32 of 0
  const changed = {
    3: more(3, uleb(types[free - imported[0]])),
    6: more(6, [...zero, ...zero], 2),
    7: more(7, [...name('freed_blocks'), 3, ...uleb(last)]),
    10: [uleb(types.length + 1), bytes.subarray(bodies, before), uleb(code.length), code, bytes.subarray(after, end), uleb(size), bytes.subarray(body, after)],
  };
  return Buffer.concat([bytes.subarray(0, 8), ...sections.flatMap(({ id, start, end }) => {
    const parts = (changed[id] ?? [bytes.subarray(start, end)]).map((part) => (part instanceof Uint8Array ? part : Buffer.from(part)));
    return [Buffer.from([id, ...uleb(parts.reduce((sum, part) => sum + part.length, 0))]), ...parts];
  })]);
}

// The blocks written into since they were freed, as lines of text.
function written({ freed_blocks: last, memory: { buffer } }) {
  const words = new Uint32Array(buffer), all = (FILL * 0x01010101) >>> 0, found = [];
  for (let block = last.value >>> 0; block; block = words[block >>> 2]) {
    if (block & 7 || block >= buffer.byteLength) return [...found, `a block's first word, now ${block.toString(16)}: those freed before it are not checked`];
    const length = ((words[(block >>> 2) - 1] & ~7) - 4) >>> 2, from = block >>> 2;
    const changed = [];
    for (let i = 1; i < length; i++) if (words[from + i] !== all) changed.push(`${i * 4}: ${words[from + i].toString(16)}`);
    if (changed.length) found.push(`a block of ${length * 4} bytes, at ${changed.slice(0, 6).join(', ')}${changed.length > 6 ? `, ... (${changed.length} words)` : ''}`);
  }
  return found;
}

const { compile, Instance } = WebAssembly, instances = [];
WebAssembly.compile = (source, ...rest) => {
  const bytes = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
  return compile(patched(bytes) ?? source, ...rest);
};
const watched = (instance) => { if (instance.exports.freed_blocks) instances.push(instance.exports); return instance; };
const { instantiate } = WebAssembly;
WebAssembly.instantiate = async (source, ...rest) => {
  if (source instanceof WebAssembly.Module) return watched(await instantiate(source, ...rest));
  const module = await WebAssembly.compile(source);
  return { module, instance: watched(await instantiate(module, ...rest)) };
};
WebAssembly.Instance = class extends Instance { constructor(...args) { super(...args); watched(this); } };
process.on('exit', () => {
  const found = instances.flatMap(written);
  if (!found.length) return;
  console.error(`Freed memory was written into:\n${found.slice(0, 20).join('\n')}`);
  process.exitCode ||= 1;
});
