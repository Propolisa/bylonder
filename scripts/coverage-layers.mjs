// The layers of coverage (src/coverage/coverage.js) as files: read from the checkout or a commit, written a row a line,
// sorted, so that git diff compares them, and compared row by row.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { coverage } from '../src/coverage/coverage.js';

const ROOT = new URL('..', import.meta.url);
// Named as URLs, which scripts/unit-select.mjs follows: a changed layer runs the tests that read it.
const LAYERS = {
  surface: new URL('../src/coverage/blender-surface.json', import.meta.url),
  module: new URL('../src/coverage/module.json', import.meta.url),
  observed: new URL('../src/coverage/observed.json', import.meta.url),
  seam: new URL('../src/coverage/seam.json', import.meta.url),
  web: new URL('../src/coverage/web.json', import.meta.url),
  policy: new URL('../src/windowmanager/operator-policy.json', import.meta.url),
  notes: new URL('../docs/blender-coverage.md', import.meta.url),
};

const read = (url, path, commit) => (commit ? execFileSync('git', ['show', `${commit}:${path}`], { cwd: fileURLToPath(ROOT), encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }) : readFileSync(url, 'utf8'));
/** The layers of the checkout, or of a commit. */
export function readLayers(commit) {
  return Object.fromEntries(Object.entries(LAYERS).map(([name, url]) => {
    const path = url.href.slice(ROOT.href.length);
    let text;
    try {
      text = read(url, path, commit);
    } catch {
      throw Error(`${commit ?? 'The checkout'} has no ${path}`);
    }
    return [name, path.endsWith('.json') ? JSON.parse(text) : text];
  }));
}

const table = (rows) => `{\n${Object.entries(rows).map(([key, row]) => `${JSON.stringify(key)}: ${JSON.stringify(row)}`).join(',\n')}\n}`;
export function writeLayer(name, rows) {
  writeFileSync(LAYERS[name], (name === 'observed' ? `{\n"states": ${JSON.stringify(rows.states)},\n"operators": ${table(rows.operators)}\n}` : table(rows)) + '\n');
}

/** What changed between two tables of rows, a line each: `- key: row` and `+ key: row`. */
export function rowDiff(before, after) {
  const text = (rows, key) => (key in rows ? JSON.stringify(rows[key]) : undefined);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((key) => text(before, key) !== text(after, key))
    .flatMap((key) => [['-', before], ['+', after]].filter(([, rows]) => key in rows).map(([sign, rows]) => `${sign} ${key}: ${text(rows, key)}`));
}

/** Each place's status by its key, as coverage gives it. */
export function statuses(layers) {
  const { blender } = coverage(layers), rows = {};
  const visit = (node) => { if (node.status) rows[node.key] = node.status; node.c?.forEach(visit); };
  blender.tree.forEach(visit);
  return rows;
}
