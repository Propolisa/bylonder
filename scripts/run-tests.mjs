// Runs the unit tests (tests/*.test.js, or those the arguments name: a file, or a part of names) in parallel, one process
// each, slowest first by the last run's times. As many run at a time as half the cores, on CI all (JOBS=n to change it),
// and as the memory free at the start holds, by each test's peak memory in its last run (scripts/test-process.mjs).
// Prints each test's last line, time and peak memory, a failing test's whole output, and the slowest tests.
// Light tests, whose first line is `// Shares a process`, run one after another in one process, or two: those that load
// Blender's module and the others (scripts/test-batch.mjs). One that fails there runs again alone, which tells a fault of
// its own from what a test before it left behind; both fail the run.
// Tests of generated ports the app no longer ships (scripts/port-usage.mjs) are skipped unless --ports is given; --fast
// skips those that begin with a line `// Full suite only: <why>` (npm run test:fast); --freed has Blender's module show
// what uses memory it freed (scripts/freed-memory.mjs).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { portUsage, reachable } from './import-graph.mjs';
import { POSIX, stop } from './process-group.mjs';

const TIMES = 'node_modules/.cache/test-times.json', PEAKS = 'node_modules/.cache/test-peaks.json';
const read = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } };
const times = read(TIMES), peaks = read(PEAKS);
const ports = process.argv.includes('--ports'), fast = process.argv.includes('--fast'), freed = process.argv.includes('--freed');
const all = readdirSync('tests').filter((f) => f.endsWith('.test.js'));
const named = process.argv.slice(2).filter((a) => !a.startsWith('--')).map((a) => basename(a)).map((name) => {
  const files = all.includes(name) ? [name] : all.filter((f) => f.includes(name));
  if (!files.length) process.exit(console.error(`no unit test is named by ${name}`) ?? 1);
  return files;
});
const begins = (line) => (test) => readFileSync(test, 'utf8').startsWith(line);
const fullOnly = begins('// Full suite only:'), shares = begins('// Shares a process');
const unshipped = new Set(portUsage().unused);
const testsPort = (test) => [...reachable([test])].some((m) => unshipped.has(m));
const matching = (named.length ? all.filter((f) => named.flat().includes(f)) : all).map((f) => `tests/${f}`);
const skipped = [...(ports ? [] : matching.filter(testsPort)), ...(fast ? matching.filter(fullOnly) : [])];
const tests = matching.filter((t) => !skipped.includes(t));
if (skipped.length) console.log(`skip ${skipped.join(', ')} (ports the app does not ship, or full suite only)`);

// What a process runs: one test, or the light tests of a kind in directory order, so that each finds what it found the
// last time.
const MODULE = join('src/bmesh/bmesh-wasm.js');
const alone = (test) => ({ name: test, tests: [test] });
const together = (tests, module) => (tests.length > 1 ? { name: `shared process${module ? ' with the module' : ''}`, tests, module } : alone(tests[0]));
const sharing = Map.groupBy(tests.filter(shares).sort(), (test) => reachable([test]).has(MODULE));
const timeOf = (job) => job.tests.reduce((seconds, test) => seconds + (times[test] ?? Infinity), 0);
const queue = [...[...sharing].map(([module, tests]) => together(tests, module)), ...tests.filter((t) => !shares(t)).map(alone)]
  .sort((a, b) => timeOf(b) - timeOf(a) || 0);

// A job's peak in MB: the most its processes held at once, each counted at its own peak while it ran, or, not yet
// measured, a typical test's.
const TYPICAL_MB = 600, RESERVE_MB = 2048;
const peakOf = (job) => peaks[job.name] ?? TYPICAL_MB;
function readPeak(file) {
  try {
    const processes = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => line.split(' ').map(Number));
    rmSync(file);
    const heldAt = (time) => processes.filter(([start, end]) => start <= time && time <= end).reduce((mb, [, , peak]) => mb + peak, 0);
    return processes.length ? Math.max(...processes.map(([start]) => heldAt(start))) : undefined;
  } catch {
    return undefined;
  }
}

// A test is stopped with the processes it started (on POSIX its own process group) once it runs twice its last time,
// at least five minutes or the limit its first line gives (`// Time limit: <seconds> s`); a test with no last time (a
// fresh checkout, CI) gets fifteen minutes, as nothing says how slow it is there.
const declaredLimit = (test) => Number(/^\/\/ Time limit: (\d+) s/.exec(readFileSync(test, 'utf8'))?.[1] ?? 0);
const limitOf = (test) => (times[test] ? Math.max(300, declaredLimit(test), 2 * times[test]) : Math.max(900, declaredLimit(test))) * 1000;

// Node's compiled code, kept from process to process of this run alone: some load files made anew in each run.
const CODE = mkdtempSync(join(tmpdir(), 'test-code-'));
process.on('exit', () => rmSync(CODE, { recursive: true, force: true, maxRetries: 5 }));
const NODE_OPTIONS = [process.env.NODE_OPTIONS, ...['test-process.mjs', ...(freed ? ['freed-memory.mjs'] : [])].map((script) => `--import=${pathToFileURL(`scripts/${script}`)}`)].filter(Boolean).join(' ');

