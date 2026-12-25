// A new temporary folder that goes when the process exits, however it exits (an assertion thrown, process.exit), so
// tests leave nothing behind in the system's temp folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made = [];
process.on('exit', () => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
export function tempDir(prefix) {
  made.push(mkdtempSync(join(tmpdir(), prefix)));
  return made.at(-1);
}
