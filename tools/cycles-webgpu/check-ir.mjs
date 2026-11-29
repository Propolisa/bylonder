// What a kernel's LLVM IR (spir target) holds that clspv cannot turn into SPIR-V WebGPU takes: 64-bit integers or
// doubles (WGSL has neither), the generic address space, indirect calls, recursion, pointers stored to memory
// (variable pointers, which WebGPU lacks), and large private arrays, which spill and cut occupancy.
const PRIVATE_LIMIT = 256;

/** Problems in the IR text, one line each. */
export function checkIR(text) {
  const problems = [];
  const functions = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const define = /^define\b.*@("?[\w.$]+"?)\(/.exec(line);
    if (define) {
      current = { name: define[1], calls: new Set(), lines: [] };
      functions.set(current.name, current);
      continue;
    }
    if (line === '}') {
      current = null;
      continue;
    }
    if (!current) continue;
    current.lines.push(line);
    for (const [, callee] of line.matchAll(/call [^@%]*@("?[\w.$]+"?)\(/g)) current.calls.add(callee);
  }
  for (const { name, lines } of functions.values()) {
    const where = (what) => problems.push(`${name}: ${what}`);
    const body = lines.join('\n');
    // LLVM indexes vector elements with i64 on every target, which clspv takes.
    const wide = body.replace(/@llvm\.[\w.]+\([^)]*\)/g, '').replace(/((?:extract|insert)element [^\n]*), i64 (%\w+|\d+)/g, '$1');
    if (/(?<![\w.%])i64\b/.test(wide)) where('64-bit integers');
    if (/\bdouble\b/.test(body)) where('doubles');
    if (/addrspace\(4\)/.test(body)) where('the generic address space');
    if (/addrspacecast/.test(body)) where('a pointer whose address space was not inferred');
    if (/call [^@\n]*%[\w.]+\(/.test(body)) where('an indirect call');
    if (/store (?:ptr|[^,\n]*\*) /.test(body)) where('a pointer stored to memory');
    for (const [, count, type] of body.matchAll(/alloca \[(\d+) x ([^\]]+)\]/g)) {
      if (Number(count) * (/float|i32/.test(type) ? 4 : 1) > PRIVATE_LIMIT) where(`a private array of ${count} x ${type}`);
    }
  }
  const visiting = new Set(), done = new Set();
  const visit = (name, path) => {
    if (visiting.has(name)) return problems.push(`recursion: ${[...path, name].join(' > ')}`);
    if (done.has(name) || !functions.has(name)) return;
    visiting.add(name);
    for (const callee of functions.get(name).calls) visit(callee, [...path, name]);
    visiting.delete(name);
    done.add(name);
  };
  for (const name of functions.keys()) visit(name, []);
  return problems;
}
