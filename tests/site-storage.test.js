// Bylonder keeps and resets only what is named for it (workspace/site-storage.js, reset.js): other sites on the same
// origin, as project sites on propolisa.github.io are, keep theirs, and the names kept before move over once.
import assert from 'node:assert/strict';

const storage = (entries = {}) => {
  const m = new Map(Object.entries(entries));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, map: m };
};
// An in-memory origin private file system: folders are Maps, files are strings.
const folder = (m = new Map()) => ({
  kind: 'directory', m,
  async getDirectoryHandle(name, { create } = {}) {
    if (!m.has(name)) { if (!create) throw Object.assign(Error(name), { name: 'NotFoundError' }); m.set(name, folder()); }
    return m.get(name);
  },
  async getFileHandle(name, { create } = {}) {
    if (!m.has(name) && !create) throw Object.assign(Error(name), { name: 'NotFoundError' });
    return { kind: 'file', getFile: async () => m.get(name), createWritable: async () => ({ write: async (v) => m.set(name, v), close: async () => {} }) };
  },
  async removeEntry(name) { if (!m.delete(name)) throw Object.assign(Error(name), { name: 'NotFoundError' }); },
  async *entries() { for (const [name, v] of m) yield [name, typeof v === 'string' ? { kind: 'file', getFile: async () => v } : v]; },
  async *keys() { yield* [...m.keys()]; },
});
const tree = (dir) => Object.fromEntries([...dir.m].map(([k, v]) => [k, typeof v === 'string' ? v : tree(v)]));

const local = storage({ 'workbench:layout:viewport:v3': 'L', 'babylon-active-project': 'p1', 'bylonder-threads': 'AUTO', 'aya:theme': 'dark' });
const session = storage({ 'bylonder-pid': '1', 'aya:isolation': 'ok' });
const opfs = folder();
await opfs.getDirectoryHandle('babylon-workspace-v1', { create: true }).then(async (d) => {
  await (await d.getFileHandle('HEAD', { create: true })).createWritable().then((w) => w.write('h1'));
  await (await (await d.getDirectoryHandle('objects', { create: true })).getFileHandle('ab', { create: true })).createWritable().then((w) => w.write('blob'));
});
await opfs.getDirectoryHandle('scene-proxies', { create: true });
await opfs.getDirectoryHandle('aya', { create: true });
const cacheNames = new Set(['babylon-workspace-runs-v1', 'bylonder-fonts-v1', 'warmux-7']);
const databases = new Set(['bylonder-userdef', 'aya', 'warmux:/home/web_user']);
const registrations = ['https://propolisa.github.io/bylonder/', 'https://propolisa.github.io/Aya/'].map((scope) => ({ scope, unregister: async () => registrations.splice(registrations.findIndex((r) => r.scope === scope), 1) }));
const root = new URL('https://propolisa.github.io/bylonder/');
Object.assign(globalThis, {
  localStorage: local, sessionStorage: session,
  caches: { keys: async () => [...cacheNames], delete: async (n) => cacheNames.delete(n) },
  indexedDB: { databases: async () => [...databases].map((name) => ({ name })), deleteDatabase: (name) => { databases.delete(name); const r = {}; queueMicrotask(() => r.onsuccess()); return r; } },
  location: { href: root.href, replace() {} },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => opfs }, serviceWorker: { getRegistrations: async () => [...registrations], register: () => Promise.reject(Error('no worker here')) } } });

const { adoptFiles, PROJECTS } = await import('../src/workspace/site-storage.js');

assert.deepEqual([...local.map.keys()].sort(), ['aya:theme', 'bylonder-active-project', 'bylonder-threads', 'bylonder:layout:viewport:v3'], 'old keys take the new names');
assert.equal(local.getItem('bylonder:layout:viewport:v3'), 'L');

await adoptFiles(opfs);
assert.deepEqual(tree(opfs), { 'scene-proxies': {}, aya: {}, [PROJECTS]: { HEAD: 'h1', objects: { ab: 'blob' } } }, 'projects move whole; a name not surely Bylonder\'s stays');

const { resetApp } = await import('../src/workspace/reset.js');
await resetApp({ root, projects: true });
assert.deepEqual([...local.map.keys()], ['aya:theme'], 'a reset clears only Bylonder\'s keys');
assert.deepEqual([...session.map.keys()], ['aya:isolation']);
assert.deepEqual([...cacheNames], ['babylon-workspace-runs-v1', 'warmux-7']);
assert.deepEqual([...databases].sort(), ['aya', 'warmux:/home/web_user']);
assert.deepEqual(Object.keys(tree(opfs)), ['scene-proxies', 'aya'], 'and only its folders');
assert.deepEqual(registrations.map((r) => r.scope), ['https://propolisa.github.io/Aya/'], 'and only its own service worker');
console.log('site storage: ok');
