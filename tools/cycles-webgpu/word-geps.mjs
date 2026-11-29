// Byte offsets as offsets in the units read there: LLVM writes a constant offset into a struct as a GEP of bytes
// (getelementptr i8), and clspv retypes each such GEP to what is loaded through it, one round of the whole module at a
// time (SimplifyPointerBitcastPass), which takes minutes on a shading kernel. Given here in the loaded type's units
// (or in words), clspv has nothing to retype. Run on one function's text at a time (perFunction).

// Each type's stride in a GEP (its allocation size).
const SIZES = { i32: 4, float: 4, '<2 x float>': 8, '<2 x i32>': 8, '<3 x float>': 16, '<4 x float>': 16, '<3 x i32>': 16, '<4 x i32>': 16 };
const GEP = /^(\s*(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?)i8, (ptr(?: addrspace\(\d\))? %[\w.]+), i32 (-?\d+)$/;
const LOAD = /= load (?:volatile )?([^,]+), ptr(?: addrspace\(\d\))? (%[\w.]+)/;
const STORE = /^\s*store (?:volatile )?(.+) [^ ]+, ptr(?: addrspace\(\d\))? (%[\w.]+)/;

/** The function's constant byte GEPs at word offsets in the units of what is loaded or stored through them. */
export function wordGEPs(text) {
  const lines = text.split('\n');
  // What each name is used as: the types loaded or stored through it, or another use (null).
  const uses = new Map();
  const note = (name, type) => uses.set(name, [...(uses.get(name) ?? []), type]);
  for (const line of lines) {
    const access = LOAD.exec(line) ?? STORE.exec(line);
    if (access) note(access[2], access[1]);
    const defined = /^\s*(%[\w.]+) = /.exec(line)?.[1];
    for (const [, name] of line.matchAll(/(%[\w.]+)(?=[,)\s]|$)/g)) if (name !== defined && name !== access?.[2]) note(name, null);
  }
  // Each GEP's unit, then one unit per base pointer: where any GEP of a base reads four-lane vectors, its others are
  // lanes of them, as clspv sees the base as an array of those and would otherwise retype them a round at a time.
  const units = new Map(), vectorBases = new Set();
  lines.forEach((line, at) => {
    const gep = GEP.exec(line);
    if (!gep) return;
    const [, , name, pointer, offset] = gep;
    const types = new Set(uses.get(name) ?? []);
    const [only] = types.size === 1 ? types : [];
    const unit = SIZES[only] && Number(offset) % SIZES[only] === 0 ? only : Number(offset) % 4 === 0 ? 'i32' : null;
    units.set(at, unit);
    if (SIZES[unit] === 16) vectorBases.add(pointer);
  });
  return lines.map((line, at) => {
    const unit = units.get(at);
    if (!unit) return line;
    const [, head, , pointer, text] = GEP.exec(line);
    const offset = Number(text);
    if (!vectorBases.has(pointer)) return `${head}${unit}, ${pointer}, i32 ${offset / SIZES[unit]}`;
    if (SIZES[unit] === 16) return `${head}<4 x float>, ${pointer}, i32 ${offset / 16}`;
    if (SIZES[unit] === 4) return `${head}<4 x float>, ${pointer}, i32 ${Math.floor(offset / 16)}, i32 ${(offset % 16) / 4}`;
    return line;
  }).join('\n');
}
