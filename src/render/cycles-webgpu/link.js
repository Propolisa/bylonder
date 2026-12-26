// Puts a Cycles kernel's WGSL together from the library tools/blender-port/cycles-webgpu makes (kernels.json): the entry, the
// functions it reaches and the memory they use, with only the SVM node types the scene's shaders have. The same kernel
// and node types give the same text, so the browser's own shader cache answers for it on the next visit.

// One layout for every kernel (gpu-worker.js binds it once).
const BINDINGS = {
  P: (library) => `@group(0) @binding(0) var<uniform> P: array<vec4i, ${library.constants.size / 16}>;`,
  G: () => '@group(0) @binding(1) var<uniform> G: array<vec4i, 16>;',
  D: () => '@group(0) @binding(5) var<storage, read> D: array<vec4i>;',
  H: () => '@group(0) @binding(2) var<storage, read_write> H: array<i32>;',
  A: () => '@group(0) @binding(3) var<storage, read_write> A: array<atomic<u32>>;',
  I: () => '@group(0) @binding(4) var<storage, read> I: array<u32>;',
  W: (library, found) => `var<workgroup> W: array<atomic<i32>, ${Math.max(...[...found.values()].map(({ workgroupWords = 0 }) => workgroupWords))}>;`,
};
const WORK = { global_id: 'global_invocation_id', local_id: 'local_invocation_id', group_id: 'workgroup_id', num_groups: 'num_workgroups' };
// A launch's arguments take the uniform block's words but the last, FROM: the first item of the launch's part this
// dispatch runs (gpu-worker.js dispatch).
export const FROM = 252;

