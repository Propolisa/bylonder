// Tries every operator Blender's module has, one at a time, in each state of coverage-world.mjs, as a button runs it and
// as an event invokes it, the module's memory put back before the next (scripts/coverage.mjs --sweep, observed.json).
// Each state has a process of its own, killed when an operator does not end and started again after it, at most three at
// once. Results are written to .tools/coverage-sweep/ as they come, so a stopped sweep goes on where it was.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const self = fileURLToPath(import.meta.url), DIR = fileURLToPath(new URL('../.tools/coverage-sweep/', import.meta.url));
const PROCESSES = 3, HANG = 90000, TIMEOUT = 30000;
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const BEST = ['finished', 'interactive', 'cancelled'];
const inView3D = (context) => !!context?.startsWith('VIEW_3D');
const logOf = (name) => `${DIR}${name}.jsonl`;

// ---- The worker: one state, `only` some operators if given.

const OPERATOR_INTERFACE = 1 << 4;
const EVENTS = [['MOUSEMOVE', 'NOTHING', 420, 380], ['LEFTMOUSE', 'PRESS', 420, 380], ['MOUSEMOVE', 'NOTHING', 440, 390], ['LEFTMOUSE', 'RELEASE', 440, 390],
  ['RET', 'PRESS', 440, 390], ['TIMER', 'NOTHING', 440, 390], ['ESC', 'PRESS', 440, 390], ['RIGHTMOUSE', 'PRESS', 440, 390]].map(([type, value, x, y]) => ({ type, value, x, y }));

