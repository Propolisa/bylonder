// A package's scene.ir.json, checked against the IR's JSON Schema (runtime/ir.schema.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const validate = new Ajv2020({ strict: false }).compile(JSON.parse(readFileSync(new URL('../src/io_scene_babylon/runtime/ir.schema.json', import.meta.url), 'utf8')));

export function irOf(files) {
  const ir = JSON.parse(files['scene.ir.json']);
  assert.ok(validate(ir), `scene.ir.json: ${JSON.stringify(validate.errors?.slice(0, 3))}`);
  return ir;
}