let started = 0;
const children = new Set();
// Stopped itself, the run takes its tests along, which run in process groups of their own.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { children.forEach(stop); process.exit(1); });
// Runs a job and reports its tests, those of a shared process as they pass. `shared`: the output of the shared process
// the job's test failed in.
const run = (job) => new Promise((resolve) => {
  const peakFile = join(tmpdir(), `test-peak-${process.pid}-${started++}`), left = [...job.tests], batch = left.length > 1;
  const args = batch ? ['scripts/test-batch.mjs', ...(job.module ? ['--module'] : []), ...left] : left;
  const env = { ...process.env, TEST_PEAK_FILE: peakFile, NODE_COMPILE_CACHE: CODE, NODE_OPTIONS };
  const start = performance.now(), child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe', ...(batch ? ['ipc'] : [])], env, detached: POSIX });
  children.add(child);
  let output = '', timer;
  const limit = () => {
    clearTimeout(timer);
    if (left.length) timer = setTimeout(() => { output += `\nstopped after ${limitOf(left[0]) / 1000} s\n`; stop(child); }, limitOf(left[0]));
  };
  limit();
  child.on('message', (passed) => { report({ ...passed, test: left.shift(), code: 0, held: 'shared' }); limit(); });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  // A process the test started that outlives it keeps its output open: the test ends when its own process does.
  child.on('exit', () => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 2000).unref());
  child.on('close', (exit) => {
    children.delete(child);
    clearTimeout(timer);
    const code = exit ?? 1, mb = readPeak(peakFile); // null: killed
    if (!code && mb) peaks[job.name] = mb;
    if (batch && left.length) {
      const [test, ...rest] = left, before = job.tests.slice(0, -left.length).join(', ') || 'none';
      queue.unshift({ ...alone(test), shared: `${output}\nran in one process after ${before}` }, ...(rest.length ? [together(rest, job.module)] : []));
    } else if (batch && code) {
      report({ test: job.name, code, output: `${output}\nfailed after its last test had passed, one of ${job.tests.join(', ')}`, seconds: (performance.now() - start) / 1000, held: `${mb ?? '?'} MB` });
    } else if (!batch) {
      const leftover = !code && job.shared;
      if (leftover) output = `passes alone, but failed in a shared process, as follows: a test before it leaves something behind, or it needs a process of its own (without its line \`// Shares a process\`)\n${job.shared}`;
      report({ test: job.name, code: leftover ? 1 : code, output, seconds: (performance.now() - start) / 1000, held: `${mb ?? '?'} MB` });
    }
    resolve();
  });
});

const NOISE = /\b(error|warning|warn)\b/i;
const noise = (output) => [...Map.groupBy(output.split('\n').filter((l) => NOISE.test(l)).map((l) => l.trim().slice(0, 200)), (l) => l)].map(([line, all]) => [line, all.length]);

const failed = [];
function report({ test, code, output, seconds, held }) {
  // A failed run's time may be a hang's or cut short: the last pass's stays.
  if (!code) times[test] = seconds;
  const last = output.trim().split('\n').filter((l) => !l.startsWith('BJS')).at(-1) ?? '';
  console.log(`${code ? 'FAIL' : 'ok  '} ${test} (${seconds.toFixed(0)} s, ${held}) ${code ? '' : last}`);
  // What a passing test reported as an error or warning (Blender's logs, the page's console) shows too.
  if (!code) for (const [line, count] of noise(output)) console.log(`     ${count > 1 ? count + ' x ' : ''}${line}`);
  if (code) failed.push({ test, output });
}

// A job starts when a place is free and its peak and those of the jobs running fit in the memory free at the start,
// less a reserve; one always runs.
const places = Number(process.env.JOBS) || (process.env.CI ? availableParallelism() : Math.max(1, availableParallelism() >> 1)), budget = freemem() / 2 ** 20 - RESERVE_MB;
const running = new Map(), begun = performance.now();
// What the system's temp folder held before the run: a test's folders left there after it are listed at the end
// (another program's, made meanwhile, can show too).
const tempBefore = new Set(readdirSync(tmpdir()));
const fits = (job) => !running.size || (running.size < places && [...running.keys()].reduce((mb, j) => mb + peakOf(j), peakOf(job)) <= budget);
while (queue.length || running.size) {
  while (queue.length && fits(queue[0])) {
    const job = queue.shift();
    running.set(job, run(job).then(() => running.delete(job)));
  }
  await Promise.race(running.values());
}
if (!freed) {
  mkdirSync(dirname(TIMES), { recursive: true });
  writeFileSync(TIMES, JSON.stringify(times, null, 1));
  writeFileSync(PEAKS, JSON.stringify(peaks, null, 1));
}
for (const { test, output } of failed) console.log(`\n--- ${test}\n${output}`);
const slowest = tests.filter((t) => times[t]).toSorted((a, b) => times[b] - times[a]).slice(0, 8).map((t) => `${t.slice('tests/'.length)} ${times[t].toFixed(0)} s`);
console.log(`slowest: ${slowest.join(', ')}`);
const leftInTemp = readdirSync(tmpdir()).filter((name) => !tempBefore.has(name) && /^(bylonder|blend|node-|udim|solveat|demo-package|shader-gallery)/.test(name));
if (leftInTemp.length) console.log(`left in ${tmpdir()} by the run (or another program meanwhile): ${leftInTemp.join(', ')}`);
console.log(`${tests.length - failed.length} of ${tests.length} passed in ${((performance.now() - begun) / 60000).toFixed(1)} min, up to ${places} at a time within ${(budget / 1024).toFixed(1)} GB`);
process.exit(failed.length ? 1 : 0);