async function work(state, log, only) {
  const { blenderModule, operatorEnded, OPERATOR_FINISHED, OPERATOR_RUNNING_MODAL } = await import('../src/bmesh/bmesh-wasm.js');
  const { moduleOperators } = await import('../src/python/bpy_interface.js');
  const { files, provided } = await import('../src/port/wasm.js');
  const { build, growScratch, main, operatorValues, STATES } = await import('./coverage-world.mjs');
  const { operatorOf, places } = await import('../src/coverage/coverage.js');
  const { exports: x, withString } = blenderModule;
  const surface = JSON.parse(readFileSync(new URL('../src/coverage/blender-surface.json', import.meta.url), 'utf8'));
  const { area } = build(state), operators = new Set(moduleOperators());
  growScratch();

  // A failed script of Blender's prints; the first such line is what went wrong.
  let printed = null, browsed = false;
  const say = (...list) => {
    const text = list.map((e) => e?.__args__?.[0] ?? e?.message ?? e).join(' '), [, message] = /^Python: \S+\.(?:execute|invoke|modal): ([^\n]*)/.exec(text) ?? [];
    printed ??= message ?? null;
  };
  Object.assign(console, { log: say, warn: say, error: say });
  // What only the running page does for an operator: its file browser, an editor of its screen, starting Python. The meshes
  // Babylon built, which the 3D View's depth takes from the page, are none here.
  for (const name of ['fileselect_open', 'wm_page_editor', 'python_requested']) provided[name] = () => { browsed = true; };
  provided.view3d_standins_fill = () => {};
  const failure = (error) => (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'does not end' : String(error.__args__?.[0] ?? error.message ?? error).split('\n')[0]);

  // JS keeps what it reads of an operator with its addresses, so all of it is read before the memory put back is copied.
  const types = new Map([...operators].map((idname) => [idname, operatorValues(idname)]));
  // The operators, and those of the surface's entries with a value (object.modifier_add:ARRAY) with it set.
  const TEXTS = ['type', 'name', 'mode', 'action', 'direction', 'axis'];
  function valueOf(id, idname) {
    const value = id.slice(idname.length + 1), values = [...types.get(idname)];
    const [prop] = values.find(([, items]) => items?.has(value)) ?? values.find(([name, items]) => !items && TEXTS.includes(name)) ?? [];
    return prop && { [prop]: value };
  }
  const entries = new Map([...operators].map((id) => [id, {}]));
  for (const { k, id, context } of places(surface)) {
    const idname = operatorOf(id);
    if (k !== 'op' || !id.includes(':') || !operators.has(idname) || entries.has(id) || (context !== STATES[state] && !(state === 'object' && context === 'TOPBAR'))) continue;
    const props = valueOf(id, idname);
    if (props) entries.set(id, props);
  }

  const poll = (idname) => !!withString(idname, (p) => x.bpy_operator_poll(main.C, p, 6));
  const HOW = {
    exec: (idname, props) => main.run(idname, props).status,
    invoke(idname, props) {
      const { status, popup, op } = main.invoke(idname, props, EVENTS[1]);
      if (!op) return popup || browsed ? 'interactive' : status;
      for (const event of EVENTS) {
        const now = main.modal(op, event);
        if (operatorEnded(now)) return now;
      }
      return 'interactive';
    },
  };
  const outcomeOf = (status) => (typeof status === 'string' ? status : status & OPERATOR_FINISHED ? 'finished' : status & (OPERATOR_RUNNING_MODAL | OPERATOR_INTERFACE) ? 'interactive' : 'cancelled');
  const guarded = new Script('globalThis.__run()');
  const within = (fn) => { globalThis.__run = fn; return guarded.runInThisContext({ timeout: TIMEOUT }); };

  const memory = () => new Uint8Array(x.memory.buffer), kept = memory().slice(), stack = x.__stack_pointer.value, keptFiles = new Map(files);
  function restore() {
    memory().set(kept);
    x.__stack_pointer.value = stack;
    files.clear();
    keptFiles.forEach((value, name) => files.set(name, value));
    printed = null;
    browsed = false;
  }
  // The best of what an operator did, and its first failure (`stopped`: its code threw, as a script's error does not).
  function tryOperator(id, props) {
    const idname = operatorOf(id), result = { id, ...(Object.keys(props).length && { props }) };
    let region = null;
    const fail = (error) => { if (!result.fails) Object.assign(result, { fails: failure(error), stopped: true }); };
    const step = (fn) => {
      try {
        const outcome = within(fn);
        if (printed) result.fails ??= printed;
        else if (outcome && (!result.outcome || BEST.indexOf(outcome) < BEST.indexOf(result.outcome))) result.outcome = outcome;
      } catch (error) {
        fail(error);
      }
      restore();
    };
    try {
      region = area.regions.find((type) => area.inContext(type, () => poll(idname)));
    } catch (error) {
      fail(error);
      restore();
    }
    if (printed) restore();
    if (region === undefined) return null;
    if (region !== null) for (const run of Object.values(HOW)) step(() => area.inContext(region, () => {
      const outcome = outcomeOf(run(idname, props));
      if (outcome === 'finished') { main.evaluate(); main.undoPush(idname); }
      return outcome;
    }));
    // A value its menu leaves out here (a select mode's Select Similar) is none it has.
    return /: no property /.test(result.fails) ? null : result;
  }

  const done = new Set(lines(log).map(({ id }) => id));
  // What runs without any editor's data does the same everywhere: tried in that state and in Object Mode, and elsewhere only
  // where it failed there.
  const everywhere = new Set(['info', 'object'].includes(state) ? [] : lines(logOf('info')).filter(({ id, fails }) => id && !fails && !id.startsWith('transform.')).map(({ id }) => id));
  const write = (row) => appendFileSync(log, JSON.stringify(row) + '\n');
  const list = [...entries].filter(([id]) => !done.has(id) && !everywhere.has(id) && (!only || only.includes(id)));
  for (const [id, props] of list) {
    writeFileSync(log + '.now', id);
    const result = tryOperator(id, props);
    if (result) write(result);
  }
  write({ finished: true });
  process.exit(0);
}

