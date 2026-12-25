// Coverage of Blender's interface as data (docs/blender-coverage.md):
//   node scripts/coverage.mjs                      draws Blender's menus and panels in its module and writes module.json
//   node scripts/coverage.mjs --summary            prints the counts of the saved layers
//   node scripts/coverage.mjs --check              fails when module.json is not what the module draws now, with the rows
//   node scripts/coverage.mjs --seam               writes seam.json from the running app (npm run test:prod checks it;
//                                                  E2E_URL: a server that runs, else the built app)
//   node scripts/coverage.mjs --sweep [name ...]   tries every operator in every state and writes observed.json, or only
//                                                  the states (edit_mesh) or operators (mesh.bevel) named; stopped, it goes on
//                                                  where it was
//   node scripts/coverage.mjs --diff A [B]         the rows that differ between two commits (B: the checkout), by layer
import { execFileSync } from 'node:child_process';
import { STATUS, coverage } from '../src/coverage/coverage.js';
import { percent, plainCounts } from '../src/coverage/format.js';
import { readLayers, rowDiff, statuses, writeLayer } from './coverage-layers.mjs';

const [flag, ...names] = process.argv.slice(2);

function summary() {
  const { blender, bylonder } = coverage(readLayers()), places = (counts) => Object.entries(STATUS).map(([status, { label }]) => `${counts[status]} ${label.toLowerCase()}`).join(', ');
  console.log(`Blender's own code: ${percent(blender)} of ${blender.total} places available (${places(blender.counts)})`);
  for (const area of [...blender.tree].sort((a, b) => b.total - a.total)) console.log(`  ${area.id.padEnd(20)} ${percent(area).padStart(4)} of ${String(area.total).padStart(4)}: ${places(area.counts)}`);
  const unexplained = bylonder.overrides.filter(({ reason }) => !reason).length;
  console.log(`Bylonder: ${bylonder.overrides.length} overrides (${unexplained} without a reason), ${bylonder.additions.length} additions; in Blender Only ${plainCounts(bylonder)}`);
}
const print = (title, rows) => { if (rows.length) console.log([`${title}: ${rows.filter((row) => row[0] === '+').length} rows now, ${rows.filter((row) => row[0] === '-').length} before`, ...rows].join('\n')); };

async function drawn() {
  const { moduleLayer } = await import('./coverage-module.mjs');
  return moduleLayer(readLayers().surface);
}

const COMMANDS = {
  async check() {
    const rows = rowDiff(readLayers().module, await drawn());
    print('module.json is not what the module draws', rows);
    process.exit(rows.length ? 1 : 0);
  },
  async seam() {
    const { appSeam, BOOT, chromium, openApp, startServer } = await import('../tests/e2e/app.mjs');
    const server = await startServer(), browser = await chromium.launch(), before = readLayers().seam;
    try {
      const after = await appSeam(await openApp(browser, server.url, BOOT));
      writeLayer('seam', after);
      print('seam.json', rowDiff(before, after));
    } finally {
      await browser.close();
      await server.close();
    }
    process.exit(0);
  },
  async sweep() {
    const { STATES } = await import('./coverage-world.mjs'), { sweep } = await import('./coverage-sweep.mjs');
    const states = names.filter((name) => name in STATES), only = names.filter((name) => !(name in STATES)), before = readLayers();
    const code = execFileSync('git', ['rev-parse', 'HEAD:tools/blender-port', 'HEAD:src/bl_py', 'HEAD:src/python'], { encoding: 'utf8' });
    const started = performance.now(), progress = (kind, state) => console.log(`${((performance.now() - started) / 1000).toFixed(0).padStart(5)} s  ${kind} ${state}`);
    writeLayer('observed', await sweep({ states: states.length ? states : Object.keys(STATES), contexts: STATES, only: only.length ? only : undefined, code, observed: before.observed, progress }));
    print('observed.json', rowDiff(before.observed.operators, readLayers().observed.operators));
    process.exit(0);
  },
  diff() {
    const [before, after] = [names[0] ?? 'HEAD', names[1]].map((commit) => readLayers(commit));
    for (const layer of ['module', 'web', 'policy', 'seam']) print(layer, rowDiff(before[layer], after[layer]));
    print('observed', rowDiff(before.observed.operators, after.observed.operators));
    print('places', rowDiff(statuses(before), statuses(after)));
  },
  async write() {
    writeLayer('module', await drawn());
    summary();
    process.exit(0);
  },
  summary,
};
const command = COMMANDS[flag ? flag.replace(/^--/, '') : 'write'];
if (!command) throw Error(`Unknown option ${flag}`);
await command();
