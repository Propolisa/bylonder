// The shader host's tables as data (shader-blocks.js shaderHost): an export records what Blender's module made for a
// material's nodes, and a page that runs no Blender answers the same calls from the record.
export const TABLES = ['colorRampTable', 'curveMappingGPU', 'blackbodyTable', 'wavelengthTable', 'skyTexture'];

const argsKey = (args) => JSON.stringify(args);
const mapped = (value, map) => (Array.isArray(value) ? value.map(map) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, map(v)])) : value);
// A typed array as JSON keeps its type: the textures the nodes make need a Float32Array.
const encoded = (value) => (value instanceof Float32Array ? { float32: Array.from(value) } : mapped(value, encoded));
const decoded = (value) => (Array.isArray(value?.float32) ? Float32Array.from(value.float32) : mapped(value, decoded));

/** The host's tables, each answer also written into `record` ({ [table]: { [arguments]: answer } }). */
export const recordingTables = (host, record) => Object.fromEntries(TABLES.map((name) => [name, (...args) => {
  const answer = host[name](...args);
  (record[name] ??= {})[argsKey(args)] = encoded(answer);
  return answer;
}]));

/** The tables answered from records, null for a call none recorded. */
export const recordedTables = (record) => Object.fromEntries(TABLES.map((name) => [name, (...args) => decoded(record[name]?.[argsKey(args)] ?? null)]));
