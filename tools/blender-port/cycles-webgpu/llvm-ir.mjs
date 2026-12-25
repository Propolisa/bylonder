// LLVM IR's text (as `opt -S` writes it) as a module of functions, blocks and instructions, for wgsl.mjs: the subset
// Cycles' kernels use, on a 32-bit target. Metadata, attributes and flags that WGSL has no use for are dropped.

const TOKEN = /\s+|;.*|(?:c)?"(?:[^"\\]|\\.)*"|[%@]"[^"]*"|[%@][-\w$.]+|![\w.]*|#\d+|[-+]?\d[\w.+-]*|[A-Za-z_$][\w$.]*:?|\.\.\.|[^\s]/g;

const INT = new Map();
export const int = (bits) => INT.get(bits) ?? INT.set(bits, { k: 'int', bits }).get(bits);
export const FLOAT = { k: 'float' }, PTR = { k: 'ptr' }, VOID = { k: 'void' };
export const vec = (el, n) => (n === 1 ? el : ((el.vecs ??= {})[n] ??= { k: 'vec', el, n }));

class Line {
  constructor(text, module) {
    this.tokens = [];
    for (const [token] of text.matchAll(TOKEN)) if (!/^\s|^;/.test(token)) this.tokens.push(token);
    this.at = 0;
    this.module = module;
  }
  get peek() { return this.tokens[this.at]; }
  next() { return this.tokens[this.at++]; }
  take(token) {
    if (this.tokens[this.at] !== token) return false;
    this.at++;
    return true;
  }
  expect(token) {
    if (!this.take(token)) throw Error(`expected ${token} at ${this.tokens.slice(Math.max(0, this.at - 4), this.at + 6).join(' ')}`);
  }

  type() {
    let type = this.baseType();
    while (this.peek === '(' && type.fnAllowed) this.skipParens();
    return type;
  }
  baseType() {
    const token = this.next();
    if (/^i\d+$/.test(token)) return int(Number(token.slice(1)));
    switch (token) {
      case 'float': return FLOAT;
      case 'half': return { k: 'half' };
      case 'double': return { k: 'double' };
      case 'void': return VOID;
      case 'label': case 'metadata': case 'opaque': return { k: token };
      case 'ptr':
        if (this.take('addrspace')) {
          this.expect('(');
          const space = Number(this.next());
          this.expect(')');
          return space ? { k: 'ptr', space } : PTR;
        }
        return PTR;
      case '<': {
        if (this.take('{')) {
          const els = this.typeList('}');
          this.expect('>');
          return { k: 'struct', els, packed: true };
        }
        const n = Number(this.next());
        this.expect('x');
        const el = this.type();
        this.expect('>');
        return vec(el, n);
      }
      case '[': {
        const n = Number(this.next());
        this.expect('x');
        const el = this.type();
        this.expect(']');
        return { k: 'arr', el, n };
      }
      case '{': return { k: 'struct', els: this.typeList('}') };
      default:
        if (token[0] === '%') return this.module.namedType(token);
        throw Error(`type ${token} in ${this.tokens.join(' ').slice(0, 200)}`);
    }
  }
  typeList(end) {
    const els = [];
    while (!this.take(end)) {
      els.push(this.type());
      this.take(',');
    }
    return els;
  }

  // Attributes of a parameter, an argument or a call, dropped but for the ones that change its meaning.
  attributes() {
    const found = {};
    for (;;) {
      const token = this.peek;
      if (token === undefined) return found;
      if (/^(?:noundef|nonnull|noalias|nocapture|readonly|readnone|writeonly|returned|immarg|zeroext|signext|inreg|nofpclass|dereferenceable|dereferenceable_or_null|align|byval|sret|captures|dead_on_unwind|writable|nneg|fastcc|dso_local|internal|private|linkonce_odr|hidden|unnamed_addr|local_unnamed_addr|weak_odr|available_externally|range)$/.test(token)) {
        this.next();
        if (token === 'byval' || token === 'sret') {
          this.expect('(');
          found[token] = this.type();
          this.expect(')');
        } else if (this.peek === '(') this.skipParens();
        else if (token === 'align') this.next();
      } else return found;
    }
  }
  skipParens() {
    this.expect('(');
    for (let depth = 1; depth;) {
      const token = this.next();
      if (token === '(') depth++;
      else if (token === ')') depth--;
    }
  }

  /** A value of `type`: { k: 'ref', name } until resolved, or a constant. */
  value(type) {
    const token = this.next();
    if (token[0] === '%') return { k: 'ref', name: token.slice(1).replace(/^"|"$/g, ''), type };
    if (token[0] === '@') return { k: 'global', name: token.slice(1).replace(/^"|"$/g, ''), type };
    switch (token) {
      case 'undef': case 'poison': return { k: 'undef', type };
      case 'zeroinitializer': return { k: 'zero', type };
      case 'null': return { k: 'null', type };
      case 'true': return { k: 'const', type, v: 1 };
      case 'false': return { k: 'const', type, v: 0 };
      case '<': case '[': case '{': {
        if (token === '<' && this.take('{')) {
          const els = this.constantList('}');
          this.expect('>');
          return { k: 'agg', type, els };
        }
        const els = this.constantList({ '<': '>', '[': ']', '{': '}' }[token]);
        // A vector of one lane is its lane.
        return token === '<' && type.k !== 'vec' ? els[0] : { k: 'agg', type, els };
      }
      case 'getelementptr': {
        while (/^(inbounds|nuw|nusw|inrange)$/.test(this.peek)) {
          this.next();
          if (this.peek === '(' && this.tokens[this.at - 1] === 'inrange') this.skipParens();
        }
        this.expect('(');
        const source = this.type();
        this.expect(',');
        const operands = this.constantList(')');
        return { k: 'gep', type, source, base: operands[0], indices: operands.slice(1) };
      }
      case 'bitcast': case 'inttoptr': case 'ptrtoint': case 'addrspacecast': case 'trunc': {
        this.expect('(');
        const from = this.type(), value = this.value(from);
        this.expect('to');
        this.type();
        this.expect(')');
        return { k: 'cast', op: token, type, value };
      }
      default:
        if (token.startsWith('c"')) return { k: 'string', type, text: token };
        if (type.k === 'float' || type.k === 'double') return { k: 'const', type, v: floatOf(token) };
        if (/^-?\d/.test(token)) return { k: 'const', type, v: type.k === 'int' && type.bits > 32 ? BigInt(token) : Number(token) };
        throw Error(`value ${token} in ${this.tokens.slice(0, 40).join(' ')}`);
    }
  }
  constantList(end) {
    const els = [];
    while (!this.take(end)) {
      const type = this.type();
      this.attributes();
      els.push(this.value(type));
      this.take(',');
    }
    return els;
  }
  typed() {
    const type = this.type();
    this.attributes();
    return this.value(type);
  }
}

const BITS = new DataView(new ArrayBuffer(8));
function floatOf(token) {
  if (!token.startsWith('0x')) return Number(token);
  const bits = BigInt(token);
  BITS.setBigUint64(0, bits);
  const value = BITS.getFloat64(0);
  // Not a number: the bits of an integer kept as a float, which are what counts.
  return Number.isNaN(value) ? { bits: Number((bits >> 63n << 31n) | 0x7f800000n | (bits >> 29n & 0x7fffffn)) } : value;
}

const FLAG = /^(?:fast|nnan|ninf|nsz|arcp|contract|afn|reassoc|nuw|nsw|exact|inbounds|nneg|disjoint|samesign|volatile|weak|syncscope|nusw)$/;

function instruction(text, module) {
  const line = new Line(text.replace(/, ![\w.]+ !\d+/g, '').replace(/, ![\w.]+ !\{\}/g, ''), module);
  const result = {};
  if (line.peek[0] === '%' && line.tokens[1] === '=') {
    result.name = line.next().slice(1).replace(/^"|"$/g, '');
    line.next();
  }
  let op = line.next();
  if (/^(tail|musttail|notail)$/.test(op)) op = line.next();
  result.op = op;
  const flags = () => { while (FLAG.test(line.peek)) { if (line.next() === 'syncscope') line.skipParens(); } };
  switch (op) {
    case 'ret': {
      const type = line.type();
      result.args = type.k === 'void' ? [] : [line.value(type)];
      break;
    }
    case 'br': {
      if (line.take('label')) {
        result.args = [];
        result.targets = [line.next().slice(1)];
      } else {
        result.args = [line.typed()];
        line.expect(',');
        line.expect('label');
        const yes = line.next().slice(1);
        line.expect(',');
        line.expect('label');
        result.targets = [yes, line.next().slice(1)];
      }
      break;
    }
    case 'switch': {
      result.args = [line.typed()];
      line.expect(',');
      line.expect('label');
      result.targets = [line.next().slice(1)];
      result.cases = [];
      line.expect('[');
      while (!line.take(']')) {
        result.cases.push(line.typed().v);
        line.expect(',');
        line.expect('label');
        result.targets.push(line.next().slice(1));
      }
      break;
    }
    case 'unreachable': result.args = []; break;
    case 'phi': {
      flags();
      result.type = line.type();
      result.args = [];
      result.from = [];
      while (line.take('[')) {
        result.args.push(line.value(result.type));
        line.expect(',');
        result.from.push(line.next().slice(1));
        line.expect(']');
        line.take(',');
      }
      break;
    }
    case 'load': {
      const atomic = line.take('atomic');
      flags();
      result.type = line.type();
      line.expect(',');
      result.args = [line.typed()];
      result.atomic = atomic;
      result.align = alignment(line);
      break;
    }
    case 'store': {
      const atomic = line.take('atomic');
      flags();
      const value = line.typed();
      line.expect(',');
      result.args = [value, line.typed()];
      result.type = VOID;
      result.atomic = atomic;
      result.align = alignment(line);
      break;
    }
    case 'getelementptr': {
      flags();
      result.source = line.type();
      line.expect(',');
      const base = line.typed();
      result.args = [base];
      while (line.take(',')) result.args.push(line.typed());
      result.type = PTR;
      break;
    }
    case 'alloca': {
      result.allocated = line.type();
      result.type = PTR;
      result.args = [];
      result.align = alignment(line);
      break;
    }
    case 'call': {
      while (FLAG.test(line.peek)) line.next();
      line.attributes();
      result.type = line.type();
      line.attributes();
      const callee = line.next();
      if (callee[0] !== '@') throw Error(`indirect call: ${text}`);
      result.callee = callee.slice(1).replace(/^"|"$/g, '');
      line.expect('(');
      result.args = [];
      while (!line.take(')')) {
        const type = line.type();
        const { byval } = line.attributes();
        if (type.k === 'metadata') { line.next(); if (line.peek === '(') line.skipParens(); } else {
          const value = line.value(type);
          result.args.push(byval ? { k: 'byval', type, of: byval, value } : value);
        }
        line.take(',');
      }
      break;
    }
    case 'icmp': case 'fcmp': {
      flags();
      result.predicate = line.next();
      flags();
      const type = line.type();
      result.args = [line.value(type)];
      line.expect(',');
      result.args.push(line.value(type));
      result.type = type.k === 'vec' ? vec(int(1), type.n) : int(1);
      break;
    }
    case 'select': {
      flags();
      result.args = [line.typed()];
      while (line.take(',')) result.args.push(line.typed());
      result.type = result.args[1].type;
      break;
    }
    case 'extractelement': case 'insertelement': case 'shufflevector': {
      result.args = [line.typed()];
      while (line.take(',')) result.args.push(line.typed());
      const first = result.args[0].type;
      result.type = op === 'extractelement' ? first.el ?? first : op === 'insertelement' ? first : vec(first.el ?? first, result.args[2].type.n ?? 1);
      if (op === 'shufflevector') {
        const mask = result.args.pop(), n = first.n ?? 1;
        result.mask = mask.k === 'agg' ? mask.els.map((e) => (e.k === 'const' ? e.v : -1)) : Array(mask.type.n ?? 1).fill(mask.k === 'zero' ? 0 : -1);
        result.width = n;
      }
      break;
    }
    case 'extractvalue': {
      result.args = [line.typed()];
      result.path = [];
      while (line.take(',')) result.path.push(Number(line.next()));
      result.type = result.path.reduce((type, i) => (type.k === 'arr' ? type.el : type.els[i]), result.args[0].type);
      break;
    }
    case 'insertvalue': {
      result.args = [line.typed()];
      line.expect(',');
      result.args.push(line.typed());
      result.path = [];
      while (line.take(',')) result.path.push(Number(line.next()));
      result.type = result.args[0].type;
      break;
    }
    case 'atomicrmw': {
      flags();
      result.operation = line.next();
      result.args = [line.typed()];
      line.expect(',');
      result.args.push(line.typed());
      result.type = result.args[1].type;
      break;
    }
    case 'cmpxchg': {
      flags();
      result.args = [line.typed()];
      while (line.take(',')) if (line.peek !== 'align') result.args.push(line.typed()); else break;
      result.type = { k: 'struct', els: [result.args[1].type, int(1)] };
      break;
    }
    case 'fence': result.args = []; result.type = VOID; break;
    case 'fneg': case 'freeze': {
      flags();
      result.args = [line.typed()];
      result.type = result.args[0].type;
      break;
    }
    case 'trunc': case 'zext': case 'sext': case 'fptosi': case 'fptoui': case 'sitofp': case 'uitofp': case 'bitcast':
    case 'ptrtoint': case 'inttoptr': case 'addrspacecast': case 'fpext': case 'fptrunc': {
      flags();
      result.args = [line.typed()];
      line.expect('to');
      result.type = line.type();
      break;
    }
    default: {
      flags();
      const type = line.type();
      result.args = [line.value(type)];
      line.expect(',');
      result.args.push(line.value(type));
      result.type = type;
    }
  }
  return result;
}

function alignment(line) {
  while (line.peek !== undefined) if (line.next() === 'align') return Number(line.next());
  return 1;
}

/** The module in `text`: { types, globals: Map, functions: Map, attributes: Map }. */
export function parseModule(text) {
  const types = new Map(), globals = new Map(), functions = new Map(), attributes = new Map();
  const module = {
    types, globals, functions, attributes,
    namedType(name) {
      if (!types.has(name)) types.set(name, { k: 'struct', name, els: null });
      return types.get(name);
    },
  };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line[0] === '%') {
      const l = new Line(line, module), name = l.next();
      l.expect('=');
      l.expect('type');
      const type = module.namedType(name), body = l.type();
      type.els = body.els ?? [];
      type.packed = body.packed;
    } else if (line[0] === '@') {
      const l = new Line(line.replace(/, comdat.*|, section .*/, ''), module), name = l.next().slice(1).replace(/^"|"$/g, '');
      if (name.startsWith('llvm.')) {
        globals.set(name, { name, text: line });
        continue;
      }
      l.expect('=');
      let space = 0, external = false;
      while (!/^(global|constant)$/.test(l.peek)) {
        const word = l.next();
        if (word === 'external') external = true;
        if (word === 'addrspace') {
          l.expect('(');
          space = Number(l.next());
          l.expect(')');
        }
      }
      const constant = l.next() === 'constant', type = l.type();
      globals.set(name, { name, type, constant, space, external, init: external || l.peek === undefined || l.peek === ',' ? null : l.value(type) });
    } else if (line.startsWith('define ') || line.startsWith('declare ')) {
      const l = new Line(line, module);
      const defined = l.next() === 'define';
      l.attributes();
      while (/^(?:internal|private|linkonce_odr|weak_odr|dso_local|hidden|protected|fastcc|noundef|local_unnamed_addr|convergent)$/.test(l.peek)) { l.next(); l.attributes(); }
      const type = l.type();
      l.attributes();
      const name = l.next().slice(1).replace(/^"|"$/g, '');
      l.expect('(');
      const params = [];
      while (!l.take(')')) {
        if (l.take('...')) continue;
        const paramType = l.type(), { byval, sret } = l.attributes();
        const label = l.peek?.[0] === '%' ? l.next().slice(1).replace(/^"|"$/g, '') : `${params.length}`;
        params.push({ k: 'param', name: label, type: paramType, byval, sret, index: params.length });
        l.take(',');
      }
      const fn = { name, type, params, blocks: [], attributes: line.match(/#(\d+)/)?.[1] };
      functions.set(name, fn);
      if (!defined) continue;
      let block = null;
      const start = (label) => {
        block = { label, instructions: [] };
        fn.blocks.push(block);
      };
      for (i++; lines[i] !== '}'; i++) {
        let body = lines[i];
        if (!body || body[0] === ';') continue;
        if (body[0] !== ' ') {
          start(body.match(/^("[^"]*"|[^:]+):/)[1].replace(/^"|"$/g, ''));
          continue;
        }
        if (!block) start('');
        if (/^\s+switch /.test(body)) while (!/^\s+\]/.test(lines[i])) body += ` ${lines[++i]}`;
        body = body.trim();
        // Debugging: what is not executed.
        if (/@llvm\.(lifetime|dbg|assume|experimental\.noalias|donothing)/.test(body)) continue;
        block.instructions.push(instruction(body, module));
      }
    } else if (line.startsWith('attributes #')) {
      const [, id, body] = line.match(/^attributes #(\d+) = \{(.*)\}/);
      attributes.set(id, body);
    }
  }
  for (const fn of functions.values()) resolve(fn);
  return module;
}

// References by name become the instruction, parameter or block they name.
function resolve(fn) {
  if (!fn.blocks.length) return;
  const values = new Map(fn.params.map((param) => [param.name, param])), blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  // The entry block's own label, when printed as a number or not at all.
  for (const block of fn.blocks) for (const instr of block.instructions) {
    instr.block = block;
    instr.k = 'instr';
    if (instr.name !== undefined) values.set(instr.name, instr);
  }
  const unquote = (label) => label.replace(/^"|"$/g, '');
  const target = (label) => blocks.get(unquote(label)) ?? (blocks.has('') ? blocks.get('') : null) ?? fail(`no block ${label} in ${fn.name}`);
  const value = (v) => {
    if (v.k === 'ref') return values.get(v.name) ?? fail(`no value %${v.name} in ${fn.name}`);
    if (v.k === 'byval') v.value = value(v.value);
    return v;
  };
  for (const block of fn.blocks) {
    for (const instr of block.instructions) {
      instr.args = instr.args.map(value);
      if (instr.targets) instr.targets = instr.targets.map(target);
      if (instr.from) instr.from = instr.from.map(target);
    }
    block.terminator = block.instructions.at(-1);
  }
}
const fail = (message) => { throw Error(message); };

/** Size and alignment in bytes, and a struct's member offsets, as the 32-bit target lays types out. */
export function sizeOf(type) {
  switch (type.k) {
    case 'int': return type.bits <= 8 ? 1 : type.bits <= 16 ? 2 : type.bits <= 32 ? 4 : type.bits / 8;
    case 'float': case 'ptr': return 4;
    case 'half': return 2;
    case 'double': return 8;
    case 'vec': return align(sizeOf(type.el) * type.n, alignOf(type));
    case 'arr': return type.n * sizeOf(type.el);
    case 'struct': return offsets(type).size;
    default: throw Error(`size of ${type.k}`);
  }
}
export function alignOf(type) {
  switch (type.k) {
    case 'vec': return sizeOf(type.el) * 2 ** Math.ceil(Math.log2(type.n));
    case 'arr': return alignOf(type.el);
    case 'struct': return type.packed ? 1 : Math.max(1, ...type.els.map(alignOf));
    default: return sizeOf(type);
  }
}
export function offsets(type) {
  if (type.layout) return type.layout;
  let at = 0;
  const members = type.els.map((el) => {
    if (!type.packed) at = align(at, alignOf(el));
    const offset = at;
    at += sizeOf(el);
    return offset;
  });
  return (type.layout = { members, size: align(at, alignOf(type)) });
}
const align = (value, to) => Math.ceil(value / to) * to;
