// A function's blocks as structured control flow, as WGSL has it: each block nested where its dominator puts it (after
// Ramsey's Beyond Relooper), so a program that came from structured source reads as its source did. A block several
// others lead to follows its dominator; a loop's exits follow the loop. A jump that would skip what follows in between
// sets the function's `go` variable, which what is skipped tests; Cycles' code rarely needs one.

/** Blocks reachable from the entry, with predecessors, dominators and loops: { order, info: Map(block -> ...) }. */
export function analyse(fn) {
  const info = new Map(), post = [];
  const successors = (block) => [...new Set(block.terminator.targets ?? [])];
  // Depth first without the engine's stack: Cycles' largest functions have thousands of blocks in a row.
  const stack = [[fn.blocks[0], 0]];
  info.set(fn.blocks[0], node(fn.blocks[0], successors));
  while (stack.length) {
    const top = stack.at(-1), { succs } = info.get(top[0]);
    if (top[1] < succs.length) {
      // The later targets first, so the order read backwards takes a branch's first target first.
      const next = succs[succs.length - 1 - top[1]++];
      if (!info.has(next)) {
        info.set(next, node(next, successors));
        stack.push([next, 0]);
      }
    } else {
      post.push(top[0]);
      stack.pop();
    }
  }
  const order = post.reverse();
  order.forEach((block, i) => { info.get(block).index = i; });
  for (const block of order) for (const next of info.get(block).succs) info.get(next).preds.push(block);
  // Dominators (Cooper, Harvey and Kennedy).
  const entry = order[0];
  info.get(entry).idom = entry;
  const intersect = (a, b) => {
    while (a !== b) {
      while (info.get(a).index > info.get(b).index) a = info.get(a).idom;
      while (info.get(b).index > info.get(a).index) b = info.get(b).idom;
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const block of order.slice(1)) {
      const known = info.get(block).preds.filter((p) => info.get(p).idom);
      const idom = known.reduce(intersect);
      if (info.get(block).idom !== idom) {
        info.get(block).idom = idom;
        changed = true;
      }
    }
  }
  const dominates = (a, b) => {
    for (;;) {
      if (a === b) return true;
      const { idom } = info.get(b);
      if (idom === b) return false;
      b = idom;
    }
  };
  // Natural loops, inner ones last to claim a block.
  const loops = new Map();
  for (const block of order) for (const header of info.get(block).succs) {
    if (info.get(header).index > info.get(block).index) continue;
    if (!dominates(header, block)) throw Error(`${fn.name}: irreducible control flow`);
    const loop = loops.get(header) ?? { header, blocks: new Set([header]), parent: null };
    loops.set(header, loop);
    for (const work = [block]; work.length;) {
      const at = work.pop();
      if (loop.blocks.has(at)) continue;
      loop.blocks.add(at);
      work.push(...info.get(at).preds);
    }
  }
  for (const header of order) {
    const loop = loops.get(header);
    if (!loop) continue;
    loop.parent = info.get(header).loop;
    for (const block of loop.blocks) info.get(block).loop = loop;
  }
  return { order, info, loops };
}
const node = (block, successors) => ({ block, succs: successors(block), preds: [], idom: null, loop: null });

/** Where each block goes: `follow` (block -> blocks that follow it, in order), `after` (loop header -> its exits). */
export function placement({ order, info, loops }, copied) {
  const follow = new Map(), after = new Map(), inline = new Set();
  const add = (map, key, block) => (map.get(key) ?? map.set(key, []).get(key)).push(block);
  for (const block of order.slice(1)) {
    if (copied.has(block)) continue;
    const { idom, preds, index } = info.get(block);
    // Out of the outermost loop its dominator is in and it is not.
    let left = null;
    for (let loop = info.get(idom).loop; loop; loop = loop.parent) if (!loop.blocks.has(block)) left = loop;
    if (left) add(after, left.header, block);
    else if (preds.filter((p) => info.get(p).index < index).length > 1) add(follow, idom, block);
    else inline.add(block);
  }
  return { follow, after, inline, loops };
}