// The operators that finished in a state, and in none before it, tried again through the page's scene sync
// (coverage-scene.mjs). One that leaves a difference ends the process: the next starts from a scene of its own.
const SPOILT = 3;
async function workInScene(state, log, only) {
  Object.assign(console, { log() {}, warn() {}, error() {} });
  const { sceneOf } = await import('./coverage-scene.mjs'), { STATES } = await import('./coverage-world.mjs');
  const finished = (of) => lines(logOf(of)).filter(({ outcome }) => outcome === 'finished'), names = Object.keys(STATES), before = names.slice(0, names.indexOf(state)).filter((of) => inView3D(STATES[of]));
  const scene = sceneOf(state), done = new Set([...lines(log), ...before.flatMap(finished)].map(({ id }) => id));
  const write = (row) => appendFileSync(log, JSON.stringify(row) + '\n');
  for (const { id, props } of finished(state).filter((row) => !done.has(row.id) && (!only || only.includes(row.id)))) {
    writeFileSync(log + '.now', id);
    let result;
    try {
      result = scene.try(id.split(':')[0], props ?? {});
    } catch (error) {
      result = { differs: `stops: ${String(error.__args__?.[0] ?? error.message ?? error).split('\n')[0]}` };
    }
    write({ id, ...result });
    if (result?.differs || result?.undoDiffers) process.exit(SPOILT);
  }
  write({ finished: true });
  process.exit(0);
}

// ---- The driver.