/** The library as `link` reads it, from kernels.json. */
export function openLibrary(json) {
  const parts = new Map();
  for (const fn of json.functions) parts.set(fn.name, fn);
  for (const [name, text] of [...json.helpers, ...json.structs]) parts.set(name, { name, text });
  const library = { ...json, parts, shapes: new Map(json.shapes.map((shape) => [shape.id, shape])) };
  // What each kernel's code tests the use of.
  library.tested = new Map(json.functions.filter(({ entry }) => entry).map(({ name }) => {
    const kernel = name.replace(/^kernel_/, ''), found = reach(library, kernel, null).found;
    return [kernel, new Set([...found.values()].flatMap(({ raw }) => [...raw.matchAll(/^#if (\w+)$|\bUSES_(\w+)/gm)].map(([, a, b]) => a ?? b)))];
  }));
  return library;
}

/** `text` with its `#if NODE` parts for the node types in `nodes` (all when null). */
export function specialize(text, nodes) {
  if (!text.includes('#if ')) return text;
  const out = [], open = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('#if ')) open.push(!nodes || nodes.has(line.slice(4)));
    else if (line === '#else') open.push(!open.pop());
    else if (line === '#end') open.pop();
    else if (open.every(Boolean)) out.push(line);
  }
  return out.join('\n');
}

// The parts `kernel` reaches for the node types `nodes`, and the other words in them.
function reach(library, kernel, nodes) {
  const entry = `kernel_${kernel}`, found = new Map(), used = new Set(), work = [entry];
  while (work.length) {
    const name = work.pop();
    if (found.has(name)) continue;
    const part = library.parts.get(name);
    if (!part) throw Error(`no kernel ${kernel}: ${name} is missing`);
    const text = specialize(part.text, nodes);
    found.set(name, { ...part, raw: part.text, text });
    for (const [word] of text.matchAll(/\b[A-Za-z]\w*/g)) {
      if (library.parts.has(word)) work.push(word);
      else used.add(word);
    }
  }
  return { entry, found, used };
}

// The most closures ShaderData holds (types.h MAX_CLOSURE); a scene uses as many as its shaders have.
const CLOSURES = 64;

// Where a kernel's locals are in their shapes' arrays (memory.mjs): a function's after those of all its callers, then the
// members of the structs other shapes are. The constants the code names them by, and each array's length.
function placed(library, entry, found, closures) {
  const callees = new Map(), order = [], seen = new Set();
  for (const [name, { text }] of found) callees.set(name, new Set([...text.slice(text.indexOf('{')).matchAll(/\b([A-Za-z]\w*)\(/g)].map(([, word]) => word).filter((word) => found.has(word))));
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    callees.get(name).forEach(visit);
    order.unshift(name);
  };
  visit(entry);
  const base = new Map(order.map((name) => [name, new Map()])), constants = new Map(), sizes = new Map();
  // Whole vectors start at one; 0 is null where a pointer may be.
  const round = (shape, at) => (shape.quads ? Math.ceil(at / 4) * 4 : at), first = (shape) => round(shape, shape.nullable ? 1 : 0);
  for (const name of order) {
    const end = new Map(base.get(name));
    for (const local of found.get(name).locals ?? []) {
      const shape = library.shapes.get(local.in), at = end.get(shape) ?? first(shape);
      constants.set(local.name, at);
      end.set(shape, round(shape, at + local.count));
    }
    for (const [shape, size] of end) sizes.set(shape, Math.max(sizes.get(shape) ?? 0, size));
    for (const callee of callees.get(name)) for (const [shape, size] of end) base.get(callee).set(shape, Math.max(base.get(callee).get(shape) ?? 0, size));
  }
  const sizeOf = (shape) => {
    if (shape.members && !shape.placed_?.has(sizes)) {
      (shape.placed_ ??= new WeakSet()).add(sizes);
      let at = sizes.get(shape) ?? first(shape);
      for (const { name, from, k, closures: most } of shape.members) {
        const each = most ? (k / most) * closures : k;
        constants.set(name, at);
        if (most) constants.set(`${name}K`, each);
        at = round(shape, at + sizeOf(library.shapes.get(from)) * each);
      }
      sizes.set(shape, at);
    }
    return sizes.get(shape) ?? 0;
  };
  for (const shape of library.shapes.values()) sizeOf(shape);
  return { constants, sizes };
}

/**
 * The WGSL of `kernel` (a name such as integrator_shade_surface) for shaders with the SVM node types `nodes` and at most
 * `closures` closures.
 */
export function link(library, kernel, nodes = null, closures = CLOSURES) {
  const { entry, found, used } = reach(library, kernel, nodes);
  const { threads } = library.parts.get(entry);
  const { constants, sizes } = placed(library, entry, found, closures);
  if (used.has('global_id')) used.add('G');
  const lines = Object.entries(BINDINGS).filter(([name]) => used.has(name)).map(([, declare]) => declare(library, found));
  const ids = Object.keys(WORK).filter((name) => used.has(name));
  for (const name of ids) lines.push(`var<private> ${name}: u32;`);
  // Where a node type is tested among other conditions.
  for (const name of [...used].filter((word) => word.startsWith('USES_')).sort()) lines.push(`const ${name} = ${!nodes || nodes.has(name.slice(5)) ? 1 : 0};`);
  if (used.has('WORKGROUP_SIZE')) lines.push(`const WORKGROUP_SIZE = ${threads};`);
  for (const shape of library.shapes.values()) if (used.has(shape.id)) {
    const { id, kind, quads } = shape, size = Math.max(sizes.get(shape) ?? 1, 1);
    lines.push(`var<private> ${id}: array<${quads ? `vec4${kind[0]}, ${Math.ceil(size / 4)}` : `${kind}, ${size}`}>;`);
  }
  for (const [name, place] of constants) if (used.has(name)) lines.push(`const ${name} = ${place}u;`);
  // In the library's order, so the text does not depend on the walk.
  for (const [name] of library.parts) if (found.has(name)) lines.push(found.get(name).text);
  lines.push(`@compute @workgroup_size(${threads}) fn main(${ids.map((name) => `@builtin(${WORK[name]}) ${name}_: vec3u`).join(', ')}) {`,
    ...ids.map((name) => ` ${name} = ${name}_.x${name === 'global_id' ? ' + u32(G[15].w)' : ''};`), ` ${entry}();`, '}');
  return `${lines.join('\n')}\n`;
}