// Runs a worker until it has finished its state, starting it again after an operator that ended or hung it.
async function finishState(kind, state, log, only) {
  for (let ended = lines(log).some((row) => row.finished); !ended;) {
    const born = Date.now(), now = log + '.now';
    rmSync(now, { force: true });
    const child = spawn(process.execPath, [self, kind, state, log, ...(only ? [only.join()] : [])], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '', hung = false;
    child.stderr.on('data', (data) => { said = (said + data).slice(-2000); });
    const watch = setInterval(() => {
      const last = Math.max(born, statSync(now, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (Date.now() - last > HANG) { hung = true; child.kill('SIGKILL'); }
    }, 1000);
    const code = await new Promise((done) => child.on('exit', (status) => done(status)));
    clearInterval(watch);
    ended = code === 0 || (code === SPOILT && !!only);
    if (ended || code === SPOILT) continue;
    if (!existsSync(now)) throw Error(`${kind} ${state} did not start: ${said}`);
    const message = hung ? 'does not end' : 'stops the process';
    appendFileSync(log, JSON.stringify({ id: readFileSync(now, 'utf8'), ...(kind === 'scene' ? { differs: message } : { fails: message, stopped: true }) }) + '\n');
  }
  rmSync(log + '.now', { force: true });
}
const inTurn = (tasks) => { const queue = [...tasks]; return Promise.all(Array.from({ length: PROCESSES }, async () => { while (queue.length) await queue.shift()(); })); };

// A failure is written only when it happens again in a new process: what earlier operators left behind outside the module's
// memory can be its cause. Code that stopped is tried alone; scripts' errors are tried together, a process for each
// state. One state stands for all in which an operator fails with the same message.
async function verify(kind, states, field) {
  const file = logOf(`verified-${kind}-${field}`), key = (id, row) => `${id} ${row[field]}`, known = new Map(lines(file).map((row) => [row.key, row.result]));
  const together = new Map(), alone = [], met = new Set(known.keys());
  for (const state of states) for (const row of lines(logOf(kind === 'scene' ? `${state}.scene` : state))) {
    if (!row[field] || met.has(key(row.id, row))) continue;
    met.add(key(row.id, row));
    if (row.stopped || kind === 'scene') alone.push([state, [row]]);
    else (together.get(state) ?? together.set(state, []).get(state)).push(row);
  }
  await inTurn([...together, ...alone].map(([state, rows], i) => async () => {
    const log = logOf(`verify-${kind}-${i}`);
    rmSync(log, { force: true });
    await finishState(kind, state, log, rows.map(({ id }) => id));
    const again = new Map(lines(log).map((row) => [row.id, row]));
    for (const row of rows) {
      const result = again.get(row.id) ?? { id: row.id };
      appendFileSync(file, JSON.stringify({ key: key(row.id, row), result }) + '\n');
      known.set(key(row.id, row), result);
    }
    rmSync(log);
  }));
  return (row) => (row[field] ? known.get(key(row.id, row)) ?? row : row);
}

/** Sweeps states (all, or those named) or, in every state, only some operators, and gives observed.json's new content:
 * { states, operators: { id: { finished, interactive, cancelled: [state], fails, differs, undoDiffers: { message: [state] } } } }.
 * `code` names Blender's code tried: a sweep begun with other code starts anew. */
export async function sweep({ states, contexts, only, code, observed, progress = () => {} }) {
  const mark = `${DIR}sweep.json`, about = JSON.stringify({ code, states, only });
  if (!existsSync(mark) || readFileSync(mark, 'utf8') !== about) rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  writeFileSync(mark, about);
  const scenes = states.filter((state) => inView3D(contexts[state]));
  const run = (kind) => (state) => async () => { await finishState(kind, state, logOf(kind === 'scene' ? `${state}.scene` : state), only); progress(kind, state); };
  // What the states left out did before stands for them: it decides what is tried in the others.
  for (const state of Object.keys(observed.states).filter((name) => !states.includes(name))) {
    const outcomes = Object.entries(observed.operators).map(([id, seen]) => ({ id, outcome: BEST.find((kind) => seen[kind]?.includes(state)), fails: Object.keys(seen.fails ?? {}).find((message) => seen.fails[message].includes(state)) }));
    writeFileSync(logOf(state), outcomes.filter(({ outcome, fails }) => outcome || fails).map((row) => JSON.stringify(row) + '\n').join(''));
  }
  // The state whose operators run everywhere comes first: the others leave those out.
  if (states.includes('info')) await run('module')('info')();
  await inTurn(states.filter((state) => state !== 'info').map(run('module')));
  const checked = await verify('module', states, 'fails');
  await inTurn(scenes.map(run('scene')));
  const same = [await verify('scene', scenes, 'differs'), await verify('scene', scenes, 'undoDiffers')];

  const operators = structuredClone(observed.operators ?? {}), swept = (id) => !only || only.includes(id);
  // What was seen of these operators in these states before goes.
  const without = (of) => (Array.isArray(of) ? of.filter((state) => !states.includes(state)) : Object.fromEntries(Object.entries(of).map(([key, value]) => [key, without(value)]).filter(([, value]) => Object.keys(value).length)));
  for (const id of Object.keys(operators).filter(swept)) {
    operators[id] = without(operators[id]);
    if (!Object.keys(operators[id]).length) delete operators[id];
  }
  const record = (id, kind, state, message) => {
    const seen = (operators[id] ??= {}), of = message === undefined ? seen : (seen[kind] ??= {});
    (of[message ?? kind] ??= []).push(state);
  };
  for (const state of states) {
    for (const row of lines(logOf(state)).filter(({ id }) => id).map(checked)) {
      if (row.outcome) record(row.id, row.outcome, state);
      if (row.fails) record(row.id, 'fails', state, row.fails);
    }
    if (scenes.includes(state)) for (const row of lines(logOf(`${state}.scene`)).filter(({ id }) => id).map((row) => same.reduce((checked, check) => check(checked), row))) {
      for (const kind of ['differs', 'undoDiffers']) if (row[kind]) record(row.id, kind, state, row[kind]);
    }
  }
  rmSync(DIR, { recursive: true, force: true });
  // One order, whatever was swept: a row differs only where what was seen does.
  const order = Object.keys(contexts), KINDS = [...BEST, 'fails', 'differs', 'undoDiffers'];
  const inOrder = (of) => (Array.isArray(of) ? of.sort((a, b) => order.indexOf(a) - order.indexOf(b)) : Object.fromEntries(Object.entries(of).sort(([a], [b]) => KINDS.indexOf(a) - KINDS.indexOf(b) || (a < b ? -1 : 1)).map(([key, value]) => [key, inOrder(value)])));
  const known = { ...observed.states, ...Object.fromEntries(states.map((state) => [state, contexts[state]])) };
  return { states: Object.fromEntries(order.filter((state) => state in known).map((state) => [state, known[state]])), operators: inOrder(operators) };
}

if (process.argv[1] === self) {
  const [, , kind, state, log, only] = process.argv;
  await (kind === 'scene' ? workInScene : work)(state, log, only?.split(','));
}
